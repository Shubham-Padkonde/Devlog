const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const http = require('supertest');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const { initialize } = require('../services/db');

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.JWT_SECRET = randomUUID();
const { createApp } = require('../app');
let repl, app, api, owner, member, viewer, outsider;
async function account(name) {
  const result = await api.post('/api/auth/register').set('X-DevLog', '1')
    .send({ name, password: randomUUID(), email: name + '@example.test' }).expect(201);
  return { ...result.body.user, cookie: result.headers['set-cookie'][0].split(';')[0] };
}
function request(user, method, route, data) {
  const r = api[method]('/api/' + route).set('Cookie', user.cookie).set('X-DevLog', '1');
  return data ? r.send(data) : r;
}
const get = async (user, route) => (await request(user, 'get', route).expect(200)).body;
const post = (user, route, body) => request(user, 'post', route, body);
const project = async () => (await post(owner, 'projects', { name: 'Team' }).expect(201)).body;
const invite = (p, user, role = 'member') =>
  post(owner, 'projects/' + p._id + '/invitations', { userId: user._id, role });
const respond = (user, invitation, action = 'accept') =>
  post(user, 'projects/invitations/' + invitation._id + '/respond', { action });
async function join(p, user, role) {
  const invitation = (await invite(p, user, role).expect(201)).body;
  return (await respond(user, invitation).expect(200)).body;
}

