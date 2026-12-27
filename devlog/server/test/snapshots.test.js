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
    const counts = { users: 1, projects: 1, issues: 1, sequences: 1, receipts: 1, activities: 0, reviews: 0, comments: 0, savedviews: 0 };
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
  assert.deepEqual(await restore(restored, archive, secret), { ...counts, activities: 0, reviews: 0, comments: 0, savedviews: 0 });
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
