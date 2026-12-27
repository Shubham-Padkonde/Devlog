const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, createCipheriv } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter, once } = require('node:events');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { BSON, MongoClient, ObjectId } = require('mongoose').mongo;
const { schedule, snapshot, open, readDaily } = require('../services/snapshots');
const { restore } = require('../restore-snapshot');

test(
  'scheduled encrypted backups recover BSON, keep history and refuse unsafe restores',
  {
    timeout: 120000,
  },
  async (t) => {
    const set = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
    const client = new MongoClient(set.getUri());
    t.after(async () => {
      await client.close();
      await set.stop();
    });
    const db = client.db('test_workspace');
    const backups = client.db('test_workspace_backups').collection('snapshots');
    const secret = randomBytes(32).toString('hex');
    const wrong = randomBytes(32).toString('hex');
    const owner = new ObjectId();
    const project = new ObjectId();
    const user = { _id: owner, name: 'Backup owner', password: 'fictional_hash', createdAt: new Date() };
    const item = { _id: project, members: [owner], createdBy: owner, revision: 7 };
    await db.collection('users').insertOne(user);
    await db.collection('projects').insertOne(item);
    await db.collection('issues').insertOne({ project, reporter: owner, issueId: 'DL-027', comments: [{ user: owner, text: 'Keep me' }] });
    await db.collection('sequences').insertOne({ _id: 'DL', counter: 27 });
    await db.collection('receipts').insertOne({ _id: 'test', created: new Date() });

    const server = new EventEmitter();
    const events = new EventEmitter();
    const log = {
      info: (d) => events.emit('saved', d.counts),
      error: () => events.emit('error', Error('failed')),
    };
    assert.throws(() => schedule({ db, server, log, secret: 'short' }), /Invalid configuration/);
    const saved = once(events, 'saved');
    const stop = schedule({ db, server, secret, log, interval: 75 });
    const counts = {
      users: 1, projects: 1, issues: 1, sequences: 1, receipts: 1, activities: 0, reviews: 0,
      comments: 0, savedviews: 0, importjobs: 0, importrows: 0, sprints: 0, sprintfacts: 0, releases: 0,
      engineeringconnections: 0, pulllinks: 0, engineeringdeliveries: 0, notifications: 0,
    };
    assert.deepEqual((await saved)[0], counts);
    const daily = await backups.findOne({ _id: new Date().toISOString().slice(0, 10) });
    assert(!JSON.stringify(daily).includes('fictional_hash'));
    const change = once(events, 'saved');
    const response = Object.assign(new EventEmitter(), { statusCode: 201 });
    server.emit('request', { method: 'POST' }, response);
    await db.collection('users').insertOne({ name: 'Second account' });
    response.emit('finish');
    assert.equal((await change)[0].users, 2);
    await stop();
    assert.equal((await backups.findOne({ _id: daily._id })).archive, daily.archive);
    assert.equal((await backups.findOne({ _id: 'latest' })).counts.users, 2);
    assert.equal(server.listenerCount('request'), 0);
    await assert.rejects(open(daily.archive, wrong));
    const broken = Buffer.from(daily.archive, 'base64');
    broken[broken.length - 1] ^= 1;
    const other = client.db('devlog_restore_rehearsal');
    await assert.rejects(restore(other, broken.toString('base64'), secret));
    assert.deepEqual(await other.listCollections().toArray(), []);
    await assert.rejects(restore(db, daily.archive, secret), /new restore database/);
    assert.deepEqual(await restore(null, daily.archive, secret, { dryRun: true }), counts);
    assert.deepEqual(await restore(other, daily.archive, secret), counts);
    assert.equal(daily.bytes + daily.remainingBytes, 8 * 1024 * 1024);
    const indexes = (name) => other.collection(name).indexes();
    assert((await indexes('issues')).some((i) => i.unique && i.key.issueId === 1));
    assert((await indexes('receipts')).some((i) => i.expireAfterSeconds === 86400));
    assert((await indexes('activities')).some((i) => i.unique && i.key.project && i.key.revision));
    assert((await indexes('reviews')).some((i) => i.unique && i.key.issue && i.key.reviewer));
    assert.deepEqual(await other.collection('users').findOne({ _id: owner }), user);
    assert.deepEqual(await other.collection('projects').findOne({ _id: project }), item);
    assert.equal((await other.collection('issues').findOne({ project })).comments[0].text, 'Keep me');
    assert.equal((await other.collection('sequences').findOne({ _id: 'DL' })).counter, 27);
    await assert.rejects(restore(other, daily.archive, secret), /already exists/);
    assert.equal(await db.collection('users').countDocuments(), 2);
    const future = new Date(Date.now() + 86400000);
    await assert.rejects(snapshot(db, wrong, future));
    assert.equal(await backups.countDocuments(), 2);
    for (let i = 1; i <= 15; i++) await snapshot(db, secret, new Date(Date.now() + 86400000 * i));
    assert.equal(await backups.countDocuments(), 15);
    assert.equal(await backups.findOne({ _id: daily._id }), null);
    const checkpoint = await backups.findOne({ _id: 'latest' });
    assert.equal(checkpoint.counts.users, 2);

    // An incomplete migration must not publish a daily file, advance the
    // checkpoint or prune the last fully recoverable archives.
    await db.collection('activities').insertOne({
      project, actor: owner, issue: new ObjectId(), revision: 7, sequence: 0, kind: 'issue.created', at: new Date(),
    });
    const nextDay = new Date(+checkpoint.createdAt + 86400000);
    await assert.rejects(snapshot(db, secret, nextDay), /relationships/);
    assert.equal((await backups.findOne({ _id: 'latest' })).archive, checkpoint.archive);
    assert.equal(await backups.findOne({ _id: nextDay.toISOString().slice(0, 10) }), null);
    assert.equal(await backups.countDocuments(), 15);
  }
);

