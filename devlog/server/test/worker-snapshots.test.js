const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { initialize, models, nextNumber } = require('../services/db');
const { schedule, open } = require('../services/snapshots');
const { decodeAndCheck } = require('../services/recovery');
const { restore } = require('../restore-snapshot');
const { fakeGithub, pull } = require('./fixtures/github');
const { Delivery } = require('../models/Engineering');
const Project = require('../models/Project');
const Issue = require('../models/Issue');

let replica;
const secret = randomBytes(32).toString('hex');
before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(), CLIENT_URL: 'http://localhost:5173',
    MONGO_URI: replica.getUri('devlog_worker_test'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
}, { timeout: 90000 });
after(async () => { await mongoose.disconnect(); await replica?.stop(); });

// Listen on the application's real HTTP server. A supertest wrapper around
// Express alone would bypass the scheduler's request and response listeners.
async function workspace(t, { automatic = false, interval = 50 } = {}) {
  const db = mongoose.connection.db;
  const store = db.client.db(db.databaseName + '_backups').collection('snapshots');
  await Promise.all([...models.map(model => model.deleteMany({})), store.deleteMany({})]);
  await initialize();
  const fake = await fakeGithub();
  const app = await require('../app').createApp({
    github: fake.github, redisUrl: '', processImports: false, processEngineering: automatic,
  });
  const { server } = app;
  let stop, stopping;
  const shutdown = () => stopping ??= app.close().then(() => stop?.());
  t.after(async () => { await shutdown(); await fake.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = () => request.agent(server).set('X-DevLog', '1');
  const owner = client();
  async function register(client, name) {
    return (await client.post('/api/auth/register').send({
      name, email: name + '@example.test', password: randomUUID(),
    }).expect(201)).body.user._id;
  }
  const reporter = await register(owner, 'Ravi');
  const assignee = await register(client(), 'Ana');
  const project = await Project.create({ name: 'Archive', createdBy: reporter, members: [reporter, assignee] });
  const issue = await Issue.create({ project: project._id, reporter, title: 'Ship', issueId: await nextNumber() });
  const dependent = await Issue.create({
    project: project._id, reporter, assignee, title: 'Publish', issueId: await nextNumber(),
    blockedBy: [issue._id], blockedSince: new Date(),
  });
  const { installationId, repoId } = fake.repo;
  const path = '/api/projects/' + project.id + '/engineering';
  const auth = await owner.post(path + '/authorize').send({}).expect(200);
  await owner.get(await fake.callback(auth.body.url)).expect(302);
  await owner.post(path + '/connect').send({ installationId, repoId }).expect(200);
  const rule = { trigger: 'opened', target: 'done' };
  const { body: { preview } } = await owner.post(path + '/preview').send(rule).expect(200);
  await owner.post(path + '/rules').send({ ...rule, preview, enabled: true }).expect(200);
  const pr = pull(18, { title: issue.issueId });
  async function send(action = 'opened', value = pr) {
    const raw = JSON.stringify({
      action, pull_request: value, repository: { id: repoId }, installation: { id: installationId },
    });
    await request(server).post('/api/github/webhook').set('Content-Type', 'application/json')
      .set('X-GitHub-Event', 'pull_request').set('X-GitHub-Delivery', randomUUID())
      .set('X-Hub-Signature-256', fake.sign(raw)).send(raw).expect(202);
  }

  const saved = [], errors = [];
  const log = { info: entry => saved.push(entry), error: entry => errors.push(entry) };
  const latest = () => store.findOne({ _id: 'latest' });
  async function checkpoint(verify) {
    let archive, records;
    await t.waitFor(async () => {
      assert.deepEqual(errors, []);
      const row = await latest();
      assert(row, 'no scheduled checkpoint');
      if (row.archive !== archive) {
        records = decodeAndCheck(await open(row.archive, secret)).records;
        archive = row.archive;
      }
      verify(records);
    }, { timeout: 8000, interval: 25 });
    return archive;
  }
  stop = schedule({ db, server, secret, log, interval });
  await checkpoint(rows => assert.equal(rows.engineeringdeliveries.length, 0));
  return { db, server, fake, owner, issue, dependent, assignee, pr, send, run: app.engineering.run,
    checkpoint, latest, shutdown, saved };
}

test('a pending webhook checkpoint is followed by the committed automation without another HTTP write', async t => {
  const w = await workspace(t);
  await w.send();
  const pending = await w.checkpoint(rows => assert.equal(rows.engineeringdeliveries[0]?.state, 'pending'));
  assert.equal(await w.run(), true);
  assert.equal((await Delivery.findOne()).state, 'done');
  const completed = await w.checkpoint(rows => assert.equal(rows.engineeringdeliveries[0]?.state, 'done'));
  assert.notEqual(completed, pending);
  const target = w.db.client.db('devlog_restore_automated');
  const counts = await restore(target, completed, secret);
  assert.equal(Object.keys(counts).length, 18);
  assert.equal((await target.collection('issues').findOne({ _id: w.issue._id })).status, 'done');
  const events = await target.collection('activities').find().sort({ sequence: 1 }).toArray();
  assert.deepEqual(events.map(e => e.kind), ['issue.moved', 'issue.unblocked']);
  assert.equal(events[0].status, 'done');
  assert.equal(counts.notifications, 1);
  const note = await target.collection('notifications').findOne();
  assert.equal(note.kind, 'unblocked');
  assert.equal(note.source, 'event:' + events[1]._id);
  assert.equal(String(note.issue), w.dependent.id);
  assert.equal(String(note.recipient), w.assignee);
  const job = await target.collection('engineeringdeliveries').findOne();
  assert.equal(job.state, 'done');
  assert.equal(job.results[0].action, 'opened');
  assert.equal(job.results[0].issueId, w.issue.issueId);
  const conn = await target.collection('engineeringconnections').findOne();
  assert(!conn.active && !conn.rules[0].enabled);
});

test('idle polls and clean shutdown do not force another backup', async t => {
  const w = await workspace(t, { interval: 60000 });
  for (let i = 0; i < 3; i++) assert.equal(await w.run(), false);
  await w.shutdown();
  assert.equal(w.saved.length, 1); // Initial checkpoint only.
});

test('conflicting heads have distinct durable checkpoints before and after provider confirmation', async t => {
  const w = await workspace(t);
  await w.send();
  await w.run();
  const next = { ...w.pr, head: { ...w.pr.head, sha: 'b'.repeat(40) } };
  w.fake.pulls.set(next.number, next);
  await w.send('synchronize', next);
  const head = require('../services/githubHead');
  const confirm = head.confirm;
  const gate = Promise.withResolvers();
  t.mock.method(head, 'confirm', async (...args) => { await gate.promise; return confirm(...args); });
  const running = w.run();
  try {
    await w.checkpoint(rows => {
      assert.equal(rows.pulllinks[0]?.headPending, true);
      assert(rows.engineeringdeliveries.some(job => job.state === 'ignored'));
    });
  } finally {
    gate.resolve();
    await running;
  }
  await w.checkpoint(rows => {
    assert.equal(rows.pulllinks[0].syncedSha, next.head.sha);
    assert.equal(rows.pulllinks[0].headPending, false);
    assert.equal(rows.activities.filter(a => a.kind === 'issue.moved').length, 1);
  });
});

test('an aborted automation saves only the retry and a terminal failure preserves the owner notice', async t => {
  const w = await workspace(t);
  await w.send();
  await w.checkpoint(rows => assert.equal(rows.engineeringdeliveries[0]?.state, 'pending'));
  const actions = require('../services/engineeringActions');
  const apply = actions.apply;
  t.mock.method(actions, 'apply', async (...args) => {
    await apply(...args);
    throw Error('abort before committing the move');
  });
  await w.run();
  await w.checkpoint(rows => {
    assert.equal(rows.engineeringdeliveries[0].state, 'pending');
    assert.match(rows.engineeringdeliveries[0].message, /Retrying/);
    assert.equal(rows.activities.length, 0);
    assert.equal(rows.notifications.length, 0);
    assert.equal(rows.pulllinks.length, 0);
    assert(rows.issues.every(issue => issue.status === 'backlog'));
  });
  w.fake.revoked = true;
  await Delivery.updateOne({}, { availableAt: new Date(0) });
  await w.run();
  await w.checkpoint(rows => {
    const job = rows.engineeringdeliveries[0];
    assert.equal(job.state, 'failed');
    assert.equal(rows.notifications[0]?.source, 'automation:' + job._id);
    assert.equal(rows.activities.length, 0);
  });
});

test('shutdown drains a live worker before flushing its last transaction and detaching listeners', async t => {
  const w = await workspace(t, { automatic: true });
  const actions = require('../services/engineeringActions');
  const apply = actions.apply;
  const gate = Promise.withResolvers();
  let entered = false;
  t.mock.method(actions, 'apply', async (...args) => {
    entered = true;
    await gate.promise;
    return apply(...args);
  });
  try {
    await w.send();
    await t.waitFor(() => assert(entered), { timeout: 8000 });
    await w.checkpoint(rows => {
      assert.equal(rows.engineeringdeliveries[0]?.state, 'processing');
      assert.equal(rows.activities.length, 0);
    });
    w.shutdown();
  } finally {
    gate.resolve();
    await w.shutdown();
  }
  const rows = decodeAndCheck(await open((await w.latest()).archive, secret)).records;
  assert.equal(rows.engineeringdeliveries[0].state, 'done');
  assert.equal(rows.notifications[0].kind, 'unblocked');
  assert.equal(w.server.listenerCount('engineeringCommitted'), 0);
  assert.equal(w.server.listenerCount('importCommitted'), 0);
});

test('an aborted import checkpoints its separate committed failure and no partial batch', async t => {
  const w = await workspace(t);
  const { fixture, send } = require('../scripts/import-fixture');
  const options = { name: 'Demo', site: 'jira.example.test' };
  const csv = fixture(20, 'DEMO');
  const preview = await send(w.owner, 'preview', options, csv).expect(200);
  await send(w.owner, 'confirm', { ...options, token: preview.body.token }, csv).expect(202);
  await w.checkpoint(rows => assert.equal(rows.importjobs[0]?.state, 'queued'));
  const Job = require('../models/ImportJob');
  const save = Job.prototype.save;
  t.mock.method(Job.prototype, 'save', async function (...args) {
    await save.apply(this, args);
    throw Error('abort before committing the batch');
  });
  const importer = require('../services/importWorker').worker(w.server, null, true);
  try {
    importer.wake();
    await t.waitFor(async () => assert(await Job.exists({ state: 'failed' })), { timeout: 8000 });
    await w.checkpoint(rows => {
      assert.equal(rows.importjobs[0]?.state, 'failed');
      assert.equal(Number(rows.importjobs[0].processed), 0);
      assert(rows.importrows.every(row => !row.prepared));
    });
  } finally {
    await importer.close();
  }
});
