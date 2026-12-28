// Only fetch evidence for an explicitly selected or already linked pull.
// No webhook, rule dispatch, issue updates or deployment inference here.
const { Link } = require('../models/Engineering');
const engine = require('./engineeringEvents');
const { fail } = require('./access');

const batchSize = 3;
const staleAfter = 15 * 60 * 1000;

async function loadPull(provider, user, repo, number) {
  const get = path => provider.get(user, repo, path);
  const readHead = async () => {
    const raw = await get('pulls/' + number);
    if (raw?.base?.repo?.id !== repo.repoId || raw.number !== number) fail(404, 'Pull request unavailable.');
    return engine.pullSnapshot(raw);
  };
  const pull = await readHead();
  const [reviewRows, runs, statuses] = await Promise.all([
    get('pulls/' + number + '/reviews?per_page=100'),
    // GitHub's default "latest" filter can hide independent workflows.
    get('commits/' + pull.sha + '/check-runs?filter=all&per_page=100'),
    get('commits/' + pull.sha + '/status?per_page=100'),
  ]);
  if (!Array.isArray(reviewRows) || !Array.isArray(runs?.check_runs) || !Array.isArray(statuses?.statuses))
    fail(503, 'GitHub returned incomplete checks. Try again.');
  if (reviewRows.length >= 100 || runs.total_count > 100 || statuses.total_count > 100 ||
    runs.check_runs.length + statuses.statuses.length > 100)
    fail(409, 'Pull request #' + number + ' exceeds the review or check limit. Inspect it on GitHub.');
  if (runs.total_count !== runs.check_runs.length || statuses.total_count !== statuses.statuses.length ||
      statuses.sha !== pull.sha || runs.check_runs.some(row => row?.head_sha && row.head_sha !== pull.sha))
    fail(503, 'GitHub returned incomplete or mismatched checks. Try again.');
  const reviews = engine.latest(reviewRows.map(engine.reviewSnapshot), pull.sha);
  const checks = engine.latest([...runs.check_runs.map(engine.checkSnapshot), ...statuses.statuses.map(engine.statusSnapshot)]);
  // A force push while fetching reviews and checks can change the SHA even
  // without changing the provider timestamp. Never mix the two revisions.
  const confirmed = await readHead();
  if (confirmed.sha !== pull.sha || confirmed.updatedAt < pull.updatedAt)
    fail(409, 'Pull request changed while checking GitHub. Try again.');
  return { ...confirmed, syncedAt: new Date(), syncedSha: confirmed.sha, reviews, checks,
    review: engine.reviewState(reviews), ci: engine.ciState(checks) };
}

// Preserve the automation and manual-link history. Only a verified deployment
// of the same revision survives. A snapshot can clear an old failure warning,
// but only the live rule is allowed to raise a new one.
function snapshotUpdate(snapshot, generation, previous) {
  const sameHead = previous?.sha === snapshot.sha;
  const $set = { ...snapshot, syncGeneration: generation, headPending: false, ciPartial: false,
    pullAt: snapshot.updatedAt, warning: sameHead && !!previous.warning && snapshot.ci === 'failure' };
  const $unset = {};
  if (!snapshot.mergeSha) $unset.mergeSha = 1;
  if (!sameHead || previous.mergeSha !== snapshot.mergeSha) {
    $set.deployed = false;
    $unset.deployedAt = $unset.environment = 1;
  }
  for (const [key, rows] of [['reviewAt', snapshot.reviews], ['ciAt', snapshot.checks]]) {
    if (rows.length) $set[key] = new Date(Math.max(...rows.map(row => row.at)));
    else $unset[key] = 1;
  }
  return { $set, $unset };
}

const visible = conn => ({ project: conn.project, repoId: conn.repoId, hidden: false });
const changed = () => fail(409, 'GitHub activity changed. Refresh and try again.');

async function readBatch(provider, user, repo, conn, cursor) {
  if (cursor !== (conn.syncCursor || 0)) changed();
  // The existing 100-issue limit per PR bounds this index walk. Avoid an
  // unbounded distinct() across all linked issues or a skip at deep offsets.
  const rows = await Link.find({ ...visible(conn), number: { $gt: cursor } })
    .select('number -_id').sort({ number: 1 }).limit(100 * batchSize + 1).lean();
  const all = [...new Set(rows.map(row => row.number))];
  const numbers = all.slice(0, batchSize);
  const started = cursor ? conn.syncStarted : new Date();
  const snapshots = await Promise.all(numbers.map(number => loadPull(provider, user, repo, number)));
  const latest = await provider.access(user, conn);
  if (latest.fullName !== repo.fullName) changed();
  return { started, snapshots, cursor: all.length > batchSize ? numbers.at(-1) : 0 };
}

async function applyBatch(conn, initial, batch, session) {
  // Concurrent events, issue deletion, manual link edits and other sync
  // attempts use this same connection serial. Discard the entire stale page.
  if (!conn || conn.generation !== initial.generation || conn.serial !== initial.serial) changed();
  const updates = [];
  for (const snapshot of batch.snapshots) {
    const links = await Link.find({ ...visible(conn), number: snapshot.number })
      .select('sha mergeSha updatedAt state warning').limit(101).session(session).lean();
    if (!links.length || links.length > 100) changed();
    for (const previous of links) {
      if (snapshot.updatedAt < previous.updatedAt || (previous.state === 'merged' && snapshot.state !== 'merged'))
        fail(409, 'GitHub has an older pull request snapshot. Try again later.');
      updates.push({ updateOne: { filter: { _id: previous._id },
        update: snapshotUpdate(snapshot, conn.generation, previous) } });
    }
  }
  if (updates.length) await Link.bulkWrite(updates, { session });
  conn.serial++;
  conn.syncCursor = batch.cursor;
  conn.syncStarted = batch.started;
  if (!batch.cursor) conn.syncedAt = new Date();
  await conn.save({ session });
}

function health(conn, needsSync = false) {
  const cutoff = Date.now() - staleAfter;
  const stale = needsSync || conn.syncStarted < cutoff || conn.syncedAt < cutoff;
  const state = conn.syncCursor ? 'partial' : !conn.syncedAt ? 'never' : stale ? 'stale' : 'current';
  return { state, lastSuccessAt: conn.syncedAt || null, cursor: conn.syncCursor || 0 };
}

function staleLink(link, conn) {
  return !!link.headPending || link.syncGeneration !== conn.generation ||
    link.sha !== link.syncedSha || !link.syncedAt || link.syncedAt < Date.now() - staleAfter;
}

module.exports = { loadPull, snapshotUpdate, readBatch, applyBatch, health, staleLink };
