const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { initialize } = require('../services/db');
const { snapshot, readDaily, open } = require('../services/snapshots');
const { decodeAndCheck } = require('../services/recovery');
const { restore } = require('../restore-snapshot');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Activity = require('../models/Activity');
const { Connection, Delivery, Link } = require('../models/Engineering');
const { fakeGithub, pull } = require('./fixtures/github');

let replica, owner, ownerId, guest, guestId, fake, app, repo;
const login = { name: 'Orbit', email: 'orbit@example.test', password: randomUUID() };
const client = () => request.agent(app.app).set('X-DevLog','1');
const body = async response => (await response.expect(200)).body;
const issue = (projectId, title) => owner.post('/api/issues').send({ projectId, title }).expect(201).then(r => r.body);
const now = (ms = 0) => new Date(Date.now() + ms).toISOString();
const auth = async (user, path) => {
  const { url } = await body(user.post(path + '/authorize').send({}));
  const callback = await fake.callback(url);
  await user.get(callback).expect(302);
  await user.get(callback).expect(403);
};
before(async () => {
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(), CLIENT_URL: 'http://localhost:5173',
  });
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  process.env.MONGO_URI = replica.getUri('devlog_gh_acceptance');
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  fake = await fakeGithub();
  const { installationId, repoId } = fake.repo;
  repo = { installationId, repoId };
  app = await require('../app').createApp({ redisUrl: '', github: fake.github, processEngineering: false });
  owner = client();
  guest = client();
  ownerId = (await owner.post('/api/auth/register').send(login).expect(201)).body.user._id;
  guestId = (await guest.post('/api/auth/register').send({
    name: 'Moon', email: 'moon@example.test', password: randomUUID(),
  }).expect(201)).body.user._id;
}, { timeout: 90000 });
after(async () => {
  await app?.close();
  await fake?.close();
  await mongoose.disconnect();
  await replica?.stop();
});

async function project() {
  const p = await Project.create({ name: 'Atlas', members: [ownerId, guestId], createdBy: ownerId });
  const path = '/api/projects/' + p.id + '/engineering';
  await auth(owner, path);
  const list = await body(owner.get(path + '/repositories'));
  assert.deepEqual(list.repositories, [fake.repo]);
  await owner.post(path + '/connect').send(repo).expect(200);
  return { p, path };
}
async function rule(path, input) {
  const { preview, summary } = await body(owner.post(path + '/preview').send(input));
  assert(summary.includes('When'));
  await owner.post(path + '/rules').send({ ...input, preview, enabled: true }).expect(200);
}
function send(kind, data, delivery = randomUUID(), status = 202, sign = true) {
  const raw = JSON.stringify({
    repository: { id: repo.repoId }, installation: { id: repo.installationId }, ...data,
  });
  return request(app.app).post('/api/github/webhook').set('Content-Type', 'application/json')
    .set('X-GitHub-Event', kind).set('X-GitHub-Delivery', delivery)
    .set('X-Hub-Signature-256', fake.sign(sign ? raw : raw + ' ')).send(raw).expect(status);
}
async function receive(kind, data) {
  const delivery = randomUUID();
  await send(kind, data, delivery);
  assert.equal(await app.engineering.run(), true);
  return Delivery.findOne({ delivery }).lean();
}

