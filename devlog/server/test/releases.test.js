const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const mongoose = require('mongoose');
const request = require('supertest');
const { initialize } = require('../services/db');
const Project = require('../models/Project');
const Release = require('../models/Release');
const Issue = require('../models/Issue');
const ImportRow = require('../models/ImportRow');

let replica, app, owner, member, viewer, guest;
async function register(name) {
  const api = request.agent(app.app).set('X-DevLog', '1');
  const { body } = await api.post('/api/auth/register')
    .send({ name, email: name + '@example.test', password: randomUUID() }).expect(201);
  return { api, id: body.user._id };
}

before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
    CLIENT_URL: 'http://localhost:5173', MONGO_URI: replica.getUri('devlog_releases'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  app = await require('../app').createApp({ redisUrl: '', processImports: false });
  owner = await register('Owner');
  member = await register('Member');
  viewer = await register('Viewer');
  guest = await register('Guest');
}, { timeout: 90000 });
after(async () => {
  await app?.close();
  await mongoose.disconnect();
  await replica?.stop();
});

async function setup() {
  const project = await Project.create({
    name: 'Kanban', createdBy: owner.id, members: [owner.id, member.id, viewer.id], viewers: [viewer.id],
  });
  const base = '/api/projects/' + project.id;
  const create = {
    action: 'create', name: 'Spring', description: 'Release notes', owner: member.id, targetDate: '2024-02-29',
    expectedRevision: 0,
  };
  return { project, base, url: base + '/releases', create };
}

test('owner manages milestones, write access controls ownership and role changes transfer responsibility', async () => {
  const { base, url, create } = await setup();
  await member.api.post(url).send(create).expect(403);
  await viewer.api.post(url).send(create).expect(403);
  await guest.api.post(url).send(create).expect(404);
  await guest.api.get(url).expect(404);
  await owner.api.post(url).send({ ...create, owner: guest.id }).expect(400);
  await owner.api.post(url).send({ ...create, owner: viewer.id }).expect(400);
  await owner.api.post(url).send({ ...create, targetDate: '2025-02-29' }).expect(400);
  const key = randomUUID();
  const run = () => owner.api.post(url).set('Idempotency-Key', key).send(create).expect(200);
  const { body: { id } } = await run();
  assert.equal((await run()).body.id, id);
  const snapshot = async () => (await viewer.api.get(url).expect(200)).body;
  const { releases } = await snapshot();
  assert.equal(releases.length, 1);
  assert.deepEqual([releases[0].owner, releases[0].overdue, releases[0].total], [member.id, true, 0]);
  const edit = {
    ...create, action: 'edit', release: id, name: 'Launch', expectedRevision: 1,
    targetDate: new Date().toISOString().slice(0, 10),
  };
  await member.api.post(url).send(edit).expect(403);
  await owner.api.post(url).send(edit).expect(200);
  const updated = (await snapshot()).releases[0];
  assert.deepEqual([updated.name, updated.overdue], ['Launch', false]);
  const path = base + '/members/' + member.id;
  await owner.api.put(path).send({ role: 'viewer', expectedRevision: 2 }).expect(200);
  assert.equal((await snapshot()).releases[0].owner, owner.id);
  await owner.api.put(path).send({ role: 'member', expectedRevision: 3 }).expect(200);
  await owner.api.post(url).send({ ...edit, expectedRevision: 4 }).expect(200);
  await owner.api.delete(path).send({ expectedRevision: 5 }).expect(200);
  assert.equal((await snapshot()).releases[0].owner, owner.id);
  await member.api.get(url + '/' + id + '/notes').expect(404);
  await owner.api.delete(base).send({ expectedRevision: 6 }).expect(204);
  assert.equal(await Release.findById(id), null);
  await owner.api.post(url).set('Idempotency-Key', key).send(create).expect(404);
});

