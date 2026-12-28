const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const mongoose = require('mongoose');
const request = require('supertest');
const Issue = require('../models/Issue');
const Project = require('../models/Project');
const Review = require('../models/Review');
const Sprint = require('../models/Sprint');

test('Today filters all authorized work before paging and revalidates recent identities', async t => {
  const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  let server;
  t.after(async () => {
    await server?.close();
    await mongoose.disconnect();
    await repl.stop();
  });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
    CLIENT_URL: 'http://localhost:5173', MONGO_URI: repl.getUri('today_focus'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await require('../services/db').initialize();
  server = await require('../app').createApp({ redisUrl: '' });
  const api = request.agent(server.app).set('X-DevLog', '1');
  const account = await api.post('/api/auth/register').send({
    name: 'Rae', email: 'rae@example.test', password: randomUUID(),
  }).expect(201);
  const viewer = account.body.user._id;
  const owner = new mongoose.Types.ObjectId();
  const project = name => Project.create({ name, createdBy: owner, planning: true, members: [viewer, owner] });
  const first = await project('Index');
  const second = await project('Catalog');
  const date = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const sprint = await Sprint.create({
    project: first._id, name: 'June', goal: 'Polish', state: 'active', startDate: date(-2), endDate: date(10),
  });
  const cards = await Issue.insertMany(Array.from({ length: 31 }, (_, i) => ({
    project: i === 30 ? second._id : first._id, title: 'Task ' + i, issueId: 'DL-' + (101 + i),
    due: i < 23 ? date(-1) : i < 27 ? date([0, 6, 7, 20][i - 23]) : '',
    status: i === 0 ? 'done' : 'backlog', sprint: i === 24 ? sprint._id : null,
    reporter: owner, assignee: i === 26 ? owner : viewer,
  })));
  await Issue.updateOne({ _id: cards[27]._id }, { blockedSince: new Date(), blockedBy: [cards[26]._id] });
  await Review.insertMany([1, 26].map(i => ({
    issue: cards[i]._id, project: first._id, reviewer: viewer, requester: owner, status: 'open', requestedVersion: 0,
  })));
  const read = async (query, code = 200) => (await api.get('/api/today').query(query).expect(code)).body;
  const keys = page => page.waiting.map(item => item.issue._id);
  const all = await read({});
  assert.equal(all.waitingTotal, 30);
  assert.equal(all.waiting.filter(item => item.review).length, 2);
  assert.ok(all.waiting.slice(2).every(item => item.issue.due < date(0)));
  const late = await read({ focus: 'overdue', project: first.id });
  const next = await read({ focus: 'overdue', project: first.id, cursor: late.waitingNext });
  assert.deepEqual([late.waitingTotal, next.waitingTotal, next.waitingNext], [22, 22, null]);
  assert.deepEqual(new Set(keys(late).concat(keys(next))), new Set(cards.slice(1, 23).map(c => c.id)));
  await read({ focus: 'overdue', cursor: late.waitingNext }, 409);
  await read({ focus: 'assigned', project: first.id, cursor: late.waitingNext }, 409);
  const count = async focus => (await read({ focus })).waitingTotal;
  assert.equal(await count('assigned'), 29);
  assert.equal(await count('reviews'), 2);
  assert.equal(await count('attention'), 26);
  assert.deepEqual(keys(await read({ focus: 'upcoming' })), [cards[23].id, cards[24].id]);
  const blocked = await read({ focus: 'blocked' });
  assert.deepEqual(keys(blocked), [cards[27].id]);
  assert.equal(blocked.waiting[0].blockers[0]._id, cards[26].id);
  const active = await read({ focus: 'sprint' });
  assert.deepEqual(keys(active), [cards[24].id]);
  assert.equal(active.waiting[0].issue.activeSprint._id, sprint.id);
  await Sprint.updateOne({ _id: sprint._id }, { state: 'closed', closedAt: new Date() });
  assert.equal(await count('sprint'), 0);
  await read({ recent: 'invalid' }, 400);
  await read({ recent: cards.slice(0, 7).map(c => c.id).join(',') }, 400);
  const recent = [cards[30], cards[2], cards[2], cards[0]].map(c => c.id).join(',');
  const visited = async () => (await read({ recent })).recent.map(i => i._id);
  assert.deepEqual(await visited(), [cards[30].id, cards[2].id, cards[0].id]);
  await Issue.deleteOne({ _id: cards[2]._id });
  await Project.updateOne({ _id: second._id }, { $pull: { members: viewer } });
  assert.deepEqual(await visited(), [cards[0].id]);
  assert.deepEqual(keys(await read({ project: second.id })), []);
  assert.doesNotMatch(JSON.stringify(await read({ recent })), /Task 30/);
});
