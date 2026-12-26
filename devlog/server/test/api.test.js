const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const http = require('supertest');
const { io } = require('socket.io-client');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const Issue = require('../models/Issue');
const Project = require('../models/Project');
const { initialize } = require('../services/db');

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.JWT_SECRET = randomUUID();
process.env.METRICS_TOKEN = randomUUID();
const { createApp } = require('../app');
const { circuit } = require('../services/runtime');
let repl, first, second, api, other, owner, member, stranger, p;
const password = 'example test pass';
async function account(name) {
  const r = await api
    .post('/api/auth/register')
    .set('X-DevLog', '1')
    .send({ name, password, email: name + '@devlog.test' })
    .expect(201);
  assert.match(r.headers['set-cookie'][0], /HttpOnly/);
  assert.match(r.headers['set-cookie'][0], /SameSite=Lax/);
  assert(!r.body.token && !r.body.user.password);
  return { ...r.body.user, cookie: r.headers['set-cookie'][0].split(';')[0] };
}
function req(user, method, route, body, client = api) {
  const r = client[method]('/api/' + route)
    .set('Cookie', user.cookie)
    .set('X-DevLog', '1');
  return body ? r.send(body) : r;
}
async function project(owner, name = 'Alpha') {
  return (await req(owner, 'post', 'projects', { name }).expect(201)).body;
}
async function add(p, member) {
  await req(owner, 'post', 'projects/' + p._id + '/members', { userId: member._id }).expect(200);
}
function create(p, title, extra = {}) {
  return req(owner, 'post', 'issues', { title, projectId: p._id, ...extra });
}
function once(socket, event) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(Error('Timed out waiting for ' + event)), 4500);
    socket.once(event, (data) => {
      clearTimeout(t);
      resolve(data);
    });
  });
}
function socket(account) {
  return io('http://127.0.0.1:' + second.server.address().port, {
    transports: ['websocket'],
    reconnection: false,
    extraHeaders: { Cookie: account?.cookie || '', Origin: process.env.CLIENT_URL },
  });
}
before(async () => {
  repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  await mongoose.connect(repl.getUri('devlog_test'));
  await initialize();
  first = await createApp({ redisUrl: process.env.TEST_REDIS_URL || '' });
  second = process.env.TEST_REDIS_URL ? await createApp({ redisUrl: process.env.TEST_REDIS_URL }) : first;
  for (const app of new Set([first, second]))
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  api = http(first.server);
  other = http(second.server);
  owner = await account('Alba');
  member = await account('Mia');
  stranger = await account('Theo');
  p = await project(owner);
  await add(p, member);
}, 90000);
after(async () => {
  if (second !== first) await second?.close();
  await first?.close();
  await mongoose.disconnect();
  await repl?.stop();
});