test('authorized OAuth → one transition → CI → merge → verified deployment → outage recovery and revocation', async () => {
  const { p, path } = await project();
  const item = await issue(p.id, 'Implement flight plan');
  const panel = path + '/issues/' + item._id;
  const number = 51;
  const pr = pull(number, { title: 'Flight plan ' + item.issueId });
  fake.pulls.set(number, pr);
  const sha = pr.head.sha;
  await owner.post(panel + '/link').send({ number }).expect(200);
  const latest = async () => (await body(owner.get(panel))).pulls[0];
  const status = async () => (await Issue.findById(item._id)).status;
  assert.equal((await latest()).author, 'luna');
  assert.equal((await latest()).state, 'open');
  assert.equal((await body(owner.get(path))).rules.length, 0);
  assert.equal(await status(), 'backlog');
  await rule(path, { trigger: 'opened', from: 'backlog', target: 'review' });
  await rule(path, { trigger: 'failed' });
  await rule(path, { trigger: 'deployed' });
  const opened = { action: 'opened', pull_request: { ...pr, updated_at: now(500) } };
  const key = randomUUID();
  await send('pull_request', opened, key, 401, false);
  await send('pull_request', { ...opened, pull_request: {} }, key, 400);
  await Promise.all([send('pull_request', opened, key), send('pull_request', opened, key), send('pull_request', opened)]);
  assert.equal(await Delivery.countDocuments({ project: p._id }), 1);
  await Promise.all([app.engineering.run(), app.engineering.run()]);
  const processed = await Delivery.findOne({ project: p._id, kind: 'pull_request' }).lean();
  assert.equal(processed.state, 'done', JSON.stringify(processed));
  assert.equal(await status(), 'review', JSON.stringify(processed.results));
  await send('pull_request', opened);
  assert.equal(await app.engineering.run(), false);
  const old = await receive('pull_request', { action: 'closed', pull_request: { ...pr, state: 'closed' } });
  assert.equal(old.state, 'ignored');
  assert.equal((await latest()).state, 'open');
  assert.equal(await Activity.countDocuments({ issue: item._id, kind: 'issue.moved' }), 1);
  const check = (id, conclusion) => ({ action: 'completed',
    check_run: { id, check_suite: { id: 1 }, head_sha: sha, name: 'Build', conclusion, completed_at: now(1000 + id) } });
  await receive('check_run', check(100, 'failure'));
  assert.equal((await latest()).ci, 'failure');
  assert.equal((await latest()).warning, true);
  await receive('check_run', check(101, 'success'));
  assert.equal((await latest()).ci, 'success');
  assert.equal((await latest()).warning, false);
  const merged = { ...pr, state: 'closed', merged: true, merged_at: now(2000), updated_at: now(2000),
    merge_commit_sha: 'b'.repeat(40) };
  await receive('pull_request', { action: 'closed', pull_request: merged });
  assert.equal((await latest()).state, 'merged');
  assert.equal((await latest()).deployed, false);
  const deployment = { id: 79, sha: merged.merge_commit_sha, environment: 'preview' };
  const proof = { id: 81, state: 'success', created_at: now(3000), environment: 'preview' };
  fake.deployments.set(deployment.id, deployment);
  fake.deploymentStatuses.set(deployment.id, [proof]);
  await receive('deployment_status', { deployment, deployment_status: { ...proof, id: 80 } });
  assert.equal((await latest()).deployed, false);
  await receive('deployment_status', { deployment, deployment_status: proof });
  assert.equal((await latest()).deployed, true);
  assert.equal((await latest()).environment, 'preview');
  fake.outage = true;
  const outage = await body(owner.get(panel));
  assert.equal(outage.authorized, false);
  assert.doesNotMatch(JSON.stringify(outage), /orbit\/|Flight plan|Sensitive provider error|ghu_/);
  assert((await issue(p.id, 'Available during outage'))._id);
  const failed = await receive('push', { ref: 'refs/heads/' + item.issueId, after: sha });
  assert.equal(failed.state, 'pending');
  fake.outage = false;
  await Delivery.updateOne({ _id: failed._id }, { availableAt: new Date(0) });
  await app.engineering.run();
  assert.equal((await Delivery.findById(failed._id)).state, 'done');
  const history = await body(owner.get(path + '/history'));
  assert(history.items.some(i => i.attempts === 2 && i.state === 'done'));
  assert.doesNotMatch(JSON.stringify(history), /ghu_|"lease"|"data"|"digest"/);
  fake.revoked = true;
  assert.equal((await body(owner.get(panel))).authorized, false);
  await owner.get(path + '/history').expect(403);
  await send('installation_repositories', { action: 'removed', repositories_removed: [{ id: repo.repoId }] }, randomUUID(), 204);
  fake.revoked = false;
  const disconnected = await body(owner.get(panel));
  assert(!disconnected.connected && !disconnected.pulls && !disconnected.repository);
  await owner.post(path + '/connect').send(repo).expect(200);
  await send('installation_repositories', { action: 'removed', repositories_removed: [{ id: repo.repoId }] }, randomUUID(), 204);
  assert.equal((await latest()).state, 'merged');
  assert((await body(owner.get(path))).rules.every(r => !r.enabled));
  await owner.post(path + '/disconnect').send({}).expect(200);
});

