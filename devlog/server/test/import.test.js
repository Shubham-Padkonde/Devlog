const { test, before, after } = require('node:test');
const { randomBytes, randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const http = require('supertest');
const { initialize, Receipt } = require('../services/db');
const { snapshot } = require('../services/snapshots');
const { restore } = require('../restore-snapshot');
const { runBatch } = require('../services/importWorker');
const { fixture, send } = require('../scripts/import-fixture');
const Project = require('../models/Project');
const User = require('../models/User');
const Issue = require('../models/Issue');
const Comment = require('../models/Comment');
const Activity = require('../models/Activity');
const Job = require('../models/ImportJob');
const Row = require('../models/ImportRow');

let db, server, owner, member, viewer, sample;
const origin = 'http://localhost:5173';
const site = 'jira.example.test';
const options = { site, name: 'Orbit launch' };
const imports = '/api/imports/';
const client = (instance = server) => http.agent(instance.app).set('X-DevLog', '1');
async function account(name) {
  const api = client();
  const credentials = { email: name + '@example.test', password: randomUUID() };
  const { body: { user } } = await api.post('/api/auth/register').send({ name, ...credentials }).expect(201);
  return { api, credentials, id: user._id };
}
async function app(automatic = false) {
  const result = await require('../app').createApp({ redisUrl: '', processImports: automatic });
  await new Promise(resolve => result.server.listen(0, '127.0.0.1', resolve));
  return result;
}
before(async () => {
  db = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
    CLIENT_URL: origin, MONGO_URI: db.getUri('devlog_jira'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  server = await app();
  owner = await account('Priya');
  member = await account('Kai');
  viewer = await account('Alex');
  await Project.create({ name: 'Existing', createdBy: owner.id, members: [owner.id, member.id, viewer.id], viewers: [viewer.id] });
  const download = await owner.api.get(imports + 'sample').expect(200);
  sample = download.text;
  assert.match(sample, /ORBIT-1/);
}, { timeout: 90000 });
after(async () => {
  await server?.close();
  await mongoose.disconnect();
  await db?.stop();
});

async function preview(csv = sample, settings = options, user = owner) {
  return (await send(user.api, 'preview', settings, csv).expect(200)).body;
}
async function confirm(csv = sample, settings = options, user = owner) {
  const plan = await preview(csv, settings, user);
  assert(plan.canConfirm, plan.warning);
  return (await send(user.api, 'confirm', { ...settings, token: plan.token }, csv).expect(202)).body;
}
const inspect = async (job) => (await owner.api.get(imports + job._id).expect(200)).body;
async function finish(job) {
  for (let n = 0; n < 120; n++) {
    const current = await inspect(job);
    if (current.state === 'completed') return current;
    await runBatch(job._id);
  }
  assert.fail('Import did not finish');
}
const control = (job, action) => owner.api.post(imports + job._id + '/' + action).send({});

test('preview is private and read-only, confirmation binds exact bytes, mapping and owner', async () => {
  const before = await Project.countDocuments();
  for (const user of [member, viewer]) {
    await send(user.api, 'preview', options, sample).expect(403);
    await send(user.api, 'confirm', options, sample).expect(403);
  }
  const plan = await preview();
  assert.equal(plan.rows.length, 8);
  assert.equal(plan.totals.ready, 6);
  assert.equal(plan.totals.excluded, 1);
  assert.equal(plan.totals.rejected, 1);
  assert(!JSON.stringify(plan).includes('Restricted fictional row'));
  assert.equal(plan.rows[1].data.parent, 'ORBIT-1');
  assert.equal(plan.rows[1].data.comments.length, 2);
  const token = plan.token;
  const other = await account('Other');
  await send(other.api, 'confirm', { ...options, token }, sample).expect(409);
  await send(owner.api, 'confirm', { ...options, token }, sample + '\n').expect(409);
  await send(owner.api, 'confirm', { ...options, token, columns: plan.columns }, sample).expect(409);
  await send(owner.api, 'confirm', { ...options, token: 'expired' }, sample).expect(409);
  await send(owner.api, 'preview', options, 'Key,Summary\nAAA-1,"broken').expect(400);
  await send(owner.api, 'preview', { ...options, site: 'https://private.example.test/path' }, sample).expect(400);
  assert.equal(await Project.countDocuments(), before);
  assert.equal(await Job.countDocuments(), 0);
  assert.equal(await Row.countDocuments(), 0);
  assert.equal(await Issue.countDocuments(), 0);
});

test('interruption, pause, resume and confirmed cancellation leave zero new project records', async () => {
  const before = await Project.countDocuments();
  const job = await confirm(fixture(255, 'CN'));
  await runBatch(job._id);
  assert.equal((await inspect(job)).processed, 100);
  await control(job, 'pause').expect(200);
  await runBatch(job._id);
  assert.equal((await inspect(job)).processed, 100);
  await viewer.api.get(imports + job._id).expect(404);
  await member.api.post(imports + job._id + '/resume').send({}).expect(404);
  await owner.api.get('/api/projects/' + job.project).expect(404);
  await control(job, 'resume').expect(200);
  await runBatch(job._id);
  assert.equal((await inspect(job)).processed, 200);
  await control(job, 'cancel').expect(200);
  await runBatch(job._id);
  assert.equal((await inspect(job)).state, 'cancelled');
  assert.equal(await Row.countDocuments({ job: job._id }), 0);
  assert.equal(await Issue.countDocuments({ project: job.project }), 0);
  assert.equal(await Project.countDocuments(), before);
  const expiring = await confirm(fixture(20, 'CN'));
  await Job.updateOne({ _id: expiring._id }, { expiresAt: new Date(0) });
  await runBatch(expiring._id);
  assert.equal((await inspect(expiring)).state, 'cancelled');
  assert.equal(await Row.countDocuments({ job: expiring._id }), 0);
});

test('source aliases, historical dates, private attribution, second-pass links, no false activity and safe rollback', async () => {
  const existing = await Project.findOne({ name: 'Existing' });
  await mongoose.model('Sequence').updateOne({ _id: 'DL' }, { counter: 122 });
  const native = (await owner.api.post('/api/issues').send({ title: 'Native', projectId: existing.id }).expect(201)).body;
  assert.equal(native.issueId, 'DL-123');
  // Keep one independent issue. The remaining five share the edited story's parent.
  const csv = sample.replaceAll('ORBIT-', 'DL-').replaceAll('DL-2,', 'DL-123,')
    .replace('Alex,DL-1,,2026-01-15', 'Alex,,,2026-01-15');
  const plan = await preview(csv);
  const settings = { ...options,
    statuses: plan.statuses.map(s => s.category === 'review' ? { ...s, name: 'Acceptance' } : s),
    people: plan.people.map(p => p.source === 'Priya' ? { ...p, target: 'me' } : p),
  };
  const count = await User.countDocuments();
  const job = await finish(await confirm(csv, settings));
  assert.equal(job.totals.imported, 6);
  assert.equal(job.rows.length, 8);
  const project = await Project.findById(job.project).select('+invitations');
  assert.deepEqual(project.members.map(String), [owner.id]);
  assert(!project.invitations?.length);
  assert.equal(await User.countDocuments(), count);
  const issues = await Issue.find({ project: job.project }).sort('order');
  assert.equal(issues[0].assignee.toString(), owner.id);
  assert.equal(issues[1].assignee, null);
  assert.equal(issues[1].reporterMapped, true);
  assert.equal(issues[1].originalKey, 'DL-123');
  assert.equal(issues[1].status, project.workflow.find(c => c.name === 'Acceptance').id);
  assert.match(issues[1].description, /नमस्ते/);
  assert.match(issues[1].sourceCreated, /^2026-01-10/);
  assert.equal(String(issues[1].parent), issues[0].id);
  assert.equal(String(issues[2].blockedBy[0]), issues[1].id);
  assert(issues[2].blockedSince);
  const comments = await Comment.find({ issue: issues[1]._id }).sort('position');
  assert.deepEqual(comments.map(c => c.sourceAuthor), ['Priya', 'Alex']);
  assert(comments.every(c => c.imported && !c.mentions?.length));
  const matches = async (actor) => (await actor.api.post('/api/search').send({ q: 'DL-123' }).expect(200)).body.issues;
  assert.deepEqual((await matches(owner)).map(c => c._id), [native._id, issues[1].id]);
  assert.deepEqual((await matches(viewer)).map(c => c._id), [native._id]);
  const report = async () => (await owner.api.get('/api/projects/' + project.id + '/handoff').expect(200)).body;
  assert.equal(await Activity.countDocuments({ project: job.project }), 0);
  assert.deepEqual((await report()).completed, []);
  assert.equal((await report()).blockers.length, 1);
  const label = await owner.api.get('/api/issues/' + issues[1].id).expect(200);
  assert.equal(label.body.comments[1].sourceAuthor, 'Alex');
  await owner.api.put('/api/issues/' + issues[1].id).send({ expectedVersion: 0, title: 'Edited by Priya' }).expect(200);
  await viewer.api.post(imports + job._id + '/rollback').send({}).expect(404);
  await control(job, 'rollback').expect(200);
  const rolled = await inspect(job);
  assert.equal(rolled.state, 'rolledBack');
  assert.equal(rolled.totals.preserved, 5);
  assert.equal(rolled.totals.removed, 1);
  assert.equal((await Issue.findById(issues[1]._id)).title, 'Edited by Priya');
  assert(await Issue.exists({ _id: issues[0]._id }));
  assert(await Issue.exists({ _id: issues[2]._id }));
  await control(job, 'rollback').expect(200);
  await owner.api.delete('/api/projects/' + job.project).send({ expectedRevision: (await Project.findById(job.project)).revision }).expect(204);
  assert.equal(await Job.countDocuments({ project: job.project }), 0);
  assert.equal(await Row.countDocuments({ project: job.project }), 0);
  assert.equal(await Comment.countDocuments({ project: job.project }), 0);
});

test('capacity checks reject unknown, expired, and insufficient hosted budgets before staging', async () => {
  const { capacity } = require('../services/importPlan');
  const hosted = { NODE_ENV: 'production', CLIENT_URL: 'https://board.example.test' };
  const small = await preview();
  const local = { NODE_ENV: 'development', CLIENT_URL: origin };
  assert.equal(await capacity(small, local), '');
  assert.match(await capacity({ rows: Array(101).fill('') }, local), /backup capacity/);
  assert.match(await capacity(small, hosted), /backup capacity/);
  const verified = { ...hosted, DEVLOG_IMPORT_CAPACITY_BYTES: '20000000', DEVLOG_IMPORT_VERIFIED_AT: new Date().toISOString() };
  assert.equal(await capacity(small, verified), '');
  assert.match(await capacity(small, { ...verified, DEVLOG_IMPORT_CAPACITY_BYTES: '100' }), /headroom/);
  assert.match(await capacity(small, { ...verified, DEVLOG_IMPORT_VERIFIED_AT: '2000-02-01' }), /backup capacity/);
});

test('a revoked session pauses staging and replaying an old confirmation cannot revive a cancelled job', async () => {
  const user = await account('Morgan');
  const plan = await preview(sample, options, user);
  const args = { ...options, token: plan.token };
  const job = (await send(user.api, 'confirm', args, sample).expect(202)).body;
  await User.updateOne({ _id: user.id }, { $inc: { sessionVersion: 1 } });
  await runBatch(job._id);
  assert.equal((await Job.findById(job._id)).state, 'paused');
  await user.api.post(imports + job._id + '/resume').send({}).expect(401);
  await user.api.post('/api/auth/login').send(user.credentials).expect(200);
  await user.api.post(imports + job._id + '/resume').send({}).expect(200);
  const staged = await preview(sample, options, user);
  await user.api.post(imports + job._id + '/cancel').send({}).expect(200);
  await send(user.api, 'confirm', { ...options, token: staged.token }, sample).expect(409);
  const retry = await preview(sample, options, user);
  const submit = () => send(user.api, 'confirm', { ...options, token: retry.token }, sample);
  const restarted = (await submit().expect(202)).body;
  await user.api.post(imports + restarted._id + '/cancel').send({}).expect(200);
  await submit().expect(409);
  assert.equal(await Project.countDocuments({ createdBy: user.id }), 0);
  assert.equal(await Job.countDocuments({ owner: user.id, active: true }), 0);
});

test('identical source numbers on two sites have separate identities and deleted destinations invalidate comparisons', async () => {
  const csv = 'Issue id,Issue key,Summary\n84,NOVA-1,Untitled';
  const b = { ...options, site: 'another.example.test' };
  const first = await finish(await confirm(csv));
  const second = await finish(await confirm(csv, b));
  assert.notEqual(first.project, second.project);
  assert.notEqual(first.rows[0].issue, second.rows[0].issue);
  const compare = await preview(csv, { ...options, site: site.toUpperCase() });
  assert(compare.compareOnly);
  const repeat = () => send(owner.api, 'confirm', { ...options, token: compare.token }, csv);
  assert.equal((await repeat().expect(200)).body.project, first.project);
  for (const job of [first, second]) {
    await owner.api.delete('/api/projects/' + job.project).send({ expectedRevision: 1 }).expect(204);
  }
  await repeat().expect(409);
  assert.equal(await Project.countDocuments({ _id: { $in: [first.project, second.project] } }), 0);
});

test('deletion invalidates every original preview but a new explicit import can proceed', async () => {
  const csv = 'Issue key,Issue id,Summary\nVIA-1,620,Take a walk';
  const initial = await preview(csv);
  const alsoOpen = await preview(csv);
  const submit = ticket => send(owner.api, 'confirm', { ...options, token: ticket.token }, csv);
  const project = (await finish((await submit(initial).expect(202)).body)).project;
  await owner.api.delete('/api/projects/' + project).send({ expectedRevision: 1 }).expect(204);
  await submit(initial).expect(409);
  await submit(alsoOpen).expect(409);
  assert.equal(await Job.countDocuments({ projectKey: 'VIA' }), 0);
  const again = await finish((await submit(await preview(csv)).expect(202)).body);
  assert.notEqual(again.project, project);
  await submit(initial).expect(409);
  await owner.api.delete('/api/projects/' + again.project).send({ expectedRevision: 1 }).expect(204);
  const marker = await Receipt.findOne({ _id: /^jira:/ }).lean();
  assert(marker?.created instanceof Date);
  assert(!JSON.stringify(marker).includes(site));
});

test('concurrent sources share a recovery budget and capacity is checked again on resume and publish', async () => {
  const one = fixture(180, 'BUD');
  const two = fixture(180, 'GET');
  const a = await preview(one);
  const b = await preview(two);
  const estimate = Buffer.byteLength(JSON.stringify(a)) * 2 + a.rows.length * 1600;
  const { dataSize } = await mongoose.connection.db.stats();
  const config = process.env;
  config.DEVLOG_IMPORT_VERIFIED_AT = new Date().toISOString();
  const room = String(Math.ceil((dataSize + 1.5 * estimate) / 0.8));
  config.DEVLOG_IMPORT_CAPACITY_BYTES = room;
  try {
    const start = (token, csv) => send(owner.api, 'confirm', { ...options, token }, csv);
    const runs = await Promise.all([start(a.token, one), start(b.token, two)]);
    assert.deepEqual(runs.map(r => r.status).sort(), [202,409]);
    const job = runs.find(r => r.status === 202).body;
    assert.equal(await Job.countDocuments({ state: 'queued' }), 1);
    await runBatch(job._id);
    await control(job, 'pause').expect(200);
    config.DEVLOG_IMPORT_CAPACITY_BYTES = '100';
    await control(job, 'resume').expect(409);
    assert.equal((await inspect(job)).state, 'paused');
    config.DEVLOG_IMPORT_CAPACITY_BYTES = room;
    await control(job, 'resume').expect(200);
    await runBatch(job._id);
    config.DEVLOG_IMPORT_CAPACITY_BYTES = '100';
    await runBatch(job._id);
    assert.equal((await inspect(job)).state, 'paused');
    assert(!await Project.exists({ _id: job.project }));
    config.DEVLOG_IMPORT_CAPACITY_BYTES = room;
    await control(job, 'cancel').expect(200);
    const next = runs[0].status === 202 ? await start(b.token, two) : await start(a.token, one);
    assert.equal(next.status, 202);
    await control(next.body, 'cancel').expect(200);
  } finally {
    delete config.DEVLOG_IMPORT_VERIFIED_AT;
    delete config.DEVLOG_IMPORT_CAPACITY_BYTES;
  }
});

test('a partial export identifies absent source IDs separately and keeps their live destinations', async () => {
  const csv = 'Issue key,Issue id,Summary\nREP-1,101,One\nREP-2,102,Two\nREP-3,103,Three';
  const complete = await finish(await confirm(csv));
  const partial = csv.replace('REP-2,102,Two\n','').replace('REP-3','REP-4');
  const plan = await preview(partial);
  const compared = (await send(owner.api,'confirm',{ ...options, token: plan.token },partial).expect(200)).body;
  assert.equal(compared.rows.length, 2);
  assert.equal(compared.totals.unchanged, 1);
  assert.equal(compared.totals.conflict, 1);
  assert.equal(compared.totals.missing, 1);
  assert.deepEqual(compared.missing.map(r=>[r.key, r.issueId]), [['REP-2', complete.rows[1].issueId]]);
  assert.equal(await Issue.countDocuments({ project: complete.project }), 3);
  await owner.api.delete('/api/projects/' + complete.project).send({ expectedRevision: 1 }).expect(204);
});

test('1,000 rows survive restart, two confirmations, competing workers, receipt expiry, edited replay and recovery', { timeout: 120000 }, async () => {
  const csv = fixture(1000);
  const previewed = await preview(csv);
  const again = () => send(owner.api, 'confirm', { ...options, token: previewed.token }, csv);
  const replies = await Promise.all([again(), again()]);
  assert.deepEqual(replies.map(r => r.status), [202, 202]);
  const job = replies[0].body;
  assert.equal(job._id, replies[1].body._id);
  assert.equal(await Job.countDocuments({ site, projectKey: 'NOV' }), 1);
  await Promise.all([runBatch(job._id), runBatch(job._id)]);
  assert.equal((await inspect(job)).processed, 200);
  assert.equal(await Project.countDocuments({ _id: job.project }), 0);
  const secret = randomBytes(32).toString('hex');
  const dbName = mongoose.connection.name;
  async function recover(name) {
    const connection = mongoose.connection;
    await snapshot(connection.db, secret);
    const copy = await connection.client.db(dbName + '_backups').collection('snapshots').findOne({ _id: 'latest' });
    const target = connection.client.db('devlog_restore_' + name);
    const counts = await restore(target, copy.archive, secret);
    assert.equal(counts.importrows, 1000);
    return target;
  }
  const staged = await recover('staged');
  assert.equal((await staged.collection('importjobs').findOne({ state: 'paused' })).processed, 200);
  // No active application state or in-memory queue survives this restart.
  await server.close();
  await mongoose.disconnect();
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  server = await app(true);
  owner.api = client();
  await owner.api.post('/api/auth/login').send(owner.credentials).expect(200);
  let receipt;
  for (let i = 0; i < 120; i++) {
    receipt = await inspect(job);
    if (['completed', 'failed'].includes(receipt.state)) break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.equal(receipt.state, 'completed');
  assert.equal(receipt.totals.imported, 997);
  assert.equal(receipt.totals.rejected, 2);
  assert.equal(receipt.totals.excluded, 1);
  assert.equal(receipt.totals.unresolved, 4);
  assert.equal(receipt.rows.length, 1000);
  assert(receipt.rows[994].unresolved);
  assert(receipt.rows[995].unresolved || receipt.rows[996].unresolved);
  assert(!JSON.stringify(receipt.rows[3]).includes('https://'));
  assert.equal(await Issue.countDocuments({ project: job.project }), 997);
  assert.equal(await Comment.countDocuments({ project: job.project }), 198);
  assert.equal(await Row.countDocuments({ job: job._id, $or: [{ data: { $exists: true } }, { prepared: { $exists: true } }] }), 0);
  await Receipt.deleteMany({});
  const replay = (await again().expect(200)).body;
  assert.equal(replay.state, 'compared');
  assert.equal(replay.totals.unchanged, 997);
  await owner.api.put('/api/issues/' + receipt.rows[6].issue).send({ expectedVersion: 0, title: 'Human edit' }).expect(200);
  const edited = (await again().expect(200)).body;
  assert.equal(edited.totals.conflict, 1);
  assert.equal(edited.totals.unchanged, 996);
  const modified = csv.replace('Catalog task 8"', 'Modified summary"');
  const newPlan = await preview(modified);
  const diff = (await send(owner.api, 'confirm', { ...options, token: newPlan.token }, modified).expect(200)).body;
  assert.equal(diff.totals.conflict, 2);
  assert.equal(await Comment.countDocuments({ project: job.project }), 198);
  const target = await recover('published');
  assert.equal(await target.collection('issues').countDocuments({ project: new mongoose.Types.ObjectId(job.project) }), 997);
  assert.equal(await target.collection('comments').countDocuments(), 198);
  assert.equal((await target.collection('issues').findOne({ title: 'Human edit' })).originalKey, 'NOV-7');
  await control(job, 'rollback').expect(200);
  const rolled = await inspect(job);
  assert.equal(rolled.totals.preserved, 1);
  assert.equal(rolled.totals.removed, 996);
  assert.equal((await Issue.findOne({ project: job.project })).title, 'Human edit');
});
