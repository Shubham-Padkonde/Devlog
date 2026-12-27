const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const mongoose = require('mongoose');
const http = require('supertest');
const { initialize } = require('../services/db');
const Activity = require('../models/Activity');
const Project = require('../models/Project');

let db, app, owner, member, viewer, outsider;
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
    CLIENT_URL: 'http://localhost:5173', MONGO_URI: db.getUri('devlog_bulk'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  app = await require('../app').createApp({ redisUrl: '' });
  owner = await account('Priya');
  member = await account('Alex');
  viewer = await account('Kai');
  outsider = await account('Sara');
}, { timeout: 90000 });
after(async () => {
  await app?.close();
  await mongoose.disconnect();
  await db?.stop();
});

async function fixture() {
  const board = await Project.create({
    name: 'Sprint', createdBy: owner.id, members: [owner.id, member.id, viewer.id], viewers: [viewer.id],
  });
  const cards = [];
  for (const title of ['Design', 'Build', 'Release']) {
    const input = { projectId: board.id, title, label: 'Frontend' };
    cards.push((await owner.api.post('/api/issues').send(input).expect(201)).body);
  }
  return cards;
}
const path = (card) => '/api/issues/' + card._id;
const get = async (card) => (await owner.api.get(path(card)).expect(200)).body;
const bulk = (items, change, actor = member) => actor.api.post('/api/issues/bulk').send({
  projectId: items[0].project, change, items: items.map(({ _id, __v }) => ({ id: _id, expectedVersion: __v })),
});

test('only explicit, unique, editable cards in one project are eligible for bulk updates', async () => {
  const [a, b, c] = await fixture();
  const [other] = await fixture();
  const change = { assignee: member.id };
  await bulk([a], change, outsider).expect(404);
  await bulk([a], change, viewer).expect(403);
  await bulk([a], { assignee: viewer.id }).expect(400);
  await bulk([a], { assignee: outsider.id }).expect(400);
  await bulk([a], { status: 'unknown' }).expect(400);
  await bulk([a], { label: 'unknown' }).expect(400);
  await bulk([a], { ...change, status: 'done' }).expect(400);
  await bulk([a, a], change).expect(400);
  await bulk(Array(51).fill(a), change).expect(400);
  const result = (await bulk([a, b, other], change).expect(200)).body;
  assert.deepEqual(result.updated, [a._id, b._id]);
  assert.deepEqual(result.failed, [{ id: other._id, message: 'Issue unavailable.' }]);
  for (const card of [a, b]) assert.equal((await get(card)).assignee._id, member.id);
  for (const card of [c, other]) assert.equal((await get(card)).assignee, null);
  const assigned = await get(a);
  await bulk([assigned], { assignee: null }, owner).expect(200);
  assert.equal((await get(a)).assignee, null);
});

test('stale items fail individually, existing labels survive, and retries replay the same outcome once', async () => {
  const [a, b, untouched] = await fixture();
  await owner.api.put(path(a)).send({ title: 'Concurrent edit', expectedVersion: a.__v }).expect(200);
  const key = randomUUID();
  const add = () => bulk([a, b], { label: 'Design' }).set('Idempotency-Key', key).expect(200);
  const result = (await add()).body;
  assert.deepEqual(result.updated, [b._id]);
  assert.equal(result.failed[0].id, a._id);
  assert.match(result.failed[0].message, /Issue changed/);
  assert.deepEqual((await add()).body, result);
  await bulk([a, b], { label: 'Docs' }).set('Idempotency-Key', key).expect(409);
  const edited = await get(a);
  assert.equal(edited.title, 'Concurrent edit');
  assert.deepEqual(edited.labels, ['Frontend']);
  assert.deepEqual((await get(untouched)).labels, ['Frontend']);
  const tagged = await get(b);
  assert.deepEqual(tagged.labels, ['Frontend', 'Design']);
  assert.equal(tagged.__v, b.__v + 1);
  await bulk([tagged], { label: 'Design' }).expect(200);
  assert.equal((await get(b)).__v, tagged.__v);
  assert.equal(await Activity.countDocuments({ issue: b._id, kind: 'issue.edited' }), 1);
  await owner.api.delete('/api/projects/' + a.project + '/members/' + member.id).expect(200);
  await bulk([a, b], { label: 'Design' }).set('Idempotency-Key', key).expect(404);
});

test('moving a blocker cannot invalidate a selected dependent in the same bulk operation', async () => {
  const [a, b, c] = await fixture();
  await owner.api.post(path(b) + '/links')
    .send({ kind: 'blockedBy', target: a._id, expectedVersion: b.__v }).expect(200);
  const blocker = await get(a);
  const dependent = await get(b);
  assert.ok(dependent.blockedSince);
  const result = (await bulk([blocker, dependent], { status: 'done' }).expect(200)).body;
  assert.deepEqual(result, { updated: [a._id, b._id], failed: [] });
  assert.equal((await get(a)).status, 'done');
  const resolved = await get(b);
  assert.equal(resolved.status, 'done');
  assert.equal(resolved.blockedSince, null);
  assert.equal((await get(c)).status, 'backlog');
  assert.equal(await Activity.countDocuments({ project: a.project, kind: 'issue.moved' }), 2);
});

test('undo checks the post-write version and rechecks assignment eligibility', async () => {
  const [a,b] = await fixture();
  await bulk([a,b], {label:'Design'}).expect(200);
  const current = await Promise.all([get(a),get(b)]);
  await member.api.post(path(b)+'/comments').send({text:'Fresh notes'}).expect(200);
  const result = (await bulk(current, {removeLabel:'Design'}).expect(200)).body;
  assert.deepEqual(result.updated,[a._id]);
  assert.equal(result.failed[0].id,b._id);
  assert.deepEqual((await get(b)).labels,['Frontend','Design']);
  assert.deepEqual((await get(a)).labels,['Frontend']);
  const assigned = await get(a);
  await bulk([assigned],{assignee:member.id}).expect(200);
  const restore = (previousAssignee) => member.api.post('/api/issues/bulk').send({
    projectId:a.project,change:{restoreAssignees:true},
    items:[{id:a._id,expectedVersion:assigned.__v+1,previousAssignee}],
  });
  assert.equal((await restore(viewer.id).expect(200)).body.failed.length,1);
  assert.deepEqual((await restore(null).expect(200)).body.updated,[a._id]);
  assert.equal((await get(a)).assignee,null);
});