test('Argon2id, legacy rehash, cookie sessions, CSRF and strict fields', async () => {
  assert.match((await User.findById(owner._id).select('+password')).password, /^\$argon2id/);
  const hash = await bcrypt.hash(password, 4);
  await User.updateOne({ _id: member._id }, { password: hash });
  await api
    .post('/api/auth/login')
    .set('X-DevLog', '1')
    .send({ email: member.email, password })
    .expect(200);
  assert.match((await User.findById(member._id).select('+password')).password, /^\$argon2id/);
  await req(owner, 'get', 'auth/me', null, other).expect(200);
  await api.post('/api/projects').set('Cookie', owner.cookie).send({ name: 'no header' }).expect(403);
  await req(owner, 'post', 'projects', { name: 'bad origin' })
    .set('Origin', 'https://example.test')
    .expect(403);
  await req(owner, 'post', 'auth/register', {
    name: 'Other',
    email: 'other@devlog.test',
    password,
    role: 'admin',
  }).expect(400);
  await req(owner, 'post', 'auth/login', { email: {}, password }).expect(400);
  await req(owner, 'get', 'projects/' + p._id + '/candidates?search=Th')
    .expect(200)
    .expect((r) => assert.equal(r.body.length, 1));
  await req(member, 'get', 'projects/' + p._id + '/candidates?search=Th').expect(403);
});
test('owner and member permissions are enforced for every issue operation', async () => {
  const issue = (await create(p, 'One', { assignee: member._id }).expect(201)).body;
  const url = 'issues/' + issue._id;
  for (const [method, suffix] of [
    ['get', ''],
    ['put', ''],
    ['delete', ''],
    ['post', '/comments'],
    ['post', '/move'],
  ]) {
    await req(stranger, method, url + suffix, {})
      .expect(404)
      .expect((r) => assert(!r.text.includes('One')));
  }
  await req(member, 'delete', url).expect(403);
  await req(member, 'post', 'projects/' + p._id + '/members', { userId: stranger._id }).expect(403);
  await create(p, 'Invalid assignee', { assignee: stranger._id }).expect(400);
  await req(member, 'put', url, { order: 8, expectedVersion: 0 }).expect(400);
  await req(member, 'put', url, { title: 'Two', expectedVersion: 0 }).expect(200);
  await req(member, 'put', url, { title: 'Stale edit', expectedVersion: 0 }).expect(409);
  await req(member, 'post', url + '/comments', { text: 'OK' }).expect(200);
  await req(stranger, 'get', 'dashboard')
    .expect(200)
    .expect((r) => assert.equal(r.body.projects.length, 0));
});
test('concurrent creates and retries allocate distinct durable IDs', async () => {
  const a = await project(owner);
  const ids = await Promise.all(
    ['A', 'B', 'C', 'D'].map(async (title) => (await create(a, title).expect(201)).body)
  );
  assert.equal(new Set(ids.map((i) => i.issueId)).size, 4);
  assert.deepEqual(ids.map((i) => i.order).sort(), [0, 1, 2, 3]);
  await req(owner, 'delete', 'issues/' + ids[1]._id).expect(204);
  const key = randomUUID();
  const saved = (await create(a, 'E').set('Idempotency-Key', key).expect(201)).body;
  const replay = (await create(a, 'E').set('Idempotency-Key', key).expect(201)).body;
  assert.equal(replay._id, saved._id);
  assert(!ids.some((i) => i.issueId === saved.issueId));
  await create(a, 'F').set('Idempotency-Key', key).expect(409);
  assert.equal(await Issue.countDocuments({ project: a._id }), 4);
});
test('transactional same-column and cross-column moves, revision conflicts, paging', async () => {
  const a = await project(owner);
  const items = [];
  for (const title of ['A', 'B', 'C']) items.push((await create(a, title).expect(201)).body);
  const url = 'issues/' + items[0]._id + '/move';
  await req(owner, 'post', url, { status: 'backlog', toIndex: 1, expectedRevision: 3 }).expect(200);
  const ordered = async () =>
    (await Issue.find({ project: a._id, status: 'backlog' }).sort('order')).map((i) => [i.title, i.order]);
  assert.deepEqual(await ordered(), [
    ['B', 0],
    ['A', 1],
    ['C', 2],
  ]);
  await req(owner, 'post', url, { status: 'done', expectedRevision: 3 }).expect(409);
  await req(owner, 'post', url, { status: 'done', expectedRevision: 4 }).expect(200);
  assert.deepEqual(await ordered(), [
    ['B', 0],
    ['C', 1],
  ]);
  const list = 'issues?projectId=' + a._id + '&limit=2';
  const page = (await req(owner, 'get', list).expect(200)).body;
  assert.equal(page.revision, 5);
  const last = (await req(owner, 'get', list + '&cursor=' + page.next).expect(200)).body;
  assert.equal(new Set([...page.items, ...last.items].map((i) => i._id)).size, 3);
  assert.equal(last.next, null);
});
test('dashboard counts respect membership and current status after comments, lists omit private detail', async () => {
  const issue = (
    await create(p, 'Finished', { status: 'done', description: 'long text', assignee: member._id }).expect(
      201
    )
  ).body;
  const counts = async () =>
    (await req(member, 'get', 'dashboard', null, other).expect(200)).body.projects[0].counts;
  assert.equal((await counts()).done, 1);
  await req(owner, 'post', 'issues/' + issue._id + '/comments', { text: 'follow up' }).expect(200);
  assert.deepEqual(await counts(), { done: 1, backlog: 1 });
  await create(p, 'In review', { status: 'review' }).expect(201);
  assert.equal((await counts()).review, 1);
  const mine = (await req(member, 'get', 'issues/mine?status=done').expect(200)).body;
  assert.equal(mine.items.length, 1);
  assert.equal(mine.items[0].commentCount, 1);
  assert(!mine.items[0].comments && !mine.items[0].description);
  await req(owner, 'get', 'issues?projectId=' + p._id)
    .set('Accept-Encoding', 'br')
    .expect('Content-Encoding', 'br');
});
test('authenticated socket fan-out, revocation, unassignment and logout across replicas', async (t) => {
  const m = socket(member),
    s = socket(stranger),
    anonymous = socket(null);
  t.after(() => [m, s, anonymous].forEach((c) => c.disconnect()));
  const seen = [];
  s.on('changed', (v) => seen.push(v));
  await Promise.all([once(m, 'connect'), once(s, 'connect'), once(anonymous, 'connect_error')]);
  const changed = once(m, 'changed');
  await create(p, 'Live').expect(201);
  assert.equal((await changed).project, p._id);
  const revoked = once(m, 'revoked');
  await req(owner, 'delete', 'projects/' + p._id + '/members/' + member._id).expect(200);
  assert.equal(await revoked, p._id);
  assert.equal(await Issue.countDocuments({ project: p._id, assignee: member._id }), 0);
  await req(member, 'get', 'issues?projectId=' + p._id).expect(404);
  await req(owner, 'delete', 'projects/' + p._id + '/members/' + owner._id).expect(409);
  const disconnected = once(m, 'disconnect');
  await req(member, 'post', 'auth/logout').expect(204);
  await disconnected;
  await req(member, 'get', 'auth/me', null, other).expect(401);
  assert.deepEqual(seen, []);
});
test('metrics are protected, cache breaker bypasses a failed dependency', async () => {
  await api.get('/metrics').expect(404);
  await api
    .get('/metrics')
    .set('Authorization', 'Bearer ' + process.env.METRICS_TOKEN)
    .expect(200)
    .expect(/devlog_http_seconds_bucket/);
  let calls = 0;
  const cached = circuit({
    get() {
      calls++;
      throw Error();
    },
  });
  for (let i = 0; i < 5; i++) assert.equal(await cached('k', async () => 4), 4);
  assert.equal(calls, 3);
});
test('auth attempts are throttled', async () => {
  let result;
  for (let i = 0; i < 21; i++) {
    result = await api.post('/api/auth/login').set('X-DevLog', '1').send({});
    if (result.status === 429) break;
  }
  assert.equal(result.status, 429);
});