test('membership alone does not expose private links, other projects, grants or owner controls', async () => {
  const { p, path } = await project();
  const item = await issue(p.id, 'Calculate route');
  const panel = path + '/issues/' + item._id;
  const other = await Project.create({ name: 'Elsewhere', createdBy: ownerId, members: [ownerId] });
  const otherIssue = await issue(other.id, 'Compute orbit');
  const pr = pull(97, { title: 'Confidential polar orbit', draft: true });
  fake.pulls.set(97, pr);
  fake.reviews.set(97, [{ id: 22, user: { login: 'lunar' }, state: 'APPROVED', submitted_at: now() }]);
  fake.checks.set(pr.head.sha, [{ id: 23, name: 'Build', conclusion: 'failure', completed_at: now() }]);
  await owner.post('/api/projects/' + other.id + '/engineering/connect').send(repo).expect(409);
  await owner.post(path + '/issues/' + otherIssue._id + '/link').send({ number: 97 }).expect(404);
  await owner.post(panel + '/link').send({ number: 97 }).expect(200);
  const record = (await body(owner.get(panel))).pulls[0];
  assert.deepEqual([record.state, record.review, record.ci, record.warning], ['draft','approved','failure',false]);
  for (const route of [panel, path, '/api/issues/' + item._id, '/api/dashboard', '/api/projects/' + p.id]) {
    const result = await guest.get(route).expect(200);
    assert.doesNotMatch(result.text, /private-engine|Confidential polar|ghu_|installationId/);
  }
  await guest.get(path + '/repositories').expect(403);
  await guest.post(panel + '/link').send({ number: 97 }).expect(403);
  await guest.post(path + '/disconnect').send({}).expect(403);
  await guest.get('/api/projects/' + other.id + '/engineering').expect(404);
  await auth(guest, path);
  assert.equal((await body(guest.get(panel))).pulls[0].number, 97);
  await guest.get(path + '/history').expect(403);
  await guest.post(path + '/preview').send({ trigger: 'failed' }).expect(403);
  await Project.updateOne({ _id: p._id }, { $set: { viewers: [guestId] } });
  await guest.post(panel + '/unlink').send({ number: 97 }).expect(403);
  await Project.updateOne({ _id: p._id }, { $set: { viewers: [] } });
  await guest.post(panel + '/unlink').send({ number: 97 }).expect(200);
  await receive('pull_request', { action: 'edited', pull_request: { ...pr, title: item.issueId, updated_at: now(10) } });
  assert.equal((await body(owner.get(panel))).pulls.length, 0);
  await Project.updateOne({ _id: p._id }, { $pull: { members: guestId } });
  await guest.get(panel).expect(404);
  await guest.post(panel + '/link').send({ number: 97 }).expect(404);
  const selected = { trigger: 'merged', target: 'review' };
  const { preview } = await body(owner.post(path + '/preview').send(selected));
  await owner.post(path + '/rules').send({ ...selected, target: 'done', preview, enabled: true }).expect(409);
  await owner.post(path + '/rules').send({ ...selected, preview, enabled: true }).expect(200);
  fake.outage = true;
  await owner.post(path + '/disable').send({ trigger: 'merged' }).expect(200);
  await owner.post(path + '/disconnect').send({}).expect(200);
  fake.outage = false;
  await owner.post(path + '/connect').send(repo).expect(200);
  await owner.post(path + '/rules').send({ ...selected, preview, enabled: true }).expect(409);
  await owner.post(path + '/disconnect').send({}).expect(200);
});

test('signed events match exact native and historical keys without cross-linking a second project', async () => {
  const { p, path } = await project();
  const make = (issueId, originalKey, project = p._id) => Issue.create({
    title: 'Astronomy', issueId, originalKey, project, reporter: ownerId,
  });
  const a = await make('DL-12'), b = await make('DL-123'), c = await make('DL-124','OL-1');
  const other = await Project.create({ name: 'Unrelated', createdBy: ownerId, members: [ownerId] });
  const elsewhere = await make('DL-125', 'OL-1', other._id);
  await make('DL-126','DL-12');
  const link = pull(34, { title: 'DL-123 DL-125 DL-12', body: 'OL-1' });
  const run = await receive('pull_request', { action: 'opened', pull_request: link });
  assert.match(run.message, /ambiguous/i);
  const linked = await Link.find({ project: p._id }).distinct('issue');
  assert.deepEqual(linked.map(String).sort(), [b.id,c.id].sort());
  assert.equal(await Link.countDocuments({ issue: { $in: [a._id,elsewhere._id] } }), 0);
  assert.equal((await Issue.findById(b._id)).status, 'backlog');
  await owner.post(path + '/disconnect').send({}).expect(200);
  await owner.delete('/api/projects/' + p.id).send({ expectedRevision: (await Project.findById(p.id)).revision }).expect(204);
  for (const model of [Connection, Link, Delivery]) assert.equal(await model.countDocuments({ project: p._id }), 0);
  await other.deleteOne();
  await elsewhere.deleteOne();
});