// Generate a genuine pre-migration payload without a saved key or user data.
// Also lets the test distinguish malformed data from failed authentication.
function fixture(payload, secret) {
  const header = Buffer.from('DevLog/1');
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(secret, 'hex'), nonce);
  cipher.setAAD(header);
  const body = Buffer.concat([cipher.update(gzipSync(BSON.serialize(payload))), cipher.final()]);
  return Buffer.concat([header, nonce, cipher.getAuthTag(), body]).toString('base64');
}

test('legacy archives export and recover without invented history, incomplete snapshots fail closed', async (t) => {
  const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  const client = new MongoClient(repl.getUri());
  t.after(async () => {
    await client.close();
    await repl.stop();
  });
  const secret = randomBytes(32).toString('hex');
  const createdAt = new Date('2026-01-04T12:00:00Z');
  const db = client.db('legacy');
  const user = new ObjectId();
  const project = new ObjectId();
  const collections = {
    users: [BSON.serialize({ _id: user, email: 'legacy@example.test' })],
    projects: [BSON.serialize({ _id: project, createdBy: user, members: [user], revision: 0 })],
    issues: [], sequences: [], receipts: [],
  };
  const meta = { createdAt, source: db.databaseName };
  const counts = { users: 1, projects: 1, issues: 0, sequences: 0, receipts: 0 };
  const archive = fixture({ ...meta, collections }, secret);
  const store = client.db('legacy_backups').collection('snapshots');
  await store.insertOne({ _id: '2026-01-04', archive, createdAt, counts });
  const restored = client.db('devlog_restore_legacy');
  assert.equal(await readDaily(db, secret, '2026-01-04'), archive);
  assert.deepEqual(await restore(restored, archive, secret), {
    ...counts, activities: 0, reviews: 0, comments: 0, savedviews: 0, importjobs: 0, importrows: 0, sprints: 0, sprintfacts: 0, releases: 0,
    engineeringconnections: 0, pulllinks: 0, engineeringdeliveries: 0, notifications: 0,
  });
  assert.equal((await restored.collection('projects').findOne()).historyStartedAt, undefined);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'devlog-recovery-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'sample.dlbk');
  await fs.writeFile(file, archive, { mode: 0o600 });
  const command = async (args, env) => {
    const result = await promisify(execFile)(process.execPath,
      [require.resolve('../restore-snapshot'), ...args, file], { env: { DEVLOG_BACKUP_KEY: secret, ...env } });
    return JSON.parse(result.stdout);
  };
  const dryRun = await command(['--dry-run']);
  assert.equal(dryRun.dryRun, true);
  assert(!dryRun.recoveredAt);
  const receipt = await command([], { RESTORE_URI: repl.getUri('devlog_restore_cli') });
  assert.deepEqual(receipt.counts, dryRun.counts);
  assert(Number.isFinite(Date.parse(receipt.recoveredAt)));
  const target = client.db('devlog_restore_invalid');
  for (const payload of [
    { ...meta, collections: { ...collections, receipts: undefined } },
    { ...meta, format: 2, counts, records: collections },
    { ...meta, format: 2, counts: { ...counts, activities: 0, reviews: 1 },
      records: { ...collections, activities: [], reviews: [] } },
    { ...meta, format: 3, collections },
  ]) {
    await assert.rejects(restore(target, fixture(payload, secret), secret), /Incomplete|Unsupported/);
  }
  const review = BSON.serialize({ project, issue: new ObjectId(), requester: user, reviewer: new ObjectId() });
  const broken = fixture({ ...meta, format: 2, counts: { ...counts, reviews: 1, activities: 0 },
    records: { ...collections, reviews: [review], activities: [] } }, secret);
  await assert.rejects(restore(target, broken, secret), /relationships/);
  assert.deepEqual(await target.listCollections().toArray(), []);
});