test('bulk changes are atomic and project scoped, guard review versions and recheck receipt permissions', async () => {
  const { project, base, url, create } = await setup();
  const other = await setup();
  const { body: { id } } = await owner.api.post(url).send(create).expect(200);
  const alias = (await owner.api.post(other.url).send(create).expect(200)).body.id;
  const card = (name, projectId) => Issue.create({
    title: 'Release gate', type: 'Epic', issueId: name, project: projectId, reporter: owner.id,
  });
  const epic = await card('DL-101', project.id);
  const task = await card('DL-102', project.id);
  const foreign = await card('DL-103', other.project.id);
  await Issue.updateMany({ project: project.id }, { $set: { __v: 7 } });
  const target = item => ({ id: item.id, expectedVersion: 7 });
  const change = { action: 'assign', release: id, expectedRevision: 1, items: [target(epic)] };
  const post = override => member.api.post(url).send({ ...change, ...override });
  await guest.api.get(url + '/' + id + '/items').expect(404);
  await viewer.api.post(url).send(change).expect(403);
  await post({ release: alias }).expect(404);
  await post({ items: [target(epic), target(foreign)] }).expect(404);
  await post({ items: [target(epic), target(epic)] }).expect(400);
  await post({ items: [target(epic), { ...target(task), expectedVersion: 0 }] }).expect(409);
  assert.equal((await Issue.findById(epic.id)).release, undefined);
  const key = randomUUID();
  const assign = () => member.api.post(url).set('Idempotency-Key', key)
    .send({ ...change, items: [target(epic), target(task)] });
  await assign().expect(200);
  const saved = await Issue.findById(epic.id);
  assert.deepEqual([String(saved.release), saved.__v, saved.contentVersion], [id, 8, 7]);
  await owner.api.put(base + '/members/' + member.id).send({ role: 'viewer', expectedRevision: 2 }).expect(200);
  await assign().expect(403);
  const unlink = { ...change, release: null, expectedRevision: 3, items: [{ id: task.id, expectedVersion: 8 }] };
  await owner.api.post(url).send(unlink).expect(200);
  assert.equal((await Issue.findById(task.id)).release, null);
  assert.equal((await member.api.get(url)).body.releases[0].total, 1);
});

test('competing milestone edits have one winner, reject stale pages and allow a fresh retry', async () => {
  const { url, create } = await setup();
  const { body: { id } } = await owner.api.post(url).send(create).expect(200);
  const edit = (name, expectedRevision = 1) => owner.api.post(url).send({
    ...create, name, action: 'edit', release: id, expectedRevision,
  });
  const replies = await Promise.all([edit('Alpha'), edit('Bravo'), edit('Charlie')]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409, 409]);
  await owner.api.get(url + '/' + id + '/items?revision=1').expect(409);
  await edit('Reviewed', 2).expect(200);
  assert.equal((await Release.findById(id)).name, 'Reviewed');
});

