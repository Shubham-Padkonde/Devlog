const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { initialize } = require('../services/db');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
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
  process.env.MONGO_URI = replica.getUri('devlog_gh_sync');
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

async function setup(t) {
  const { p, path } = await project();
  t.after(async () => {
    fake.respond = undefined;
    fake.rateLimited = fake.outage = fake.revoked = false;
    await owner.post(path + '/disconnect').send({}).expect(200);
  });
  const item = await issue(p.id, 'Review eclipse trajectory');
  const panel = path + '/issues/' + item._id;
  async function link(number) {
    const pr = pull(number);
    fake.pulls.set(number, pr);
    await owner.post(panel + '/link').send({ number }).expect(200);
    return pr;
  }
  const sync = (who = owner, cursor = 0) => who.post(path + '/reconcile').send({ cursor });
  const details = async () => (await body(owner.get(panel))).pulls;
  return { p, path, panel, item, link, sync, details, health: async () => (await body(owner.get(path))).sync };
}

test('manual evidence separates workflows, orders overlapping runs by attempt, and restricts reviews to this head', async t => {
  const { link, details } = await setup(t);
  const sha = pull(81).head.sha;
  const run = (id, suite, start, end, conclusion) => ({
    id, name: 'build', check_suite: { id: suite }, app: { id: 111 }, head_sha: sha,
    started_at: now(start), completed_at: now(end), conclusion,
  });
  fake.checks.set(sha, [
    run(1, 101, -900, -20, 'success'), run(2, 101, -800, -300, 'failure'),
    run(3, 102, -500, -200, 'success'),
  ]);
  fake.reviews.set(81, [
    { id: 71, submitted_at: now(-500), user: { login: 'jo' }, commit_id: sha, state: 'CHANGES_REQUESTED' },
    { id: 72, submitted_at: now(-200), user: { login: 'jo' }, commit_id: sha, state: 'COMMENTED' },
    { id: 73, submitted_at: now(-100), user: { login: 'jo' }, commit_id: '1'.repeat(40), state: 'APPROVED' },
  ]);
  await link(81);
  const [pr] = await details();
  assert.equal(pr.ci, 'failure');
  assert.deepEqual(pr.checks.map(row => row.state), ['failure', 'success']);
  assert.equal(new Set(pr.checks.map(row => row.name)).size, 2);
  assert.equal(pr.review, 'changes_requested');
  assert.ok(fake.calls.some(path => path.includes(sha + '/check-runs?') && path.includes('filter=all')));
});

test('owner reconciles missed merges, never executes rules or changes issues and sees current and stale health', async t => {
  const { p, item, path, link, health, details, sync } = await setup(t);
  const pr = await link(82);
  await rule(path, { trigger: 'merged', target: 'done' });
  await auth(guest, path);
  await sync(guest).expect(403);
  assert.equal((await health()).state, 'never');
  const before = await Issue.findById(item._id).lean();
  fake.pulls.set(82, { ...pr, title: 'Adjusted path', merged: true, state: 'closed', updated_at: now(), merged_at: now() });
  await sync().expect(200);
  assert.equal((await health()).state, 'current');
  assert.ok(Date.parse((await health()).lastSuccessAt));
  const [updated] = await details();
  assert.equal(updated.state, 'merged');
  assert.equal(updated.title, 'Adjusted path');
  assert.equal(updated.deployed, false);
  assert.deepEqual(await Issue.findById(item._id).lean(), before);
  assert.equal(await Delivery.countDocuments({ project: p._id }), 0);
  await Connection.updateOne({ project: p._id }, { syncedAt: new Date(Date.now() - 3600000) });
  assert.equal((await health()).state, 'stale');
});

test('permission loss, expiry, limits and outages hide private data and never advance reconciliation', async t => {
  const { link, health, panel, sync } = await setup(t);
  await link(83);
  await sync().expect(200);
  const last = (await health()).lastSuccessAt;
  for (const [flag, status, state] of [['outage', 503, 'unavailable'], ['rateLimited', 429, 'limited'], ['revoked', 403, 'denied']]) {
    fake[flag] = true;
    await sync().expect(status);
    const result = await owner.get(panel).expect(200);
    assert.doesNotMatch(result.text, /private-engine|orbital|ghu_|installationId|Sensitive provider/);
    assert.equal(result.body.sync.state, state);
    fake[flag] = false;
    assert.equal((await health()).lastSuccessAt, last);
  }
  fake.tokens.clear();
  assert.equal((await health()).state, 'expired');
});

test('bounded, resumable reconciliation is atomic per batch, skips unlinks and does not overwrite newer heads', async t => {
  const { link, path, panel, health, sync, details } = await setup(t);
  for (const n of [84, 85, 86, 87, 88]) {
    const pr = await link(n);
    fake.pulls.set(n, { ...pr, title: 'Changed ' + n, updated_at: now() });
  }
  await owner.post(panel + '/unlink').send({ number: 85 }).expect(200);
  fake.checks.set(pull(86).head.sha, Array.from({ length: 101 }, () => ({})));
  await sync().expect(409);
  assert.equal((await details()).filter(x => x.title.startsWith('Changed')).length, 0);
  fake.checks.delete(pull(86).head.sha);
  await sync().expect(200);
  const next = await health();
  assert.equal(next.state, 'partial');
  assert.equal(next.cursor, 87);
  assert.equal((await details()).filter(x => x.title.startsWith('Changed')).length, 3);
  await sync().expect(409);
  const pr = fake.pulls.get(88);
  fake.pulls.set(88, { ...pr, updated_at: now(-60000) });
  await sync(owner, next.cursor).expect(409);
  assert.equal((await health()).cursor, next.cursor);
  fake.pulls.set(88, pr);
  await sync(owner, next.cursor).expect(200);
  assert.equal((await health()).state, 'current');
  assert.equal((await details()).filter(x => x.title.startsWith('Changed')).length, 4);
  await owner.post(path + '/disconnect').send({}).expect(200);
  await owner.post(path + '/connect').send(repo).expect(200);
  assert.equal((await health()).state, 'never');
});

test('pending head reveals no old success and a connection change while fetching discards the snapshot', async t => {
  const { p, path, link, sync, details } = await setup(t);
  const pr = await link(89);
  await Link.collection.updateOne({ project: p._id }, { $set: {
    headPending: true, ci: 'success', review: 'approved', checks: [{ key: 'old', value: 'success' }],
    deployed: true, environment: 'private-zone',
  } });
  const [pending] = await details();
  assert.equal(pending.headPending, true);
  assert.equal(pending.ci, 'unknown');
  assert.deepEqual(pending.checks, []);
  assert.equal(pending.review, 'pending');
  assert.equal(pending.deployed, false);
  assert.equal(pending.environment, undefined);
  const changed = { ...pr, title: 'Updated', head: { ...pr.head, sha: 'c'.repeat(40) } };
  fake.pulls.set(89, changed);
  await sync().expect(200);
  const [fresh] = await details();
  assert.equal(fresh.headPending, false);
  assert.equal(fresh.sha, changed.head.sha);
  assert.equal(fresh.deployed, false);
  fake.respond = (req, res) => {
    if (!req.path.endsWith('/pulls/89')) return;
    fake.respond = undefined;
    owner.post(path + '/disconnect').send({}).expect(200)
      .then(() => owner.post(path + '/connect').send(repo).expect(200))
      .then(() => res.json(changed), () => res.sendStatus(500));
    return true;
  };
  await sync().expect(409);
});