test('snapshot warns at 80% and refuses to replace a recoverable checkpoint above 8 MiB', async (t) => {
  const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  const client = new MongoClient(repl.getUri());
  t.after(async () => {
    await client.close();
    await repl.stop();
  });
  const db = client.db('capacity');
  const store = client.db('capacity_backups').collection('snapshots');
  const secret = randomBytes(32).toString('hex');
  const user = new ObjectId();
  const project = new ObjectId();
  await db.collection('users').insertOne({ _id: user, email: 'sample@example.test' });
  await db.collection('projects').insertOne({ _id: project, createdBy: user, members: [user], revision: 1 });
  await db.collection('sequences').insertOne({ _id: 'DL', counter: 1600 });
  const add = (start, length) => db.collection('issues').insertMany(Array.from({ length }, (_, i) => ({
    issueId: 'DL-' + (i + start), project, reporter: user, description: 'x'.repeat(6000),
  })));
  await add(1, 1200);
  const warnings = [];
  await snapshot(db, secret, new Date(), { warn: (data) => warnings.push(data), info() {} });
  const before = await store.findOne({ _id: 'latest' });
  assert.deepEqual(warnings, [{ bytes: before.bytes, remainingBytes: before.remainingBytes }]);
  assert(before.remainingBytes > 0 && before.remainingBytes < 0.2 * 8 * 1024 * 1024);
  await add(1201, 400);
  await assert.rejects(snapshot(db, secret), /size limit/);
  assert.equal((await store.findOne({ _id: 'latest' })).archive, before.archive);
  assert.equal((await restore(null, before.archive, secret, { dryRun: true })).issues, 1200);
});

test('snapshot validation compares reviews against the content version, including legacy issues', async () => {
  const { names, format } = require('../services/recovery');
  const secret = randomBytes(32).toString('hex');
  const [owner, reviewer, project, issue] = Array.from({ length: 4 }, () => new ObjectId());
  function dryRun(extra, requestedVersion, reviewedVersion) {
    const records = Object.fromEntries(names.map((name) => [name, []]));
    records.users = [owner, reviewer].map((_id) => BSON.serialize({ _id }));
    records.projects.push(BSON.serialize({ _id: project, createdBy: owner, members: [owner, reviewer] }));
    records.issues.push(BSON.serialize({ _id: issue, reporter: owner, project, __v: 3, ...extra }));
    records.reviews.push(BSON.serialize({
      project, issue, requester: owner, reviewer, status: 'approved', requestedVersion, reviewedVersion,
    }));
    const counts = Object.fromEntries(names.map((name) => [name, records[name].length]));
    const archive = fixture({ format, records, counts, source: 'sample', createdAt: new Date() }, secret);
    return restore(null, archive, secret, { dryRun: true });
  }
  assert.equal((await dryRun({}, 1, 3)).reviews, 1);
  assert.equal((await dryRun({ contentVersion: 1 }, 0, 1)).reviews, 1);
  await assert.rejects(dryRun({ contentVersion: 1 }, 1, 2), /relationships/);
  await assert.rejects(dryRun({ contentVersion: 4 }, 0, 1), /relationships/);
});

