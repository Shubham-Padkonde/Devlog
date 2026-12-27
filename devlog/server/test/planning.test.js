const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { initialize } = require('../services/db');
const { columns } = require('../services/workflow');
const { snapshot, open } = require('../services/snapshots');
const { decodeAndCheck } = require('../services/recovery');
const { restore } = require('../restore-snapshot');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Sprint = require('../models/Sprint');
const Fact = require('../models/SprintFact');
const Release = require('../models/Release');
const apps = [];
const login = { email: 'planner@example.test', password: randomUUID() };
const client = i => request.agent(apps[i].app).set('X-DevLog', '1');
let replica, owner, member, second, person, colleague;
async function start(db) {
  process.env.MONGO_URI = replica.getUri(db);
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  const { createApp } = require('../app');
  for (let i = 0; i < 2; i++) apps.push(await createApp({ redisUrl: '', processImports: false }));
  owner = client(0);
  second = client(1);
}
async function stop() {
  while (apps.length) await apps.pop().close();
  await mongoose.disconnect();
}
before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(), CLIENT_URL: 'http://localhost:5173',
  });
  await start('devlog_planning');
  person = (await owner.post('/api/auth/register').send({ name: 'Planner', ...login }).expect(201)).body.user._id;
  await second.post('/api/auth/login').send(login).expect(200);
  member = client(1);
  colleague = (await member.post('/api/auth/register').send({
    name: 'Peer', email: 'peer@example.test', password: randomUUID(),
  }).expect(201)).body.user._id;
}, { timeout: 90000 });
after(async () => { await stop(); await replica?.stop(); });

const details = { name: 'River', goal: 'Finish the index', description: 'Catalog', capacity: 10,
  startDate: '2026-03-07', endDate: '2026-03-20' };
const enable = { action: 'toggle', enabled: true };
const key = card => String(card._id);
async function versions(cards) {
  const rows = await Issue.find({ _id: { $in: cards.map(key) } }).select('__v');
  return cards.map(c => ({ id: key(c), expectedVersion: rows.find(r => r.id === key(c)).__v }));
}
async function fixture(size) {
  const p = await Project.create({ name: 'Library', createdBy: person, members: [person, colleague] });
  const base = '/api/projects/' + p.id;
  const path = base + '/planning';
  const revision = async () => (await Project.findById(p.id)).revision;
  const post = async (data, code = 200, agent = owner) => {
    const reply = await agent.post(path).send({ expectedRevision: await revision(), ...data });
    assert.equal(reply.status, code, JSON.stringify(reply.body));
    return reply.body.id;
  };
  const plan = async (cards, change, ...args) =>
    post({ action: 'plan', items: await versions(cards), change }, ...args);
  const read = async (query = {}) => (await owner.get(path + '/items').query(query).expect(200)).body;
  const report = async sprint => (await owner.get(base + '/sprints/' + sprint + '/report').expect(200)).body;
  const move = async (card, status) => owner.post('/api/issues/' + key(card) + '/move')
    .send({ expectedRevision: await revision(), status }).expect(200);
  const cards = [];
  for (let i=0; i<size; i++) {
    await owner.post('/api/issues').send({ title: 'Index ' + i, projectId: p.id }).expect(201);
    cards.push(await Issue.findOne({ project: p.id, title: 'Index ' + i }));
  }
  return { p, path, base, cards, revision, post, plan, read, report, move };
}

