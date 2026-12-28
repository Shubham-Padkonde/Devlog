// The archive reader preserves BSON types. Coerce only known numeric fields.
const { statusKey } = require('./workflow');
const validId = n => ['Int32', 'Double', 'Long'].includes(n?._bsontype) &&
  Number.isSafeInteger(Number(n)) && Number(n) > 0;
const scope = r => String(r.project) + '/' + r.repoId;
const date = n => n instanceof Date && Number.isFinite(+n);
const same = (a,b) => String(a) === String(b);
const unique = values => values.length === new Set(values.map(String)).size;
const triggers = ['opened', 'merged', 'changes_requested', 'failed', 'deployed'];

function validate(rows, projects, issues, check) {
  const connections = rows.engineeringconnections;
  const active = connections.filter(c => c.active);
  const sources = new Set(connections.map(scope));
  check(sources.size === connections.length && unique(active.map(c => c.project)) && unique(active.map(c => c.repoId)));
  for (const c of connections) {
    const p = projects.get(String(c.project));
    check((!c.syncedAt || date(c.syncedAt)) && (!c.syncStarted || date(c.syncStarted)) &&
      (c.syncCursor == null || Number(c.syncCursor) === 0 || validId(c.syncCursor)));
    check(p && !p.sample && same(c.owner, p.createdBy) && validId(c.repoId) && validId(c.installationId) &&
      typeof c.active === 'boolean' && typeof c.generation === 'string' && !!c.generation && date(c.connectedAt) &&
      Array.isArray(c.rules) && unique(c.rules.map(r => r.trigger)));
    for (const r of c.rules) check(triggers.includes(r.trigger) && typeof r.enabled === 'boolean' &&
      (!r.enabled || c.active) && date(r.enabledAt) && (!r.from || statusKey.safeParse(r.from).success) &&
      (['failed','deployed'].includes(r.trigger) ? !r.target : statusKey.safeParse(r.target).success));
  }
  const links = rows.pulllinks;
  check(unique(links.map(l => scope(l) + '/' + l.issue + '/' + l.number)));
  for (const l of links) {
    const issue = issues.get(String(l.issue));
    check((!l.syncedAt || date(l.syncedAt)) && (!l.syncedSha || /^[a-f0-9]{40}$/.test(l.syncedSha)) &&
      (!l.headPending || (l.ci === 'unknown' && !l.deployed && !l.checks?.length && !l.reviews?.length)));
    check(sources.has(scope(l)) && validId(l.repoId) && issue && same(issue.project, l.project) && validId(l.number) &&
      ['draft','open','merged','closed'].includes(l.state) && /^[a-f0-9]{40}$/.test(l.sha) &&
      typeof l.title === 'string' && typeof l.author === 'string' && date(l.updatedAt));
  }
  const deliveries = rows.engineeringdeliveries;
  check(unique(deliveries.map(d => d.delivery)) && unique(deliveries.filter(d => d.digest).map(d => d.digest)));
  for (const d of deliveries) {
    check(sources.has(scope(d)) && validId(d.repoId) && validId(d.installationId) && date(d.at) &&
      typeof d.delivery === 'string' && typeof d.generation === 'string' &&
      ['pending','processing','done','ignored','failed'].includes(d.state) &&
      ['pull_request','push','pull_request_review','deployment_status','check_run','status','installation','installation_repositories'].includes(d.kind));
    for (const r of d.results || []) {
      const issue = issues.get(String(r.issue));
      // The issue may since have been deleted. Its original DL key remains historical.
      check(!issue || (same(issue.project, d.project) && r.issueId === issue.issueId));
    }
  }
}

// Never reactivate a grant, resume an unconfirmed transition or infer permission
// from a backup taken before revocation. Preserve the committed execution ledger.
function isolate(records) {
  for (const connection of records.engineeringconnections) {
    connection.active = false;
    for (const rule of connection.rules) rule.enabled = false;
  }
  for (const job of records.engineeringdeliveries) {
    if (['pending','processing'].includes(job.state)) {
      job.state = 'ignored';
      job.message = 'Recovery stopped uncommitted work. Reconcile on GitHub.';
      delete job.lease;
      delete job.data;
    }
  }
}

async function isolateDump(db) {
  if (!/^devlog_restore_[a-z0-9_]+$/.test(db.databaseName)) throw Error('Isolated restore required');
  await db.collection('engineeringconnections').updateMany({}, {
    $set: { active: false, 'rules.$[].enabled': false },
  });
  await db.collection('engineeringdeliveries').updateMany({ state: { $in: ['pending','processing'] } }, {
    $set: { state: 'ignored', message: 'Recovery stopped uncommitted work. Reconcile on GitHub.' },
    $unset: { lease: 1, data: 1 },
  });
}

if (require.main === module) {
  const client = new (require('mongoose').mongo.MongoClient)(process.env.RESTORE_URI);
  isolateDump(client.db()).catch(() => {
    console.error('Check the isolated RESTORE_URI. Keep writers offline.');
    process.exitCode = 1;
  }).finally(() => client.close());
}
module.exports = { validate, isolate, isolateDump };