function archiveOf(rows, secret, format = 3) {
  const records = Object.fromEntries(Object.entries(rows).map(([name, docs]) =>
    [name, docs.map((doc) => BSON.serialize(doc))]));
  const counts = Object.fromEntries(Object.entries(rows).map(([name, docs]) => [name, docs.length]));
  return fixture({ format, records, counts, source: 'practice', createdAt: new Date() }, secret);
}

function workspace() {
  const [owner, editor, viewer, guest, project, sample, issue, parent, other, comment, review] =
    Array.from({ length: 11 }, () => new ObjectId());
  const custom = 's-' + new ObjectId();
  const now = new Date();
  const invitation = {
    _id: new ObjectId(), recipient: guest, role: 'viewer', createdAt: now,
    expiresAt: new Date(+now + 86400000),
  };
  return {
    users: [owner, editor, viewer, guest].map((_id, n) => ({ _id, email: 'member' + n + '@example.test' })),
    projects: [
      {
        _id: project, createdBy: owner, members: [owner, editor, viewer], revision: 5,
        viewers: [viewer], mutedMentions: [editor], invitations: [invitation],
        workflow: [
          { id: 'backlog', name: 'Ready', category: 'backlog' },
          { id: custom, name: 'Verify', category: 'review' },
        ],
      },
      { _id: sample, createdBy: owner, sample: true, members: [owner], revision: 1 },
    ],
    issues: [
      { _id: issue, project, issueId: 'DL-001', reporter: owner, assignee: editor, __v: 3,
        parent, blockedBy: [parent], blockedSince: now, status: custom, category: 'review', commentCount: 1 },
      { _id: parent, project, issueId: 'DL-002', reporter: owner, status: 'backlog', __v: 1 },
      { _id: other, project: sample, issueId: 'DL-003', reporter: owner, status: 'done', __v: 0 },
    ],
    sequences: [{ _id: 'DL', counter: 3 }],
    receipts: [],
    activities: [
      { _id: new ObjectId(), project, issue, actor: owner, revision: 2, sequence: 0,
        kind: 'issue.moved', status: 's-' + new ObjectId(), category: 'backlog', at: now },
      { _id: new ObjectId(), project, issue, actor: editor, revision: 3, sequence: 0,
        kind: 'issue.commented', comment, at: now },
    ],
    reviews: [{ _id: review, project, issue, requester: owner, reviewer: editor, status: 'open', requestedVersion: 3 }],
    comments: [{ _id: comment, project, issue, position: 0, user: editor, text: 'Please check',
      createdAt: now, mentions: [viewer] }],
    savedviews: [{ _id: new ObjectId(), project, owner: viewer, shared: false, pinnedBy: [viewer],
      mode: 'list', name: 'Personal verification', query: { status: custom } }],
  };
}

test('v2 handoff snapshots keep embedded comments and open reviews without fabricating new rows', async () => {
  const secret = randomBytes(32).toString('hex');
  const { comments, savedviews, ...rows } = workspace();
  const { _id, user, text } = comments[0];
  rows.projects = rows.projects.slice(0, 1).map(({ _id, createdBy, members, revision }) =>
    ({ _id, createdBy, members, revision }));
  rows.issues = rows.issues.slice(0, 1).map(({ _id, project, reporter, __v }) =>
    ({ _id, project, reporter, __v, status: 'review', comments: [{ _id: comments[0]._id, user, text }] }));
  rows.activities = rows.activities.slice(1);
  assert.equal(String(rows.activities[0].comment), String(_id));
  const counts = await restore(null, archiveOf(rows, secret, 2), secret, { dryRun: true });
  assert.deepEqual(counts, {
    users: 4, projects: 1, issues: 1, sequences: 1, receipts: 0, activities: 1, reviews: 1,
    comments: 0, savedviews: 0, importjobs: 0, importrows: 0, sprints: 0, sprintfacts: 0, releases: 0,
    engineeringconnections: 0, pulllinks: 0, engineeringdeliveries: 0, notifications: 0,
  });
});