test('encrypted recovery isolates credentials, revokes rules, checks link integrity and keeps the executed ledger', async () => {
  const { p, path } = await project();
  const item = await issue(p.id, 'Archive regression');
  const scope = { project: p._id };
  await rule(path, { trigger: 'opened', target: 'review' });
  const pr = pull(74, { title: item.issueId });
  await receive('pull_request', { action: 'opened', pull_request: pr });
  await send('push', { ref: 'refs/heads/' + item.issueId, after: pr.head.sha });
  const db = mongoose.connection.db;
  const stamp = new Date();
  const secret = randomBytes(32).toString('hex');
  const counts = await snapshot(db, secret, stamp);
  const archive = await readDaily(db, secret, stamp.toISOString().slice(0, 10));
  const bytes = await open(archive, secret);
  for (const token of [...fake.tokens, fake.github.clientSecret, fake.github.webhookSecret]) assert(!bytes.includes(token));
  const { BSON } = mongoose.mongo;
  const invalid = BSON.deserialize(bytes, { promoteBuffers: true });
  const links = invalid.records.pulllinks;
  const row = BSON.deserialize(links[0]);
  row.issue = new mongoose.Types.ObjectId();
  links[0] = BSON.serialize(row);
  assert.throws(() => decodeAndCheck(BSON.serialize(invalid)), /Inconsistent/);
  const target = db.client.db('devlog_restore_engineering');
  assert.deepEqual(await restore(target, archive, secret), counts);
  const conn = await target.collection('engineeringconnections').findOne(scope);
  assert(!conn.active && !conn.rules[0].enabled);
  assert.equal(await target.collection('engineeringdeliveries').countDocuments({ ...scope, state: 'done' }), 1);
  assert.equal(await target.collection('engineeringdeliveries').countDocuments({ ...scope, state: 'ignored' }), 1);
  assert.equal((await target.collection('pulllinks').findOne(scope)).number, 74);
  assert.equal((await target.collection('issues').findOne({ _id: new mongoose.Types.ObjectId(item._id) })).status, 'review');
  assert((await target.collection('engineeringconnections').indexes()).some(i => i.unique && i.key.repoId && i.partialFilterExpression));
  assert((await Connection.findOne(scope)).active);
  await owner.post(path + '/disconnect').send({}).expect(200);
});

test('manual linking preserves independent suites, overlapping reruns and current-head decisions', async () => {
  const { p, path } = await project();
  const item = await issue(p.id, 'Manual link ordering');
  const panel = path + '/issues/' + item._id;
  const number = 451, pr = pull(number), sha = pr.head.sha;
  fake.pulls.set(number, pr);
  const build = (id, suite, conclusion, ms) => ({
    id, app: { id: 16 }, name: 'build', check_suite: { id: suite }, head_sha: sha,
    conclusion, completed_at: now(ms),
  });
  fake.checks.set(sha, [build(1, 31, 'failure', 1), build(2, 32, 'failure', 7), build(3, 32, 'success', 4)]);
  fake.reviews.set(number, [
    { id: 11, user: { login: 'hal' }, commit_id: sha, state: 'APPROVED', submitted_at: now(1) },
    { id: 12, user: { login: 'hal' }, commit_id: sha, state: 'COMMENTED', submitted_at: now(2) },
    { id: 13, user: { login: 'gia' }, commit_id: 'b'.repeat(40), state: 'CHANGES_REQUESTED', submitted_at: now(3) },
  ]);
  await owner.post(panel + '/link').send({ number }).expect(200);
  const record = (await body(owner.get(panel))).pulls[0];
  assert.equal(record.ci, 'failure');
  assert.equal(record.checks.length, 2);
  assert.match(record.checks[0].name, /build.*31/);
  assert.match(record.checks[1].name, /build.*32/);
  assert.deepEqual(record.checks.map(c => c.state), ['failure', 'success']);
  assert.equal(record.review, 'approved');
  await owner.post(path + '/disconnect').send({}).expect(200);
});
