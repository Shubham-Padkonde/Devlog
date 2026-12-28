const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const mongoose = require('mongoose');
const request = require('supertest');
const User = require('../models/User');
const Issue = require('../models/Issue');
const Project = require('../models/Project');
const Review = require('../models/Review');

test('scoped pages handle tied ordering, overlapping assignments, open reviews and stale cursors', async (t) => {
  const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  let server;
  t.after(async () => {
    await server?.close();
    await mongoose.disconnect();
    await repl.stop();
  });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
    CLIENT_URL: 'http://localhost:5173', MONGO_URI: repl.getUri('paging'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await require('../services/db').initialize();
  server = await require('../app').createApp({ redisUrl: '' });
  async function member(name) {
    const api = request.agent(server.app).set('X-DevLog', '1');
    const reply = await api.post('/api/auth/register')
      .send({ name, email: name + '@example.test', password: randomUUID() }).expect(201);
    return { api, id: new mongoose.Types.ObjectId(reply.body.user._id) };
  }
  const owner = await member('Priya');
  const alex = await member('Alex');
  const outsider = await member('Other');
  const others = Array.from({ length: 22 }, (_, i) => ({
    _id: new mongoose.Types.ObjectId(), email: 'member' + i + '@example.test', name: 'Member ' + i,
  }));
  await User.collection.insertMany(others);
  const project = await Project.create({
    name: 'Paging', createdBy: owner.id, members: [owner.id, alex.id, ...others.map((u) => u._id)],
  });
  const now = new Date();
  const issues = Array.from({ length: 46 }, (_, i) => ({
    _id: new mongoose.Types.ObjectId(), issueId: 'DL-' + (101 + i), title: 'Task ' + i,
    project: project._id, status: i === 2 || i === 45 ? 'done' : 'backlog',
    assignee: alex.id, reporter: owner.id, updatedAt: now, __v: 0,
  }));
  await Issue.collection.insertMany(issues);
  const requestFor = (issue, reviewer, status = 'open') => ({
    _id: new mongoose.Types.ObjectId(), project: project._id, issue: issue._id,
    requester: owner.id, reviewer, requestedVersion: 0, createdAt: now, updatedAt: now, status,
  });
  const pending = issues.slice(0, 22).map((issue) => requestFor(issue, alex.id));
  const otherOpen = others.map((u) => requestFor(issues[0], u._id));
  const closed = Array.from({ length: 21 }, () => requestFor(issues[0], alex.id, 'cancelled'));
  await Review.collection.insertMany([...pending, ...otherOpen, ...closed]);
  const today = '/api/today';
  const issue = '/api/issues/' + issues[0]._id;
  async function get(path, query) {
    return (await alex.api.get(path).query(query).expect(200)).body;
  }
  const first = await get(today);
  const second = await get(today, { cursor: first.waitingNext });
  const third = await get(today, { cursor: second.waitingNext });
  assert.equal(third.waitingNext, null);
  // Review-only, mixed, and assignment-only pages compute the same exact
  // total, even with an open review on an already completed assignment.
  assert.deepEqual([first, second, third].map((page) => page.waitingTotal), [45, 45, 45]);
  assert.deepEqual([first, second, third].map((page) => page.waiting.length), [20, 20, 5]);
  const waiting = [first, second, third].flatMap((page) => page.waiting);
  assert.deepEqual(waiting.map((row) => row.issue.issueId), issues.slice(0, 45).map((row) => row.issueId));
  assert.equal(waiting.filter((row) => row.review).length, 22);
  assert.equal(waiting[2].assigned, false);

  const detail = await get(issue);
  const page2 = await get(issue, { reviewCursor: detail.reviewNext });
  const page3 = await get(issue, { reviewCursor: page2.reviewNext });
  assert.equal(page3.reviewNext, null);
  assert.equal(detail.openReviewers.length, 23);
  assert.equal(detail.reviewTotal, 44);
  assert.deepEqual([detail, page2, page3].map((page) => page.reviews.length), [20, 20, 4]);
  assert.deepEqual([detail, page2, page3].flatMap((p) => p.reviews.map((r) => r._id)),
    [pending[0], ...otherOpen.reverse(), ...closed.reverse()].map((r) => String(r._id)));
  await alex.api.get(today).query({ cursor: 'malformed' }).expect(400);
  await owner.api.get(today).query({ cursor: first.waitingNext }).expect(409);
  await owner.api.get(issue).query({ reviewCursor: detail.reviewNext }).expect(409);
  await outsider.api.get(issue).query({ reviewCursor: detail.reviewNext }).expect(404);
  await alex.api.get('/api/issues/' + issues[1]._id).query({ reviewCursor: detail.reviewNext }).expect(409);
  await alex.api.post(issue + '/reviews/' + pending[0]._id).send({ action: 'approve', expectedVersion: 0 }).expect(200);
  await alex.api.get(today).query({ cursor: first.waitingNext }).expect(409);
  await alex.api.get(issue).query({ reviewCursor: detail.reviewNext }).expect(409);
  assert.equal((await get(today)).waiting[0].issue.issueId, issues[1].issueId);
});