test('v3 refuses corrupt cross-links, cycles, reporting mismatches and access leaks before creating collections', async () => {
  const secret = randomBytes(32).toString('hex');
  const target = { databaseName: 'devlog_restore_invalid', listCollections: () => assert.fail('touched destination') };
  const cases = {
    'outside parent': (r) => { r.issues[0].parent = r.issues[2]._id; },
    'outside blocker': (r) => { r.issues[0].blockedBy = [r.issues[2]._id]; },
    'missing blocker': (r) => { r.issues[0].blockedBy = [new ObjectId()]; },
    'duplicate blocker': (r) => { r.issues[0].blockedBy.push(r.issues[1]._id); },
    'parent cycle': (r) => { r.issues[1].parent = r.issues[0]._id; },
    'blocker cycle': (r) => { r.issues[1].blockedBy = [r.issues[0]._id]; },
    'unknown status': (r) => { r.issues[0].status = 's-' + new ObjectId(); },
    'incorrect category': (r) => { r.issues[0].category = 'done'; },
    'missing custom category': (r) => { delete r.issues[0].category; },
    'inconsistent workflow': (r) => { r.projects[0].workflow[0].category = 'review'; },
    'duplicate columns': (r) => { r.projects[0].workflow.push(r.projects[0].workflow[0]); },
    'comment gap': (r) => { r.issues[0].commentCount = 2; },
    'dual storage': (r) => { r.issues[0].comments = [r.comments[0]]; },
    'cross-project comment': (r) => { r.comments[0].project = r.projects[1]._id; },
    'comment author mismatch': (r) => { r.activities[1].actor = r.users[0]._id; },
    'duplicate mention': (r) => { r.comments[0].mentions.push(r.users[2]._id); },
    'viewer assignment': (r) => { r.issues[0].assignee = r.users[2]._id; },
    'viewer open review': (r) => { r.reviews[0].reviewer = r.users[2]._id; },
    'viewer owner': (r) => { r.projects[0].viewers.push(r.users[0]._id); },
    'private pin leak': (r) => { r.savedviews[0].pinnedBy = [r.users[0]._id]; },
    'inactive saved column': (r) => { r.savedviews[0].query.status = 'done'; },
    'sample membership': (r) => { r.projects[1].members.push(r.users[3]._id); },
    'sample invitation': (r) => { r.projects[1].invitations = r.projects[0].invitations; },
    'sample reporter': (r) => { r.issues[2].reporter = r.users[1]._id; },
  };
  for (const [reason, alter] of Object.entries(cases)) {
    const rows = workspace();
    alter(rows);
    await assert.rejects(restore(target, archiveOf(rows, secret), secret), /relationships/, reason);
  }
});

test('v3 restores workflow, graph, discussion, roles, saved views and indexes while expiring pending access', async (t) => {
  const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  const client = new MongoClient(repl.getUri());
  t.after(async () => {
    await client.close();
    await repl.stop();
  });
  const secret = randomBytes(32).toString('hex');
  const db = client.db('practice');
  const target = client.db('devlog_restore_practice');
  const rows = workspace();
  for (const [name, docs] of Object.entries(rows)) if (docs.length) await db.collection(name).insertMany(docs);
  const counts = Object.fromEntries(Object.entries(rows).map(([name, docs]) => [name, docs.length]));
  Object.assign(counts, { importjobs: 0, importrows: 0, sprints: 0, sprintfacts: 0, releases: 0,
    engineeringconnections: 0, pulllinks: 0, engineeringdeliveries: 0, notifications: 0 });
  const archive = archiveOf(rows, secret, 3);
  assert.deepEqual(await restore(null, archive, secret, { dryRun: true }), counts);
  assert.deepEqual(await target.listCollections().toArray(), []);
  assert.deepEqual(await restore(target, archive, secret), counts);
  const project = rows.projects[0];
  const source = await db.collection('projects').findOne({ _id: project._id });
  assert.deepEqual(source, project);
  const restored = await target.collection('projects').findOne({ _id: project._id });
  const [{ expiresAt }] = restored.invitations;
  assert.ok(expiresAt <= new Date());
  restored.invitations[0].expiresAt = project.invitations[0].expiresAt;
  assert.deepEqual(restored, project);
  for (const [name, docs] of Object.entries(rows)) {
    for (const doc of docs) {
      if (doc === project) continue;
      assert.deepEqual(await target.collection(name).findOne({ _id: doc._id }), doc);
    }
  }
  const indexes = (name) => target.collection(name).indexes();
  assert.ok((await indexes('comments')).some((i) => i.unique && i.key.issue && i.key.position));
  assert.ok((await indexes('comments')).some((i) => i.key.project && i.key.mentions));
  assert.ok((await indexes('savedviews')).some((i) => i.unique && i.key.project && i.key.owner && i.key.name));
  assert.ok((await indexes('issues')).some((i) => i.key.project && i.key.blockedBy));
  assert.ok((await indexes('projects')).some((i) => i.key['invitations.recipient']));
});

