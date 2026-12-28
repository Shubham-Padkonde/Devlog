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
  const path = 'projects/' + p._id + '/invitations';
  const invite = (await req(owner, 'post', path, { userId: member._id }).expect(201)).body;
  await req(member, 'post', 'projects/invitations/' + invite._id + '/respond', { action: 'accept' }).expect(200);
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
  process.env.MONGO_URI = repl.getUri('devlog_test');
  await mongoose.connect(process.env.MONGO_URI);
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

test('startup preserves legacy records until version migration is explicitly enabled', async () => {
  const projectId = (await Project.collection.insertOne({ name: 'Legacy' })).insertedId;
  const issueId = (await Issue.collection.insertOne({ issueId: 'LEGACY', project: projectId })).insertedId;
  try {
    await assert.rejects(initialize(), { code: 'LEGACY_VERSIONS' });
    assert.equal((await Project.collection.findOne({ _id: projectId })).revision, undefined);
    assert.equal((await Issue.collection.findOne({ _id: issueId })).__v, undefined);
    await initialize({ allowBackfill: true });
    assert.equal((await Project.collection.findOne({ _id: projectId })).revision, 0);
    assert.equal((await Issue.collection.findOne({ _id: issueId })).__v, 0);
    await initialize();
  } finally {
    await Issue.deleteOne({ _id: issueId });
    await Project.deleteOne({ _id: projectId });
  }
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
  const lookup = 'projects/' + p._id + '/candidates';
  await req(owner, 'post', lookup, { email: 'Th' }).expect(400);
  const result = (await req(owner, 'post', lookup, { email: stranger.email.toUpperCase() }).expect(200))
    .body;
  assert.equal(result.length, 1);
  assert.deepEqual(Object.keys(result[0]).sort(), ['_id', 'avatar', 'name']);
  await req(member, 'post', lookup, { email: stranger.email }).expect(403);
  await req(stranger, 'post', lookup, { email: member.email }).expect(404);
  assert(!JSON.stringify((await req(member, 'get', 'dashboard')).body).includes(owner.email));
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
  await req(member, 'put', url, { status: 'done', expectedVersion: 0 }).expect(400);
  assert.equal((await Issue.findById(issue._id)).status, 'backlog');
  await req(member, 'put', url, { title: 'Two', expectedVersion: 0 }).expect(200);
  await req(member, 'put', url, { title: 'Stale edit', expectedVersion: 0 }).expect(409);
  await req(member, 'post', url + '/comments', { text: 'OK' }).expect(200);
  await req(stranger, 'get', 'dashboard')
    .expect(200)
    .expect((r) => assert.equal(r.body.projects.length, 0));
});
test('only the creator can delete a project and its issues after confirming the current revision', async () => {
  const target = await project(owner, 'Delete me');
  const kept = await project(member, 'Keep me');
  await add(target, member);
  const path = 'projects/' + target._id;
  const issue = (await create(target, 'With discussion').expect(201)).body;
  const current = async () => (await req(owner, 'get', path).expect(200)).body.revision;
  const original = { expectedRevision: await current() };
  await api
    .delete('/api/' + path)
    .set('X-DevLog', '1')
    .send(original)
    .expect(401);
  await req(member, 'delete', path, original).expect(403);
  await req(member, 'delete', path, { ...original, createdBy: member._id }).expect(403);
  await req(stranger, 'delete', path, original).expect(404);
  await req(owner, 'delete', path, {}).expect(400);
  await req(member, 'post', 'issues/' + issue._id + '/comments', { text: 'A change' }).expect(200);
  await req(owner, 'delete', path, original).expect(409);
  assert.equal((await Issue.findById(issue._id)).comments.length, 1);
  await create(target, 'Another issue').expect(201);
  const latest = { expectedRevision: await current() };
  const key = randomUUID();
  for (let attempt = 0; attempt < 2; attempt++)
    await req(owner, 'delete', path, latest).set('Idempotency-Key', key).expect(204);
  assert.equal(await Issue.countDocuments({ project: target._id }), 0);
  await req(owner, 'get', path).expect(404);
  await req(member, 'get', 'issues/' + issue._id).expect(404);
  await req(member, 'get', 'projects/' + kept._id).expect(200);
  await req(member, 'delete', 'projects/' + kept._id, { expectedRevision: kept.revision }).expect(204);
});
test('concurrent creates and retries allocate distinct durable IDs', async () => {
  const a = await project(owner);
  const ids = await Promise.all(
    ['A', 'B', 'C', 'D'].map(async (title) => (await create(a, title).expect(201)).body)
  );
  assert.equal(new Set(ids.map((i) => i.issueId)).size, 4);
  assert.deepEqual(ids.map((i) => i.order).sort(), [0, 1, 2, 3]);
  await req(owner, 'delete', 'issues/' + ids[1]._id, { expectedVersion: ids[1].__v }).expect(204);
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
    ['B', 1],
    ['A', 1.5],
    ['C', 2],
  ]);
  await req(owner, 'post', url, { status: 'done', expectedRevision: 3 }).expect(409);
  await req(owner, 'post', url, { status: 'done', expectedRevision: 4 }).expect(200);
  assert.deepEqual(await ordered(), [
    ['B', 1],
    ['C', 2],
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

test('stale project patches and stale deletion confirmations cannot overwrite newer changes', async () => {
  const a = await project(owner);
  const path = 'projects/' + a._id;
  await req(owner, 'put', path, { expectedRevision: 0, name: 'Updated' }).expect(200);
  await req(owner, 'put', path, { expectedRevision: 0, description: 'Stale' }).expect(409);
  await req(owner, 'put', path, { expectedRevision: 1, description: 'Reviewed' })
    .expect(200)
    .expect((r) => assert.equal(r.body.name, 'Updated'));
  const issue = (await create(a, 'Keep')).body;
  const url = 'issues/' + issue._id;
  await req(owner, 'delete', url).expect(400);
  const edited = (
    await req(owner, 'put', url, { title: 'Updated', expectedVersion: issue.__v }).expect(200)
  ).body;
  await req(owner, 'delete', url, { expectedVersion: issue.__v }).expect(409);
  assert.equal((await req(owner, 'get', url)).body.title, 'Updated');
  const key = randomUUID();
  for (let i = 0; i < 2; i++)
    await req(owner, 'delete', url, { expectedVersion: edited.__v })
      .set('Idempotency-Key', key)
      .expect(204);
  await req(owner, 'get', url).expect(404);
});

test('simultaneous retries create one issue and return one ID', async () => {
  const a = await project(owner);
  const key = randomUUID();
  const responses = await Promise.all(
    Array.from({ length: 4 }, () => create(a, 'Once').set('Idempotency-Key', key).expect(201))
  );
  assert.equal(new Set(responses.map((r) => r.body._id)).size, 1);
  assert.equal(await Issue.countDocuments({ project: a._id }), 1);
});

test('65 issues sort globally, count every column, use deterministic ties and reject changed pages', async () => {
  const a = await project(owner);
  const rows = await Issue.insertMany(
    Array.from({ length: 65 }, (_, i) => ({
      title: 'Ordered ' + i,
      issueId: 'TEST-' + i,
      project: a._id,
      reporter: owner._id,
      assignee: owner._id,
      order: i === 1 ? 0 : i + 1,
      priority: i === 0 ? 'critical' : 'low',
      status: i === 64 ? 'done' : 'backlog',
      due: i === 2 ? '2025-01-01' : '',
      createdAt: new Date(1700000000000 + i * 1000),
    }))
  );
  const base = 'issues?projectId=' + a._id;
  let next;
  for (const [sort, first] of Object.entries({ manual: 1, priority: 0, due: 2, new: 64 })) {
    const route = base + '&sort=' + sort;
    const page = (await req(owner, 'get', route).expect(200)).body;
    assert.equal(page.items.length, 60);
    assert.equal(page.items[0]._id, rows[first].id);
    assert.deepEqual(page.counts, { backlog: 64, done: 1 });
    next = page.next;
    const end = (await req(owner, 'get', route + '&cursor=' + next).expect(200)).body;
    assert.equal(end.next, null);
    const all = [...page.items, ...end.items].map((i) => i._id);
    assert.equal(all.length, 65);
    assert.deepEqual(new Set(all), new Set(rows.map((i) => i.id)));
    assert.deepEqual((await req(owner, 'get', route + '&cursor=' + next)).body.items, end.items);
  }
  await req(owner, 'get', base + '&cursor=bad').expect(400);
  await req(owner, 'get', base + '&sort=due&cursor=' + next).expect(409);
  await create(a, 'Changed').expect(201);
  await req(owner, 'get', base + '&sort=new&cursor=' + next).expect(409);
});

test(
  'Redis readiness fails for each connection and fan-out recovers after reconnect',
  {
    skip: !process.env.TEST_REDIS_URL?.startsWith('redis://'),
    timeout: 45000,
  },
  async (t) => {
    const net = require('node:net');
    const { once: listen } = require('node:events');
    const upstream = new URL(process.env.TEST_REDIS_URL);
    const port = Number(upstream.port || 6379);
    const connections = new Set();
    let blocked = false;
    // Disconnect only this replica's clients. Never stop or reconfigure the shared test Redis.
    const proxy = net.createServer((socket) => {
      if (blocked) return socket.destroy();
      const redis = net.connect(port, upstream.hostname);
      connections.add(socket);
      socket.on('error', () => socket.destroy());
      redis.on('error', () => redis.destroy());
      socket.on('close', () => {
        connections.delete(socket);
        redis.destroy();
      });
      redis.on('close', () => socket.destroy());
      socket.pipe(redis).pipe(socket);
    });
    proxy.listen(0, '127.0.0.1');
    await listen(proxy, 'listening');
    let replica, client;
    t.after(async () => {
      client?.disconnect();
      await replica?.close();
      for (const connection of connections) connection.destroy();
      proxy.close();
    });
    const address = new URL(upstream);
    address.hostname = '127.0.0.1';
    address.port = String(proxy.address().port);
    replica = await createApp({ redisUrl: address.href });
    replica.server.listen(0, '127.0.0.1');
    await listen(replica.server, 'listening');
    const target = http(replica.server);
    client = io('http://127.0.0.1:' + replica.server.address().port, {
      transports: ['websocket'],
      extraHeaders: { Cookie: owner.cookie, Origin: process.env.CLIENT_URL },
    });
    await once(client, 'connect');
    await target.get('/api/health').expect(200);
    assert.equal(connections.size, 3);
    for (const connection of [...connections]) {
      blocked = true;
      const degraded = once(client, 'degraded');
      connection.destroy();
      await degraded;
      await target.get('/api/health').expect(503);
      const restored = once(client, 'resync');
      blocked = false;
      await restored;
      await target.get('/api/health').expect(200);
    }
    const inbound = once(client, 'changed');
    const created = await project(owner, 'Recovery');
    assert.equal((await inbound).project, created._id);
    const outbound = socket(owner);
    t.after(() => outbound.disconnect());
    await once(outbound, 'connect');
    const seen = once(outbound, 'changed');
    await req(owner, 'post', 'issues', { projectId: created._id, title: 'Recovered' }, target).expect(201);
    assert.equal((await seen).project, created._id);
  }
);

// Exercise the real HTTP handlers against the disposable replica set. Wall-clock
// measurements include session checks, MongoDB work, response transfer and JSON parsing.
test('large issue pages preserve privacy, filter totals and stable boundaries', { timeout: 90000 }, async (t) => {
  const board = await project(owner, 'Lighthouse instrument panel');
  const states = ['backlog', 'in-progress', 'review', 'done'];
  const fixture = await Issue.insertMany(
    Array.from({ length: 1024 }, (_, i) => ({
      project: board._id,
      reporter: owner._id,
      assignee: owner._id,
      issueId: 'FIXTURE-' + i,
      title: (i % 8 === 0 ? 'Beacon' : 'Compass') + ' calibration ' + i,
      status: states[i % 4],
      order: Math.floor(i / 4),
      description: 'Private calibration notes',
      comments: [{ user: owner._id, text: 'Private test comment' }],
      createdAt: new Date(1700000000000 + i * 1000),
    }))
  );
  const path = 'issues?projectId=' + board._id + '&limit=60';
  const first = (await req(owner, 'get', path).expect(200)).body;
  assert.deepEqual(first.counts, Object.fromEntries(states.map((state) => [state, 256])));
  assert.ok(first.next);
  await req(stranger, 'get', path + '&cursor=' + first.next).expect(404);
  await req(owner, 'get', path + '&q=Beacon&cursor=' + first.next).expect(409);
  const next = (await req(owner, 'get', path + '&cursor=' + first.next).expect(200)).body;
  const twoPages = [...first.items, ...next.items];
  assert.deepEqual(twoPages.map((row) => row._id), Array.from({ length: 120 }, (_, i) => fixture[i * 4].id));
  for (const item of twoPages) {
    assert.equal(item.commentCount, 1);
    assert.equal(item.assignee._id, owner._id);
    assert(!('comments' in item || 'description' in item || 'email' in item.assignee));
  }
  const filtered = path + '&q=beacon&sort=new';
  const match = (await req(owner, 'get', filtered).expect(200)).body;
  assert.deepEqual(match.counts, { backlog: 128 });
  assert.deepEqual(match.items.map((row) => row._id), Array.from({ length: 60 }, (_, i) => fixture[1016 - i * 8].id));
  for (const [label, route, expected] of [['manual', path, first], ['search-newest', filtered, match]]) {
    const times = [];
    for (let i = 0; i < 30; i++) {
      const start = performance.now();
      const page = (await req(owner, 'get', route).expect(200)).body;
      times.push(performance.now() - start);
      assert.deepEqual(page, expected);
    }
    times.sort((a, b) => a - b);
    const pct = (p) => times[Math.ceil(p * times.length) - 1].toFixed(1);
    t.diagnostic('Issue list ' + label + ', 1024 issues, 30 serial requests, p50 ' +
      pct(0.5) + ' ms, p95 ' + pct(0.95) + ' ms');
  }
});