before(async () => {
  repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  process.env.MONGO_URI = repl.getUri('devlog_inbox');
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  app = await createApp({ redisUrl: '' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  api = http(app.server);
  owner = await account('Priya');
  member = await account('Alex');
  viewer = await account('Kai');
  outsider = await account('Rosa');
});
after(async () => {
  await app?.close();
  await mongoose.disconnect();
  await repl?.stop();
});

const Notification = require('../models/Notification');
const inbox = (who, query = '') => get(who, 'inbox' + query);
const count = async who => (await get(who, 'inbox/count')).unread;
const create = async (p, extras = {}) => (await post(owner, 'issues', {
  projectId: p._id, title: 'Synchronize branch permissions', ...extras,
}).expect(201)).body;
const prefs = (user, preferences) => request(user, 'put', 'inbox/preferences', { preferences }).expect(204);
const kinds = async (user, p) => (await inbox(user)).items.filter(i => i.project === p._id).map(i => i.kind);

test('only active invitations are visible, recipient and project access are independent', async () => {
  const p = await project();
  const entry = (await invite(p, member).expect(201)).body;
  const [{ invitation, kind, projectName }] = (await inbox(member)).items;
  assert.deepEqual([invitation, kind, projectName], [entry._id, 'invitation', p.name]);
  assert.equal(await count(member), 1);
  assert.equal(await count(viewer), 0);
  await request(member, 'get', 'projects/' + p._id).expect(404);
  await request(owner, 'delete', 'projects/' + p._id + '/invitations/' + entry._id).expect(204);
  assert.equal(await count(member), 0);
  await invite(p, member).expect(201);
  await Project.updateOne({ _id: p._id }, { $set: { 'invitations.0.expiresAt': new Date(0) } });
  assert.equal(await count(member), 0);
  await join(p, member);
  assert.equal(await count(member), 0);
  assert.equal(await Notification.countDocuments({ project: p._id }), 0);
});

test('assignment, explicit mention, ordinary comment, review and reassignment produce one notice per recipient', async () => {
  const p = await project();
  await join(p, member);
  await join(p, viewer, 'viewer');
  let card = await create(p, { assignee: member._id });
  const path = 'issues/' + card._id;
  assert.deepEqual(await kinds(member, p), ['assigned']);
  const key = randomUUID();
  const mention = () => post(owner, path + '/comments', { text: 'Take a look', mentions: [member._id] })
    .set('Idempotency-Key', key).expect(200);
  await Promise.all([mention(), mention()]);
  assert.deepEqual(await kinds(member, p), ['mention', 'assigned']);
  const newest = (await inbox(member)).items[0];
  assert.equal(newest.comment, (await get(owner, path)).comments.at(-1)._id);
  assert.equal(newest.issue.title, card.title);
  assert(!JSON.stringify(newest).includes('Take a look'));
  await request(viewer, 'post', 'inbox/read', { ids: [newest._id], read: true }).expect(204);
  assert.equal(await count(member), 2);
  await request(member, 'post', 'inbox/read', { ids: [newest._id], read: true }).expect(204);
  assert.equal(await count(member), 1);
  await request(member, 'post', 'inbox/read', { ids: [newest._id], read: false }).expect(204);
  card = (await post(owner, path + '/comments', { text: 'Please check version two' }).expect(200)).body;
  card = (await post(owner, path + '/reviews', { reviewer: member._id, expectedVersion: card.__v }).expect(201)).body;
  assert.deepEqual(await kinds(member, p), ['review.requested','comment','mention','assigned']);
  card = (await post(member, path + '/reviews/' + card.reviews[0]._id,
    { action: 'changes', expectedVersion: card.__v }).expect(200)).body;
  assert.deepEqual(await kinds(owner, p), ['review.changes']);
  await post(member, 'inbox/read', { all: true }).expect(204);
  assert.equal(await count(member), 0);
  await request(owner, 'put', path, { assignee: null, expectedVersion: card.__v }).expect(200);
  assert.deepEqual((await inbox(member, '?unread=true')).items.map(row => row.kind), ['unassigned']);
  assert.equal(await count(viewer), 0);
  const latest = await get(owner, path);
  await request(owner, 'delete', path, { expectedVersion: latest.__v }).expect(204);
  assert.equal(await Notification.countDocuments({ project: p._id }), 0);
});

test('per-account settings merge concurrent categories, respect project mutes and cannot be read on a roster', async () => {
  const p = await project();
  await join(p, member);
  await Promise.all([prefs(member, { comments: false }), prefs(member, { assignments: false })]);
  const card = await create(p, { assignee: member._id });
  const path = 'issues/' + card._id + '/comments';
  await post(owner, path, { text: 'No general alert' }).expect(200);
  await post(owner, path, { text: 'One explicit alert', mentions: [member._id] }).expect(200);
  await request(member, 'put', 'issues/mentions/' + p._id, { muted: true }).expect(204);
  await post(owner, path, { text: 'Muted', mentions: [member._id] }).expect(200);
  assert.deepEqual(await kinds(member, p), ['mention']);
  assert(!JSON.stringify(await get(owner, 'projects')).includes('inboxPreferences'));
  await request(member, 'put', 'inbox/preferences', { preferences: { all: true } }).expect(400);
  await prefs(member, { comments: true, assignments: true });
  await request(owner, 'delete', 'projects/' + p._id + '/members/' + member._id).expect(200);
  assert.deepEqual(await kinds(member, p), []);
  await join(p, member);
  assert.deepEqual(await kinds(member, p), []);
});

test('blocker resolved, deadline scheduled exactly once and removed when the card is finished', async () => {
  const p = await project();
  await join(p, member);
  const today = new Date().toISOString().slice(0,10);
  let card = await create(p, { due: '2099-01-01', assignee: member._id });
  const source = await create(p);
  const path = 'issues/' + card._id;
  assert.deepEqual(await kinds(member,p), ['assigned']);
  card = (await request(owner, 'put', path, { due: today, expectedVersion: card.__v }).expect(200)).body;
  await request(owner, 'put', path, { title: 'Still due', expectedVersion: card.__v }).expect(200);
  card = await get(owner,path);
  await post(owner, path + '/links', { target: source._id, kind: 'blockedBy', expectedVersion: card.__v }).expect(200);
  const done = async target => post(owner, 'issues/' + target._id + '/move',
    { status: 'done', toIndex: 0, expectedRevision: (await get(owner, 'projects/' + p._id)).revision }).expect(200);
  await done(source);
  assert.deepEqual(await kinds(member,p), ['unblocked','blocked','due','assigned']);
  await done(card);
  assert.deepEqual(await kinds(member,p), ['unblocked','blocked','assigned']);
});

test('keyset paging on tied timestamps, scoped cursors, mark all and fresh membership on every page', async () => {
  const p = await project();
  await join(p, outsider);
  const card = await create(p);
  const at = new Date();
  await Notification.insertMany(Array.from({ length: 49 }, () => ({
    project: p._id, issue: card._id, actor: owner._id, recipient: outsider._id, source: randomUUID(), kind: 'comment', at,
  })));
  const first = await inbox(outsider);
  assert.equal(first.items.length, 20);
  await request(viewer, 'get', 'inbox?cursor=' + first.next).expect(409);
  await request(outsider, 'get', 'inbox?unread=true&cursor=' + first.next).expect(409);
  const second = await inbox(outsider, '?cursor=' + first.next);
  const last = await inbox(outsider, '?cursor=' + second.next);
  assert.equal(new Set([...first.items, ...second.items, ...last.items].map(i => i._id)).size, 49);
  assert.equal(last.next, null);
  await post(outsider, 'inbox/read', { all: true }).expect(204);
  assert.equal(await count(outsider), 0);
  await request(owner, 'delete', 'projects/' + p._id + '/members/' + outsider._id).expect(200);
  assert.equal((await inbox(outsider, '?cursor=' + first.next)).items.length, 0);
  assert.equal(await Notification.countDocuments({ project: p._id }), 0);
});

test('only the owner receives a final automation failure, without private provider fields or retry noise', async () => {
  const { Connection, Delivery } = require('../models/Engineering');
  const p = await project();
  await join(p, viewer, 'viewer');
  const scope = { project: p._id, installationId: 9001, repoId: 9002, generation: randomUUID() };
  const connection = await Connection.create({ ...scope, active: true, connectedAt: new Date(), owner: owner._id,
    rules: [{ trigger: 'opened', target: 'review', enabledAt: new Date(), enabled: true }] });
  const job = await Delivery.create({ ...scope, delivery: randomUUID(), kind: 'pull_request', at: new Date(),
    data: { title: 'Confidential private branch', number: 18 } });
  const consumer = require('../services/engineering').worker({ enabled: false, provider: {
    access: async () => { throw Object.assign(Error('Secret branch title'), { safe: true, status: 503 }); },
  } });
  for (let step = 1; step <= 4; ++step) {
    await Delivery.updateOne({ _id: job._id }, { $set: { availableAt: new Date(0) } });
    await consumer.run();
    assert.deepEqual(await kinds(owner, p), step === 4 ? ['automation'] : []);
  }
  assert.deepEqual(await kinds(viewer, p), []);
  assert(!/Secret branch|Confidential|repoId|installationId/.test(JSON.stringify(await inbox(owner))));
  await mongoose.connection.transaction(session => require('../routes/githubWebhook').stop(connection, session));
  assert.deepEqual(await kinds(owner,p), []);
});

test('restored inbox preserves unread state, preferences and links without reviving unaccepted invitations', async () => {
  const { snapshot, readDaily } = require('../services/snapshots');
  const { restore } = require('../restore-snapshot');
  const secret = require('node:crypto').randomBytes(32).toString('hex');
  const db = mongoose.connection.db;
  const p = await project();
  await join(p, member);
  await invite(p, viewer, 'viewer').expect(201);
  const first = await create(p, { assignee: member._id });
  await post(member, 'inbox/read', { all: true }).expect(204);
  await prefs(member, { automation: false });
  const second = await create(p, { assignee: member._id });
  const date = new Date();
  await snapshot(db, secret, date);
  const archive = await readDaily(db, secret, date.toISOString().slice(0,10));
  const target = db.client.db('devlog_restore_inbox');
  await restore(target, archive, secret);
  const rows = target.collection('notifications');
  const query = { project: new mongoose.Types.ObjectId(p._id) };
  assert.equal(await rows.countDocuments({ ...query, kind: 'invitation', expiresAt: { $gt: new Date() } }), 0);
  const before = await rows.findOne({ ...query, issue: new mongoose.Types.ObjectId(first._id) });
  assert(before.readAt instanceof Date);
  const unseen = await rows.findOne({ ...query, issue: new mongoose.Types.ObjectId(second._id) });
  assert.equal(unseen.readAt, null);
  assert.equal((await target.collection('users').findOne({ _id: unseen.recipient })).inboxPreferences.automation, false);
  assert((await rows.indexes()).some(i => i.key.recipient === 1 && i.key.source === 1 && i.unique));
  await snapshot(target, secret, new Date());
});

test('offline initialization is optional, bounded and repeatable without replaying prior activity', async () => {
  const { initializeInbox } = require('../scripts/initialize-inbox');
  const p = await project();
  await join(p, member);
  await invite(p, outsider).expect(201);
  const card = await create(p, { due: '2099-01-01', assignee: member._id });
  await Notification.deleteMany({ project: p._id });
  const preview = await initializeInbox();
  assert(preview.deadlines > 0 && preview.invitations > 0);
  assert.equal(await Notification.countDocuments({ project: p._id }), 0);
  await initializeInbox(true);
  await initializeInbox(true);
  const saved = await Notification.find({ project: p._id }).sort('kind').lean();
  assert.deepEqual(saved.map(s => s.kind), ['due', 'invitation']);
  assert.equal(String(saved[0].issue), card._id);
  assert.equal(saved[0].at.toISOString(), '2098-12-31T00:00:00.000Z');
  assert.deepEqual(await kinds(member, p), []);
  assert.deepEqual(await kinds(outsider, p), ['invitation']);
});