function transferWorkspace() {
  const rows = workspace();
  const owner = rows.users[0]._id;
  const source = rows.projects[0];
  const site = 'practice.example.test';
  rows.activities[0].previousCategory = 'review';
  rows.importjobs = [];
  rows.importrows = [];
  function job(projectKey, state, processed, project = new ObjectId()) {
    const record = {
      _id: new ObjectId(), owner, site, projectKey, state, project, active: true,
      total: 2, processed, name: projectKey, digest: 'fixture', totals: { ready: state === 'completed' ? 0 : 2 },
      mapping: { workflow: source.workflow, labels: [] },
    };
    rows.importjobs.push(record);
    return record;
  }
  function row(job, number, extra = {}) {
    const key = job.projectKey + '-' + number;
    const record = {
      _id: new ObjectId(), job: job._id, project: job.project, projectKey: job.projectKey,
      site, number, key, sourceId: 'key:' + key, hash: 'fixture', issue: new ObjectId(), outcome: 'ready',
      ...extra,
    };
    rows.importrows.push(record);
    return record;
  }
  const ready = { title: 'Retry', status: 'backlog', category: 'backlog', reporter: 'me',
    assignee: 'unmapped', labels: [], parent: '', blockedBy: [], comments: [] };
  const queued = job('NEW', 'queued', 0);
  row(queued, 1, { data: ready });
  row(queued, 2, { data: { ...ready, parent: 'NEW-1' } });
  const processing = job('WIP', 'processing', 1);
  const first = row(processing, 1);
  const second = row(processing, 2, { data: ready });
  first.prepared = { card: {
    _id: first.issue, project: first.project, reporter: owner, originalKey: first.key,
    title: 'Fix', status: 'backlog', category: 'backlog', blockedBy: [second.issue], commentCount: 0,
  }, comments: [] };
  const published = job('DONE', 'completed', 2, source._id);
  const item = rows.issues[0];
  item.originalKey = row(published, 1, { issue: item._id, issueId: item.issueId, outcome: 'imported' }).key;
  row(published, 2, { issueId: 'DL-004', outcome: 'deleted' });
  rows.sequences[0].counter = 4;
  return rows;
}

test('v4 validates reservations, mixed staged links and published identities before touching the target', async () => {
  const secret = randomBytes(32).toString('hex');
  const target = { databaseName: 'devlog_restore_invalid', listCollections: () => assert.fail('touched destination') };
  const invalid = {
    'missing source row': (r) => r.importrows.pop(),
    'orphaned row': (r) => { r.importrows[0].job = new ObjectId(); },
    'wrong destination': (r) => { r.importrows[1].project = r.projects[1]._id; },
    'wrong site': (r) => { r.importrows[1].site = 'other.example.test'; },
    'duplicate source': (r) => { r.importrows[1].sourceId = r.importrows[0].sourceId; },
    'staged foreign sprint': (r) => { r.importrows[0].data.sprint = new ObjectId(); },
    'staged sub-cent estimate': (r) => { r.importrows[0].data.hours = 0.123; },
    'staged invalid rank': (r) => { r.importrows[2].prepared.card.planOrder = Infinity; },
    'staged link outside job': (r) => { r.importrows[1].data.parent = 'DONE-1'; },
    'prepared cycle': (r) => { r.importrows[3].data = { ...r.importrows[3].data, blockedBy: ['WIP-1'] }; },
    'lost staged comment': (r) => { r.importrows[2].prepared.card.commentCount = 1; },
    'wrong publication counter': (r) => { r.importjobs[0].totals.ready = 1; },
    'incorrect mapping': (r) => { r.importrows[0].data.category = 'done'; },
    'unapproved owner': (r) => { r.importjobs[2].owner = r.users[1]._id; },
    'repointed identity': (r) => { r.importrows[4].issue = r.issues[2]._id; },
    'live tombstone': (r) => { r.importrows[5].issue = r.issues[1]._id; },
    'temporary content after publication': (r) => { r.importrows[4].data = r.importrows[0].data; },
    'invalid reporting history': (r) => { r.activities[0].previousCategory = 'unexpected'; },
  };
  for (const [reason, alter] of Object.entries(invalid)) {
    const rows = transferWorkspace();
    alter(rows);
    await assert.rejects(restore(target, archiveOf(rows, secret, 4), secret), /relationships/, reason);
  }
  const incomplete = archiveOf(workspace(), secret, 4);
  await assert.rejects(restore(target, incomplete, secret), /Incomplete/);
});