test('progress counts explicit epics, unresolved blockers outside scope and genuine re-completion only in notes', async () => {
  const { project, url, create } = await setup();
  const { body: { id } } = await owner.api.post(url).send(create).expect(200);
  const path = url + '/' + id;
  const common = { project: project.id, reporter: owner.id };
  const dependency = await Issue.create({ ...common, issueId: 'DL-201', title: 'Service' });
  const epic = await Issue.create({ ...common, issueId: 'DL-202', type: 'Epic', title: 'Planner',
    release: id, blockedBy: [dependency.id], blockedSince: new Date() });
  await Issue.create({ ...common, issueId: 'DL-203', parent: epic.id, title: 'Child' });
  const imported = await Issue.create({ ...common, issueId: 'DL-204', title: 'Earlier launch', release: id,
    originalKey: 'OLD-123', status: 'done', category: 'done' });
  await ImportRow.create({ project: project.id, issue: imported.id, job: new mongoose.Types.ObjectId(),
    number: 1, sourceId: 'OLD-123', outcome: 'imported' });
  const legacy = await Issue.create({ ...common, issueId: 'DL-205', title: 'Native', status: 'done', release: id });
  const get = async suffix => (await viewer.api.get(path + suffix).expect(200)).body;
  const check = async (done, blocked, overdue) => {
    const r = (await viewer.api.get(url).expect(200)).body.releases[0];
    assert.deepEqual([r.total, r.done, r.blocked, r.overdue], [3, done, blocked, overdue]);
  };
  await check(2, 1, true);
  const blocked = await get('/items?mode=blocked');
  assert.equal(blocked.items[0].type, 'Epic');
  assert.deepEqual(blocked.items[0].blockers.map(i => i._id), [dependency.id]);
  assert.equal((await get('/items?mode=available')).total, 2);
  assert.equal((await get('/items?q=old-123')).items[0]._id, imported.id);
  const notes = async () => (await get('/notes')).items.map(i => i._id);
  assert.deepEqual(await notes(), [legacy.id]);
  const move = (item, status, expectedRevision) => member.api.post('/api/issues/' + item.id + '/move')
    .send({ status, toIndex: 0, expectedRevision }).expect(200);
  await move(dependency, 'done', 1);
  await check(2, 0, true);
  await move(epic, 'done', 2);
  await check(3, 0, false);
  await move(imported, 'in-progress', 3);
  await check(2, 0, true);
  await move(imported, 'done', 4);
  assert.deepEqual(await notes(), [epic.id, imported.id, legacy.id]);
  await move(epic, 'review', 5);
  assert.deepEqual(await notes(), [imported.id, legacy.id]);
});

test('bounded release pages on 10,000 issues retain accurate progress, notes and literal search', async t => {
  const { project, url, create } = await setup();
  const { body: { id } } = await owner.api.post(url).send(create).expect(200);
  const release = new mongoose.Types.ObjectId(id);
  const scope = url + '/' + id;
  const docs = Array.from({ length: 10000 }, (_, i) => ({
    title: 'Item [' + i + ']', issueId: 'DL-' + (i + 10000), release,
    project: project._id, reporter: project.createdBy, status: i % 2 ? 'done' : 'backlog', __v: 0,
  }));
  await Issue.collection.insertMany(docs);
  const get = async suffix => {
    const start = performance.now();
    const { body } = await owner.api.get(url + suffix).expect(200);
    t.diagnostic('10,000 cards ' + (suffix.split(id).at(-1) || 'summary') + ' ' +
      Math.round(performance.now() - start) + ' ms (one local HTTP request)');
    return body;
  };
  const info = (await get('')).releases[0];
  assert.deepEqual([info.total, info.done], [10000, 5000]);
  const last = await get('/' + id + '/items?page=200');
  assert.deepEqual([last.items.length, last.items.at(-1).issueId], [50, 'DL-19999']);
  assert.equal((await get('/' + id + '/items?q=%5B99%5D')).total, 1);
  const notes = await get('/' + id + '/notes?page=100');
  assert.deepEqual([notes.total, notes.items.length, notes.items.at(-1).issueId], [5000, 50, 'DL-19999']);
  await owner.api.get(scope + '/items?page=0').expect(400);

  // Leave the last card native. Hiding historical completions after paginating
  // would return an empty first page and misreport the number of release notes.
  const job = new mongoose.Types.ObjectId();
  await ImportRow.collection.insertMany(docs.slice(0, -1).map((doc, i) => ({
    project: project._id, job, number: i + 1, key: 'OLD-' + (i + 1), sourceId: String(i + 1),
    site: 'example.test', projectKey: 'OLD', issue: doc._id, issueId: doc.issueId, outcome: 'imported',
  })));
  const mixed = await get('/' + id + '/notes?page=1');
  assert.deepEqual([mixed.total, mixed.items[0].issueId], [1, 'DL-19999']);
});