test('Kanban opt-in, atomic bulk estimates, stable priority, epic ancestors and permission loss on replay', async () => {
  const { path, base, cards, post, plan, read, revision } = await fixture(4);
  assert.equal((await owner.get(path).expect(200)).body.enabled, false);
  await post(enable, 403, member);
  await post({ action: 'create', ...details }, 409);
  await post(enable);
  await Issue.updateOne({ _id: cards[2]._id }, { type: 'Epic' });
  await Issue.updateOne({ _id: cards[1]._id }, { parent: cards[2]._id });
  await Issue.updateOne({ _id: cards[0]._id }, { parent: cards[1]._id });
  const grouped = await read({ group: 'epic' });
  assert.equal(grouped.items.filter(c => c.epic?._id === key(cards[2])).length, 3);
  const initial = await read();
  const stale = await versions(cards);
  await plan([cards[3]], { before: key(cards[0]) }, 200, member);
  assert.deepEqual((await read()).items.map(key), [3,0,1,2].map(i => key(cards[i])));
  await owner.get(path + '/items').query({ revision: initial.projectRevision }).expect(409);
  await post({ action: 'plan', items: stale, change: { points: 5 } }, 409);
  assert.equal((await read()).items.filter(c => c.points).length, 0);
  await plan([cards[0]], { points: 0.001 }, 400);
  await plan([cards[0]], { hours: 10001 }, 400);
  await plan(cards, { points: 0, hours: 2.75 }, 200, member);
  const original = await Issue.findById(cards[0]._id);
  assert.equal(original.order, cards[0].order);
  assert.equal(original.contentVersion, cards[0].contentVersion);
  assert.equal(original.hours, 2.75);
  const token = randomUUID();
  const data = { action: 'plan', items: await versions(cards), change: { points: 3.5 }, expectedRevision: await revision() };
  const retry = () => member.post(path).set('Idempotency-Key', token).send(data);
  await retry().expect(200);
  await owner.put(base + '/members/' + colleague).send({ role: 'viewer', expectedRevision: await revision() }).expect(200);
  await retry().expect(403);
  await member.get(path).expect(200);
  await plan(cards, { hours: null }, 403, member);
  await owner.delete(base + '/members/' + colleague).send({ expectedRevision: await revision() }).expect(200);
  await member.get(path).expect(404);
  await retry().expect(404);
});

test('two competing starts serialize, reopen and deletion in scope produce truthful results', async () => {
  const { path, cards, post, plan, revision, report, move, read } = await fixture(4);
  await post(enable);
  await post({ action: 'create', ...details, endDate: '2026-06-29' }, 400);
  const a = await post({ action: 'create', ...details });
  const b = await post({ action: 'create', ...details, name: 'Ridge' });
  await post({ action: 'start', sprint: a }, 409);
  await plan(cards.slice(0,2), { sprint: a });
  await plan(cards.slice(2), { sprint: b });
  await post({ action: 'start', sprint: a }, 403, member);
  const expectedRevision = await revision();
  const starts = await Promise.all([owner,second].map((api,i) => api.post(path)
    .send({ action: 'start', sprint: [a,b][i], expectedRevision })));
  assert.deepEqual(starts.map(r => r.status).sort(), [200,409]);
  const sprint = starts.find(r => r.status === 200).body.id;
  await post({ action: 'start', sprint: sprint === a ? b : a }, 409);
  await post({ ...enable, enabled: false }, 409);
  const [issue, other] = (await read({ sprint })).items;
  await move(issue, 'done');
  assert.equal((await report(sprint)).totals.completed, 1);
  await move(issue, 'review');
  assert.equal((await report(sprint)).totals.completed, 0);
  await plan([issue], { points: 3, hours: 4.5 });
  await owner.delete('/api/issues/' + other._id).send({ expectedVersion: other.__v }).expect(204);
  await post({ action: 'close', sprint }, 400);
  await post({ action: 'close', sprint, destination: null });
  await post({ ...enable, enabled: false });
  const { totals, rows } = await report(sprint);
  assert.equal(totals.removed, 1);
  assert.equal(totals.carryover, 1);
  assert.equal(rows.find(r => r.deleted).removed, 1);
  assert.equal(rows.find(r => r.carryover).points, 3);
  assert.equal(await Fact.countDocuments({ sprint, kind: 'estimate' }), 1);
});

test('a real Jira completion cannot enter a sprint until reopened, rollback preserves planned work', async () => {
  const { send } = require('../scripts/import-fixture');
  const { runBatch } = require('../services/importWorker');
  const file = 'Issue key,Issue id,Summary,Status,Created,Resolved\n' +
    'ABC-1,301,Old work,Done,2020-02-01,2020-02-11\nABC-2,302,Current,In Progress,2020-02-02,';
  const options = { site: 'old.example.test', name: 'Old work' };
  const preview = (await send(owner, 'preview', options, file).expect(200)).body;
  const job = (await send(owner, 'confirm', { ...options, token: preview.token }, file).expect(202)).body;
  await runBatch(job._id);
  await runBatch(job._id);
  const project = await Project.findById(job.project);
  const base = '/api/projects/' + project.id;
  const revision = async () => (await Project.findById(project.id)).revision;
  const post = async (input, status = 200) => (await owner.post(base + '/planning')
    .send({ ...input, expectedRevision: await revision() }).expect(status)).body.id;
  await post(enable);
  const sprint = await post({ action: 'create', ...details });
  const [old, current] = await Issue.find({ project: project.id }).sort('originalKey');
  const add = async (item, status) => post({ action: 'plan', change: { sprint }, items: await versions([item]) }, status);
  await add(old, 409);
  await add(current);
  await post({ action: 'start', sprint });
  const report = async () => (await owner.get(base + '/sprints/' + sprint + '/report').expect(200)).body;
  assert.equal((await report()).totals.completed, 0);
  await add(old, 409);
  const move = async status => owner.post('/api/issues/' + old.id + '/move')
    .send({ status, expectedRevision: await revision() }).expect(200);
  await move(current.status);
  await add(old);
  await move(old.status);
  await owner.post('/api/imports/' + job._id + '/rollback').send({}).expect(200);
  assert.equal(await Issue.countDocuments({ project: project.id, sprint }), 2);
  await post({ action: 'close', sprint, destination: null });
  const t = (await report()).totals;
  assert.deepEqual([t.committed, t.added, t.completed, t.carryover, t.leadCount, t.cycleCount], [1,1,1,1,0,1]);
});

