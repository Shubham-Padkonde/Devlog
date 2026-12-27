const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const mongoose = require('mongoose');
const http = require('supertest');
const { initialize } = require('../services/db');
const Activity = require('../models/Activity');
const Project = require('../models/Project');

let db, app, owner, viewer, outsider;
async function account(name) {
  const api = http.agent(app.app).set('X-DevLog', '1');
  const { body } = await api.post('/api/auth/register')
    .send({ name, email: name + '@example.test', password: randomUUID() }).expect(201);
  return { api, id: body.user._id };
}
before(async () => {
  db = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
    CLIENT_URL: 'http://localhost:5173', MONGO_URI: db.getUri('devlog_relations'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  app = await require('../app').createApp({ redisUrl: '' });
  owner = await account('Priya');
  viewer = await account('Alex');
  outsider = await account('Kai');
}, { timeout: 90000 });
after(async () => {
  await app?.close();
  await mongoose.disconnect();
  await db?.stop();
});

const path = (card) => '/api/issues/' + card._id;
const get = async (card, actor = owner) => (await actor.api.get(path(card)).expect(200)).body;
const link = (card, kind, target, remove = false, actor = owner) =>
  actor.api.post(path(card) + '/links').send({ kind, target: target._id, remove, expectedVersion: card.__v });
async function fixture() {
  const board = await Project.create({
    name: 'Milestone', createdBy: owner.id, members: [owner.id, viewer.id], viewers: [viewer.id],
  });
  const items = [];
  for (const title of ['Checkout', 'Retry', 'Tests', 'Release']) {
    const data = { projectId: board.id, title, assignee: owner.id };
    items.push((await owner.api.post('/api/issues').send(data).expect(201)).body);
  }
  return items;
}

for (const kind of ['parent', 'blockedBy']) {
  test(kind + ' links reject concurrent cycles even when the two writes touch disjoint pairs', async () => {
    const [a, b, c, d] = await fixture();
    await link(a, kind, a).expect(400);
    await link(a, kind, b, false, viewer).expect(403);
    await link(a, kind, b, false, outsider).expect(404);
    const saved = (await link(a, kind, b).expect(200)).body;
    await link(saved, kind, b).expect(409);
    await link(a, kind, b, true).expect(409);
    await link(c, kind, d).expect(200);
    const [one, two] = await Promise.all([get(b), get(d)]);
    const results = await Promise.all([link(one, kind, c), link(two, kind, a)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const count = await Activity.countDocuments({ project: a.project, kind: 'issue.linked' });
    assert.equal(count, 6);
  });
}

test('links show both directions, reject cross-project changes and disappear when the other card is deleted', async () => {
  const [a, b, c] = await fixture();
  const [foreign] = await fixture();
  await link(a, 'child', foreign).expect(404);
  await link(a, 'child', b).expect(200);
  assert.equal((await get(b, viewer)).relations.parent._id, a._id);
  assert.deepEqual((await get(a)).relations.children.map((row) => row._id), [b._id]);
  await link(await get(b), 'parent', c).expect(409);
  await link(await get(a), 'blocks', c).expect(200);
  assert.equal((await get(c)).relations.blockedBy[0].assignee.name, 'Priya');
  await owner.api.delete(path(a)).send({ expectedVersion: (await get(a)).__v }).expect(204);
  assert.equal((await get(b)).relations.parent, null);
  const latest = await get(c);
  assert.deepEqual(latest.relations.blockedBy, []);
  assert.ok(!latest.blockedSince);
});

test('the final blocker stops the clock, reopening restarts it and removal clears the blocked filter', async () => {
  const [task, first, second] = await fixture();
  const move = async (item, status) => owner.api.post(path(item) + '/move')
    .send({ status, expectedRevision: (await get(item)).projectRevision }).expect(200);
  const blocked = async () => (await owner.api.post('/api/issues/query')
    .send({ projectId: task.project, blocked: 'yes' }).expect(200)).body.items.map((item) => item._id);
  const active = (await link(task, 'blockedBy', first).expect(200)).body;
  assert.ok(Number.isFinite(Date.parse(active.blockedSince)));
  await link(active, 'blockedBy', second).expect(200);
  await move(first, 'done');
  assert.equal((await get(task)).blockedSince, active.blockedSince);
  assert.deepEqual(await blocked(), [task._id]);
  await move(second, 'done');
  const cleared = await get(task);
  assert.ok(!cleared.blockedSince && cleared.blockedMs > 0);
  assert.deepEqual(await blocked(), []);
  await move(second, 'backlog');
  const reopened = await get(task);
  assert.ok(Date.parse(reopened.blockedSince) > Date.parse(active.blockedSince));
  assert.equal(reopened.blockedMs, cleared.blockedMs);
  await link(reopened, 'blockedBy', second, true).expect(200);
  assert.deepEqual(await blocked(), []);
  const events = await Activity.find({
    issue: task._id, kind: { $in: ['issue.blocked', 'issue.unblocked'] },
  }).sort('revision sequence');
  assert.deepEqual(events.map((e) => e.kind), ['issue.blocked', 'issue.unblocked', 'issue.blocked', 'issue.unblocked']);
});

test('Today and handoffs use open dependencies and custom reporting categories within the project', async () => {
  const [task, blocker] = await fixture();
  const scope = '/api/projects/' + task.project;
  const draft = async () => (await viewer.api.get(scope + '/handoff').expect(200)).body;
  const waiting = async () => (await owner.api.get('/api/today').expect(200)).body.waiting;
  const active = (await link(task, 'blockedBy', blocker).expect(200)).body;
  const before = await draft();
  assert.deepEqual(before.blockers.map((row) => [row.issue._id, row.blocker._id]), [[task._id, blocker._id]]);
  const card = (await waiting()).find((row) => row.issue._id === task._id);
  assert.equal(card.blockers[0].assignee, owner.id);
  assert.equal(card.blockers[0]._id, blocker._id);
  await outsider.api.get(scope + '/handoff').expect(404);
  const workflow = [
    { id: 'backlog', category: 'backlog', name: 'Ideas' },
    { category: 'done', name: 'Shipped' },
  ];
  const configured = (await owner.api.put(scope + '/workflow')
    .send({ workflow, expectedRevision: active.projectRevision }).expect(200)).body;
  const shipped = configured.workflow.find((lane) => lane.name === 'Shipped');
  const finished = (await owner.api.post(path(blocker) + '/move')
    .send({ status: shipped.id, expectedRevision: configured.revision }).expect(200)).body;
  const cleared = await draft();
  assert.deepEqual(cleared.blockers, []);
  assert.deepEqual(cleared.completed.map((row) => row._id), [blocker._id]);
  const after = await waiting();
  assert.ok(!after.some((row) => row.issue._id === blocker._id));
  const resumed = after.find((row) => row.issue._id === task._id);
  assert.equal(resumed.latest.kind, 'issue.unblocked');
  assert.deepEqual(resumed.blockers, []);
  await owner.api.post(path(blocker) + '/move')
    .send({ status: 'backlog', expectedRevision: finished.projectRevision }).expect(200);
  const reopened = await draft();
  assert.deepEqual(reopened.completed, []);
  assert.deepEqual(reopened.blockers, before.blockers);
});

test('only entering Done counts, including bulk, archival, reopen and pre-upgrade transitions', async () => {
  const [card, second] = await fixture();
  const projectId = card.project;
  const project = '/api/projects/' + projectId;
  const report = async () => (await owner.api.get(project + '/handoff').expect(200)).body.completed.map(i => i._id);
  const move = async (status) => owner.api.post(path(card) + '/move')
    .send({ status, expectedRevision: (await get(card)).projectRevision }).expect(200);
  const workflow = [
    { id: 'backlog', category: 'backlog', name: 'Planned' },
    { id: 'done', category: 'done', name: 'Closed' },
    { category: 'done', name: 'Shipped' },
  ];
  const configure = async (lanes, mappings = {}) => (await owner.api.put(project + '/workflow')
    .send({ workflow: lanes, mappings, expectedRevision: (await get(card)).projectRevision }).expect(200)).body;
  const shipped = (await configure(workflow)).workflow[2].id;
  await move('done');
  assert.deepEqual(await report(), [card._id]);
  const age = () => Activity.updateMany({ project: projectId }, { $set: { at: new Date(0) } });
  await age();
  await move(shipped);
  assert.deepEqual(await report(), []);
  const lastMove = () => Activity.findOne({ issue: card._id, kind: 'issue.moved' }).sort('-revision');
  assert.equal((await lastMove()).previousCategory, 'done');
  // Simulate an older move with only the destination recorded.
  await Activity.updateMany({ project: projectId }, { $unset: { previousCategory: 1 } });
  assert.deepEqual(await report(), []);
  await configure(workflow.slice(0, 2), { [shipped]: 'done' });
  assert.deepEqual(await report(), []);
  const otherDone = (await configure(workflow)).workflow[2].id;
  const bulk = async (cards, status) => {
    const items = await Promise.all(cards.map(async c => ({ id: c._id, expectedVersion: (await get(c)).__v })));
    const { body } = await owner.api.post('/api/issues/bulk').send({ projectId, items, change: { status } }).expect(200);
    assert.equal(body.failed.length, 0);
  };
  await bulk([card, second], otherDone);
  assert.deepEqual(await report(), [second._id]);
  await move('backlog');
  await move(otherDone);
  assert.deepEqual(await report(), [card._id, second._id]);
  await Activity.updateMany({ project: projectId }, { $unset: { previousCategory: 1 } });
  assert.deepEqual(await report(), [card._id, second._id]);
  await move('backlog');
  assert.deepEqual(await report(), [second._id]);
  await move('done');
  await age();
  await move('backlog');
  // Legacy four-column records did not store either category.
  await move('done');
  const last = await lastMove();
  await Activity.updateOne({ _id: last._id }, { $unset: { category: 1, previousCategory: 1 } });
  assert.deepEqual(await report(), [card._id]);
});
