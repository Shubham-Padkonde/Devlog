const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const mongoose = require('mongoose');
const request = require('supertest');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Review = require('../models/Review');

test('search, typed filters and private and shared views respect membership and viewer rights', async (t) => {
  const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  let server;
  t.after(async () => {
    await server?.close();
    await mongoose.disconnect();
    await repl.stop();
  });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
    CLIENT_URL: 'http://localhost:5173', MONGO_URI: repl.getUri('discovery'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await require('../services/db').initialize();
  server = await require('../app').createApp({ redisUrl: '' });
  async function register(name) {
    const api = request.agent(server.app).set('X-DevLog', '1');
    const response = await api.post('/api/auth/register')
      .send({ name, email: name + '@example.test', password: randomUUID() }).expect(201);
    return { api, id: response.body.user._id };
  }
  const priya = await register('Priya');
  const alex = await register('Alex');
  const viewer = await register('Kim');
  const outsider = await register('Kai');
  const project = await Project.create({
    name: 'Velvet', createdBy: priya.id, members: [priya.id, alex.id, viewer.id], viewers: [viewer.id],
  });
  const secret = await Project.create({ name: 'Private vault', createdBy: outsider.id, members: [outsider.id] });
  const card = { title: 'फाइल sync', reporter: priya.id, assignee: alex.id, project: project.id };
  const source = await Issue.create({ ...card, issueId: 'DL-091', priority: 'high', due: '2027-01-08' });
  const hidden = await Issue.create({
    title: 'Private vault sync', reporter: outsider.id, project: secret.id, issueId: 'DL-092',
  });
  await Issue.create({ ...card, issueId: 'DL-093', title: 'Normal release', label: 'Docs' });
  await Issue.collection.updateOne({ _id: source._id }, {
    $set: { labels: ['Feature', 'Backend'], originalKey: 'SRC-26', blockedSince: new Date(), type: 'Story' },
  });
  await Review.create({
    project: project.id, issue: source.id, requester: priya.id, reviewer: alex.id, requestedVersion: 0,
  });
  const search = async (q, recent) => (await alex.api.post('/api/search').send({ q, recent }).expect(200)).body;
  for (const q of ['dl-091', 'SRC-26', 'Backend', 'फाइल', 'sync']) {
    const result = await search(q);
    assert.deepEqual(result.issues.map((i) => i._id), [source.id]);
    assert(!JSON.stringify(result).includes('@example.test'));
  }
  assert.equal((await search('Alex')).issues.length, 2);
  assert.deepEqual((await search('Velvet')).projects, [project.id]);
  assert.deepEqual(await search('Private vault'), { issues: [], projects: [] });
  assert.deepEqual((await search('', [hidden.id, source.id])).issues.map((i) => i._id), [source.id]);
  await alex.api.post('/api/search').send({ q: { invalid: true } }).expect(400);
  const query = {
    status: 'backlog', blocked: 'week', assignee: alex.id, reviewer: 'me', label: 'Backend',
    type: 'Story', due: '2027-01-08', priority: 'high', sort: 'priority', q: 'sync',
  };
  const list = '/api/issues';
  const active = { projectId: project.id, ...query };
  for (const [path, params] of [[list, active], [list + '/mine', query]]) {
    const { body } = await alex.api.get(path).query(params).expect(200);
    assert.deepEqual(body.counts, { backlog: 1 });
    assert.equal(body.items[0]._id, source.id);
  }
  await alex.api.get(list).query({ ...active, due: '2027-02-30' }).expect(400);
  const views = '/api/projects/' + project.id + '/views';
  const create = { name: 'Shared sync', shared: true, mode: 'list', query };
  await viewer.api.post(views).send(create).expect(403);
  await outsider.api.get(views).expect(404);
  await alex.api.post(views).send({ ...create, query: { ...query, extra: 'invalid' } }).expect(400);
  const key = randomUUID();
  const save = () => alex.api.post(views).set('Idempotency-Key', key).send(create).expect(201);
  const shared = (await save()).body._id;
  assert.equal((await save()).body._id, shared);
  const personal = (await viewer.api.post(views).send({ ...create, name: 'Private', shared: false })
    .expect(201)).body._id;
  await priya.api.delete(views + '/' + personal).expect(404);
  await priya.api.put(views + '/' + personal + '/pin').send({ pinned: true }).expect(404);
  await viewer.api.put(views + '/' + shared + '/pin').send({ pinned: true }).expect(200);
  const rows = async (user) => (await user.api.get(views).expect(200)).body.views;
  assert.equal((await rows(viewer)).find((v) => v._id === shared).pinned, true);
  const ownerRows = await rows(priya);
  assert.equal(ownerRows.length, 1);
  assert.equal(ownerRows[0].pinned, false);
  assert.deepEqual(ownerRows[0].query, query);
  assert(!('pinnedBy' in ownerRows[0]));
  await viewer.api.delete(views + '/' + shared).expect(403);
  await alex.api.delete(views + '/' + shared).expect(204);
  assert.equal((await rows(viewer)).length, 1);
  await priya.api.delete('/api/projects/' + project.id + '/members/' + viewer.id).expect(200);
  await viewer.api.get(views).expect(404);
  assert.equal(await require('../models/SavedView').countDocuments({ project: project.id }), 0);
});