test('a default issue cannot silently become Done on a legacy import', async () => {
  const { p, post, read } = await fixture(0);
  const done = { id: 'done', name: 'Review', category: 'done' };
  await Project.updateOne({ _id: p._id }, { workflow: [done] });
  const create = status => owner.post('/api/issues').send({ projectId: p.id, title: 'New work', status });
  await create().expect(409);
  assert.equal(await Issue.countDocuments({ project: p._id }), 0);
  await create('done').expect(201);
  const lane = { id: 'in-progress', name: 'Started', category: 'in-progress' };
  await Project.updateOne({ _id: p._id }, { workflow: [done, lane] });
  const { body } = await create().expect(201);
  assert.equal(body.status, 'in-progress');
  await post(enable);
  const backlog = await read();
  assert.equal(backlog.total, 1);
  assert.equal(backlog.items[0]._id, body._id);
});

test('planned cancellation is atomic, preserves work and refuses active or historical destinations', async () => {
  const { cards, post, plan, read, path, revision } = await fixture(3);
  await post(enable);
  const create = () => post({ action: 'create', ...details });
  const [first, second, third] = [await create(), await create(), await create()];
  const cancel = sprint => ({ action: 'cancel', sprint });
  await plan(cards.slice(0,2), { sprint: first, points: 0.2, hours: 0 });
  await post(cancel(first), 403, member);
  const stale = await revision();
  await plan([cards[2]], { sprint: second });
  await post({ ...cancel(first), expectedRevision: stale }, 409);
  const token = randomUUID();
  const data = { ...cancel(first), expectedRevision: await revision() };
  const retry = () => owner.post(path).set('Idempotency-Key', token).send(data).expect(200);
  await retry();
  await retry();
  assert.equal(await Sprint.findById(first), null);
  const back = await read();
  assert.deepEqual(back.items.map(key), cards.slice(0,2).map(key));
  assert.equal(back.items[0].points, 0.2);
  assert.equal(back.items[0].hours, 0);
  assert.equal(back.items[0].__v, 2);
  await post({ action: 'start', sprint: second });
  await post(cancel(second), 409);
  await post({ action: 'close', sprint: second, destination: third });
  await post(cancel(second), 409);
  await post(cancel(third), 409);
  assert.equal((await read({ sprint: third })).items[0]._id, key(cards[2]));
});

test('hundredths agree on capacity, completed totals, fractional hours and velocity with zero and missing estimates', async () => {
  const { path, cards, post, plan, report, p } = await fixture(4);
  await post(enable);
  const sprint = await post({ action: 'create', ...details, capacity: 0.3 });
  for (const [i, n] of [0.1, 0.2, 0, null].entries())
    await plan([cards[i]], { sprint, points: n, hours: n });
  const check = async () => {
    const s = (await owner.get(path).expect(200)).body.sprints[0];
    assert.deepEqual([s.points,s.hours,s.unestimated,s.points > s.capacity], [0.3,0.3,1,false]);
  };
  await check();
  await post({ action: 'start', sprint });
  await owner.post('/api/issues/bulk').send({
    projectId: p.id, items: await versions(cards), change: { status: 'done' },
  }).expect(200);
  assert.equal((await report(sprint)).totals.completedPoints, 0.3);
  await post({ action: 'close', sprint, destination: null });
  await check();
  const { totals, velocity } = await report(sprint);
  assert.deepEqual([totals.completedPoints, totals.unestimated, velocity[0].points, velocity[0].unestimated],
    [0.3,1,0.3,1]);
});