test('a populated format 4 snapshot initializes the three new collections empty', async () => {
  const secret = randomBytes(32).toString('hex');
  const old = transferWorkspace();
  const counts = await restore(null, archiveOf(old, secret, 4), secret, { dryRun: true });
  assert.equal(counts.importrows, old.importrows.length);
  assert.deepEqual([counts.sprints, counts.sprintfacts, counts.releases], [0,0,0]);
});

test('queued and processing imports recover paused with their progress and published ledger', async (t) => {
  const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  const client = new MongoClient(repl.getUri());
  t.after(async () => {
    await client.close();
    await repl.stop();
  });
  const secret = randomBytes(32).toString('hex');
  const rows = transferWorkspace();
  const db = client.db('practice');
  for (const [name, docs] of Object.entries(rows)) if (docs.length) await db.collection(name).insertMany(docs);
  const now = new Date();
  const counts = await snapshot(db, secret, now);
  const archive = await readDaily(db, secret, now.toISOString().slice(0, 10));
  const target = client.db('devlog_restore_transfer');
  assert.equal(counts.importjobs, 3);
  assert.equal(counts.importrows, 6);
  assert.deepEqual(await restore(null, archive, secret, { dryRun: true }), counts);
  assert.deepEqual(await restore(target, archive, secret), counts);
  for (const job of rows.importjobs) {
    const id = { _id: job._id };
    assert.deepEqual(await db.collection('importjobs').findOne(id), job);
    const restored = await target.collection('importjobs').findOne(id);
    assert.deepEqual(restored, { ...job, state: job.state === 'completed' ? 'completed' : 'paused' });
    const exists = await target.collection('projects').countDocuments({ _id: job.project });
    assert.equal(exists, job.state === 'completed' ? 1 : 0);
  }
  for (const row of rows.importrows) {
    assert.deepEqual(await target.collection('importrows').findOne({ _id: row._id }), row);
  }
  const movement = await target.collection('activities').findOne({ kind: 'issue.moved' });
  assert.equal(movement.previousCategory, 'review');
  const indexes = await target.collection('importrows').indexes();
  assert.ok(indexes.some((i) => i.unique && i.key.project && i.key.site && i.key.projectKey && i.key.sourceId));
});

test('a populated v5 archive initializes engineering with no inherited grants or jobs', async () => {
  const secret = randomBytes(32).toString('hex');
  const old = { ...transferWorkspace(), sprints: [], sprintfacts: [], releases: [] };
  const counts = await restore(null, archiveOf(old, secret, 5), secret, { dryRun: true });
  assert.equal(counts.importrows, old.importrows.length);
  assert.deepEqual([counts.engineeringconnections, counts.pulllinks, counts.engineeringdeliveries], [0,0,0]);
});

test('v6 restores with an empty inbox, v7 rejects cross-project or unauthorized inbox references', async () => {
  const secret = randomBytes(32).toString('hex');
  const v6 = { ...transferWorkspace(), sprints: [], sprintfacts: [], releases: [],
    engineeringconnections: [], pulllinks: [], engineeringdeliveries: [] };
  const counts = await restore(null, archiveOf(v6, secret, 6), secret, { dryRun: true });
  assert.equal(counts.notifications, 0);
  const project = v6.projects[0]._id;
  const base = { _id: new (require('mongoose').Types.ObjectId)(), at: new Date(), project, source: 'assignment',
    kind: 'assigned', recipient: v6.projects[0].createdBy, issue: v6.issues[0]._id };
  for (const field of ['issue', 'recipient', 'project']) {
    const records = { ...v6, notifications: [{ ...base, [field]: new (require('mongoose').Types.ObjectId)() }] };
    await assert.rejects(restore(null, archiveOf(records, secret, 7), secret, { dryRun: true }), /Inconsistent/);
  }
});
