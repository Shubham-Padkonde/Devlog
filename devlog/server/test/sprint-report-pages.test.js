const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { initialize } = require('../services/db');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Sprint = require('../models/Sprint');
const Fact = require('../models/SprintFact');

test('deep issue history uses indexed revisions, preserves drilldowns and rechecks access', { timeout: 120000 }, async t => {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  let app;
  t.after(async () => {
    await app?.close();
    await mongoose.disconnect();
    await replica.stop();
  });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
    CLIENT_URL: 'http://localhost:5173', MONGO_URI: replica.getUri('devlog_report_pages'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  app = await require('../app').createApp({ redisUrl: '' });
  async function account(name) {
    const api = request.agent(app.app).set('X-DevLog', '1');
    const { body } = await api.post('/api/auth/register').send({
      name, email: name + '@example.test', password: randomUUID(),
    }).expect(201);
    return { api, id: body.user._id };
  }
  const owner = await account('Priya');
  const viewer = await account('Ike');
  const revision = 50002;
  const project = await Project.create({
    name: 'Catalog', revision, createdBy: owner.id, members: [owner.id, viewer.id], viewers: [viewer.id],
  });
  const issue = await Issue.create({
    title: 'Track delivery [1]', issueId: 'DL-001', project: project._id, reporter: owner.id, status: 'done',
  });
  const at = revision => new Date(Date.UTC(2026, 0, 2, 12, 0, revision));
  const sprint = await Sprint.create({
    project: project._id, state: 'closed', name: 'History', goal: 'Keep the timeline',
    startDate: '2026-01-02', endDate: '2026-01-15', startedAt: at(1), closedAt: at(revision),
  });
  const scoped = { project: project._id, sprint: sprint._id, issue: issue._id };
  const entry = (n, kind, category, points) => ({
    ...scoped, issueId: issue.issueId, actor: project.createdBy, kind, category,
    at: at(n), revision: n, points, blockedMs: 0, unassigned: true,
  });
  await Fact.collection.insertOne(entry(1, 'commit', 'backlog', 0));
  for (let batch = 0; batch < 50; batch++) {
    await Fact.collection.insertMany(Array.from({ length: 1000 }, (_, i) => {
      const n = 1000 * batch + i + 2;
      return entry(n, 'move', n % 2 === 0 ? 'in-progress' : 'done', n % 2 === 0 ? 0.1 : 0.2);
    }));
  }
  await Fact.collection.insertOne(entry(revision, 'finish', 'done', 0.2));

  const path = '/api/projects/' + project.id;
  const url = path + '/sprints/' + sprint.id + '/report';
  const history = { issue: issue.id, revision, after: 49975 };
  const plan = await Fact.collection.find({ ...scoped, revision: { $gt: history.after } })
    .sort({ revision: 1 }).limit(26).explain('executionStats');
  assert(plan.executionStats.totalDocsExamined <= 26);
  assert(plan.executionStats.totalKeysExamined <= 27);
  const first = (await viewer.api.get(url).query(history).expect(200)).body;
  assert.deepEqual(first.history.map(row => row.revision), Array.from({ length: 25 }, (_, i) => 49976 + i));
  assert.equal(first.next, 50000);
  const continuation = { ...history, after: first.next };
  const last = (await viewer.api.get(url).query(continuation).expect(200)).body;
  assert.deepEqual(last.history.map(row => row.revision), [50001,50002]);
  assert.equal(last.next, null);
  assert(!Object.hasOwn(last.history[0], 'actor'));
  const sample = (await viewer.api.get(url).query({ field: 'in-progress', at: 49976, revision, q: '[1]' }).expect(200)).body;
  assert.equal(sample.total, 1);
  assert.equal(sample.totals.completedPoints, 0.2);
  assert.equal(sample.velocity[0].points, 0.2);
  assert.deepEqual(sample.rows[0].original, { points: 0, category: 'backlog' });
  assert.deepEqual(sample.rows[0].sample, { points: 0.1, category: 'in-progress' });
  assert.equal(sample.rows[0].history, undefined);
  await owner.api.get(url).query({ page: 2 }).expect(400);
  await owner.api.get(url).query({ ...history, after: -1 }).expect(400);
  await owner.api.delete(path + '/members/' + viewer.id).send({ expectedRevision: revision }).expect(200);
  await viewer.api.get(url).query(continuation).expect(404);
  await owner.api.get(url).query(continuation).expect(409);
  await owner.api.get(url).query({ ...continuation, revision: revision + 1 }).expect(200);
});