test('8 + 1 − 1 = 6 delivered + 2 carried survives workflow changes, deletion, restart, encrypted recovery and replay', async () => {
  // Give the end-to-end rehearsal fresh clients and its own request budget.
  // Keep the production rate limiter active throughout the scenario.
  await stop();
  await start('devlog_planning');
  for (const api of [owner, second]) await api.post('/api/auth/login').send(login).expect(200);
  const peer = client(1);
  const { body } = await peer.post('/api/auth/register').send({
    name: 'Peer', email: 'closeout@example.test', password: randomUUID(),
  }).expect(201);
  member = peer;
  colleague = body.user._id;
  const { path, base, p, cards, revision, post, plan, read, report, move } = await fixture(9);
  await post(enable);
  const sprint = await post({ action: 'create', ...details });
  const next = await post({ action: 'create', ...details, name: 'Next' });
  await post({ action: 'edit', sprint, ...details, capacity: 12 });
  const release = (await owner.post(base + '/releases').send({
    action: 'create', expectedRevision: await revision(), name: 'Catalog', targetDate: '2026-03-24', owner: person,
  }).expect(200)).body.id;
  await owner.post(base + '/releases').send({ action: 'assign', release,
    items: await versions(cards), expectedRevision: await revision() }).expect(200);
  await plan(cards.slice(0,8), { sprint, points: 2, hours: 3.25 });
  await post({ action: 'start', sprint });
  await plan([cards[8]], { sprint }, 200, member);
  await plan([cards[7]], { sprint: null });
  const lanes = columns(p).map(c => ({ ...c }));
  const workflow = async (workflow, mappings = {}) => owner.put(base + '/workflow')
    .send({ workflow, mappings, expectedRevision: await revision() }).expect(200);
  await move(cards[0], 'in-progress');
  lanes[1].name = 'Building';
  await workflow(lanes);
  await owner.post('/api/issues/bulk').send({
    projectId: p.id, items: await versions(cards.slice(0,6)), change: { status: 'done' },
  }).expect(200);
  const summary = (await owner.get(path).expect(200)).body.sprints[0];
  assert.deepEqual([summary.total, summary.done, summary.points, summary.hours, summary.unestimated,
    summary.unassigned, summary.capacity], [8,6,14,22.75,1,8,12]);
  const close = { action: 'close', sprint, destination: next, expectedRevision: await revision() };
  await Promise.all([owner,second].map(api => api.post(path).send(close).expect(200)));
  assert.equal(await revision(), close.expectedRevision + 1);
  assert.equal(await Fact.countDocuments({ sprint, kind: 'finish' }), 8);
  await post({ ...close, destination: null }, 409);
  await post({ action: 'edit', sprint, ...details }, 409);
  const initial = await report(sprint);
  const t = initial.totals;
  assert.deepEqual([t.committed,t.added,t.removed,t.completed,t.carryover], [8,1,1,6,2]);
  assert.deepEqual([t.leadCount,t.cycleCount,t.completedPoints,t.throughput], [6,1,12,6]);
  assert.deepEqual((await read({ sprint: next })).items.map(key), cards.filter((_,i) => i === 6 || i === 8).map(key));
  assert.deepEqual((await read()).items.map(key), [key(cards[7])]);
  const histories = async data => {
    const result = [];
    for (const row of data.rows) {
      assert.equal(row.history, undefined);
      const response = await owner.get(base + '/sprints/' + sprint + '/report')
        .query({ issue: row.issue, revision: data.projectRevision }).expect(200);
      assert.ok(response.body.history.length > 0);
      assert.equal(response.body.next, null);
      result.push(response.body.history);
    }
    return result;
  };
  const originalHistory = await histories(initial);
  const verify = async () => {
    const current = await report(sprint);
    for (const field of ['totals','series','velocity']) assert.deepEqual(current[field], initial[field]);
    assert.deepEqual(await histories(current), originalHistory);
  };
  await move(cards[0], 'backlog');
  await verify();
  lanes[3].name = 'Verified';
  await workflow(lanes);
  await verify();
  await workflow(lanes.slice(0,3), { done: 'review' });
  await verify();
  await owner.delete('/api/issues/' + key(cards[1])).send({
    expectedVersion: (await versions([cards[1]]))[0].expectedVersion,
  }).expect(204);
  await verify();
  assert.equal((await report(sprint)).rows.filter(r => r.deleted && r.completed).length, 1);
  await post({ action: 'start', sprint: next });
  const secret = randomBytes(32).toString('hex');
  const { db, client: mongo } = mongoose.connection;
  const totals = await snapshot(db, secret, new Date());
  const copy = await mongo.db(db.databaseName + '_backups').collection('snapshots').findOne({ _id: 'latest' });
  const target = 'devlog_restore_planning';
  assert.deepEqual(await restore(mongo.db(target), copy.archive, secret), totals);
  const { BSON } = mongoose.mongo;
  const data = BSON.deserialize(await open(copy.archive, secret), { promoteBuffers: true });
  const broken = (name, select, edit) => {
    const original = data.records[name];
    const docs = original.map(bytes => BSON.deserialize(bytes));
    const index = docs.findIndex(select);
    assert.notEqual(index, -1);
    if (edit) edit(docs[index]);
    else docs.splice(index, 1);
    data.records[name] = docs.map(doc => BSON.serialize(doc));
    data.counts[name] = docs.length;
    assert.throws(() => decodeAndCheck(BSON.serialize(data)), /Inconsistent/);
    data.records[name] = original;
    data.counts[name] = original.length;
  };
  broken('sprintfacts', f => f.kind === 'finish');
  broken('sprintfacts', f => f.kind === 'finish', f => { f.points = 0.123; });
  broken('sprints', s => String(s._id) === sprint, s => { s.capacity = '0.1'; });
  broken('sprintfacts', f => f.kind === 'commit', f => { f.category = 'done'; });
  broken('sprintfacts', f => f.kind === 'move', f => { f.blockedMs = -1; });
  broken('issues', i => String(i.sprint) === next, i => { i.sprint = p._id; });
  broken('releases', r => String(r._id) === release, r => { r.owner = p._id; });
  await stop();
  await start(target);
  await owner.post('/api/auth/login').send(login).expect(200);
  await verify();
  await post(close);
  assert.equal((await read({ sprint: next })).total, 2);
  assert.equal(await Issue.countDocuments({ release }), 8);
  await post({ action: 'close', sprint: next, destination: null });
  await verify();
  await owner.delete(base).send({ expectedRevision: await revision() }).expect(204);
  for (const model of [Sprint,Fact,Release]) assert.equal(await model.countDocuments({ project: p.id }), 0);
});

for (const supplied of [false, true]) {
  test('zero carryover closes ' + (supplied ? 'with an irrelevant destination' : 'without a destination') +
    ' and replays after reopening the issue and cancelling another plan', async () => {
    const { cards, post, plan, report, revision, move } = await fixture(1);
    await post(enable);
    const sprint = await post({ action: 'create', ...details });
    const next = await post({ action: 'create', ...details });
    await plan(cards, { sprint });
    await post({ action: 'start', sprint });
    await move(cards[0], 'done');
    const close = { action: 'close', sprint, expectedRevision: await revision() };
    await post(supplied ? { ...close, destination: next } : close);
    assert.equal((await Sprint.findById(sprint)).destination, null);
    await move(cards[0], 'review');
    await post({ action: 'cancel', sprint: next });
    const before = await revision();
    for (const request of [close, { ...close, destination: next }, { ...close, destination: null }])
      assert.equal(await post(request), sprint);
    assert.equal(await revision(), before);
    assert.equal(await Fact.countDocuments({ sprint, kind: 'finish' }), 1);
    const { totals } = await report(sprint);
    assert.deepEqual([totals.completed, totals.carryover], [1, 0]);
  });
}

test('a legacy zero-carryover reference does not protect an unrelated sprint', async () => {
  const { cards, post, plan, move, path } = await fixture(1);
  await post(enable);
  const sprint = await post({ action: 'create', ...details });
  const next = await post({ action: 'create', ...details });
  await plan(cards, { sprint });
  await post({ action: 'start', sprint });
  await move(cards[0], 'done');
  await post({ action: 'close', sprint, destination: null });
  await Sprint.updateOne({ _id: sprint }, { destination: next });
  const summary = (await owner.get(path).expect(200)).body;
  assert.equal(summary.sprints.find(s => s._id === sprint).destination, null);
  await post({ action: 'close', sprint });
  await post({ action: 'cancel', sprint: next });
  assert.equal((await Sprint.findById(sprint)).destination, null);
});
