const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { initialize, Receipt } = require('../services/db');
const { seed } = require('../scripts/board-fixture');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Activity = require('../models/Activity');

const apps = [];
const writers = [];
let replica, project, rows;

before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
    CLIENT_URL: 'http://localhost:5173', MONGO_URI: replica.getUri('devlog_concurrent'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  // Two Express apps, independent cookies and a shared MongoDB replica set.
  // A process-local UI lock cannot be the reason only one write succeeds.
  const { createApp } = require('../app');
  for (let i = 0; i < 2; i++) apps.push(await createApp({ redisUrl: '' }));
  for (let i = 0; i < 10; i++) {
    const api = request.agent(apps[i % apps.length].app).set('X-DevLog', '1');
    const { body } = await api.post('/api/auth/register').send({
      name: 'Writer ' + i, email: 'writer' + i + '@example.test', password: randomUUID(),
    }).expect(201);
    writers.push({ api, id: body.user._id });
  }
  project = await Project.create({
    name: 'Catalog', createdBy: writers[0].id, members: writers.map((w) => w.id),
  });
  rows = await seed(project);
}, { timeout: 90000 });

after(async () => {
  for (const app of apps) await app.close();
  await mongoose.disconnect();
  await replica?.stop();
});

const path = (card) => '/api/issues/' + card._id;
const detail = async (writer, card) => (await writer.api.get(path(card)).expect(200)).body;
const board = async (writer) =>
  (await writer.api.get('/api/issues/board').query({ projectId: project.id }).expect(200)).body;
const events = (kind, revision) =>
  Activity.find({ project: project._id, kind, revision: { $gt: revision } }).sort('revision').lean();

function singleWinner(responses) {
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, ...Array(responses.length - 1).fill(409)]);
  return responses.findIndex((response) => response.status === 200);
}

test('ten writers compete for one gap on a 10,000-card board, then safely rebase rejected moves', async () => {
  const before = await board(writers[0]);
  const review = (page) => page.items.filter((item) => item.status === 'review');
  const sources = before.items.filter((item) => item.status === 'backlog').slice(0, writers.length);
  const [left, right] = review(before);
  const move = (i, revision, next) => writers[i].api.post(path(sources[i]) + '/move')
    .send({ status: 'review', previous: left._id, next, expectedRevision: revision });
  const replies = await Promise.all(writers.map((_, i) => move(i, before.revision, right._id)));
  const winner = singleWinner(replies);
  const committed = await events('issue.moved', before.revision);
  assert.equal(committed.length, 1);
  assert.equal(String(committed[0].actor), writers[winner].id);
  assert.equal(String(committed[0].issue), sources[winner]._id);
  assert.equal((await board(writers[winner])).revision, before.revision + 1);
  await writers[0].api.get('/api/issues/board').query({
    projectId: project.id, lane: 'backlog', cursor: before.nextByLane.backlog,
  }).expect(409);

  // A fresh revision alone cannot make the original, now non-adjacent IDs valid.
  const loser = (winner + 1) % writers.length;
  await move(loser, before.revision + 1, right._id).expect(409);
  const order = [sources[winner]._id];
  for (const [i, writer] of writers.entries()) {
    if (i === winner) continue;
    const fresh = await board(writer);
    const next = review(fresh)[1];
    assert.equal(next._id, order[0]);
    await move(i, fresh.revision, next._id).expect(200);
    order.unshift(sources[i]._id);
  }

  const final = await board(writers[0]);
  assert.deepEqual(final.items, (await board(writers[1])).items);
  assert.deepEqual(review(final).slice(0, order.length + 2).map((row) => row._id), [left._id, ...order, right._id]);
  assert.deepEqual(final.counts, {
    ...before.counts,
    backlog: before.counts.backlog - writers.length, review: before.counts.review + writers.length,
  });
  assert.equal(final.revision, before.revision + writers.length);
  assert.equal(await Issue.countDocuments({ project: project._id }), 10000);
  const moved = await events('issue.moved', before.revision);
  assert.deepEqual(moved.map((row) => String(row.issue)), order.toReversed());
  assert.ok(review(final).slice(1, 1 + order.length).every((item) => item.__v === 1));
});

test('conflicting edits keep one title and receipt, then a rejected writer refreshes and preserves both edits', async () => {
  const card = rows[50];
  const initial = await detail(writers[0], card);
  const keys = writers.map(() => randomUUID());
  const edit = (i) => writers[i].api.put(path(card)).set('Idempotency-Key', keys[i])
    .send({ expectedVersion: initial.__v, title: 'Title from writer ' + i });
  const winner = singleWinner(await Promise.all(writers.map((_, i) => edit(i))));
  const receipts = keys.map((key, i) => writers[i].id + ':' + key);
  assert.deepEqual(await Receipt.distinct('_id', { _id: { $in: receipts } }), [receipts[winner]]);
  const loser = (winner + 1) % writers.length;
  await edit(loser).expect(409);
  const current = await detail(writers[loser], card);
  assert.equal(current.title, 'Title from writer ' + winner);
  assert.equal(current.__v, initial.__v + 1);
  assert.equal(current.projectRevision, initial.projectRevision + 1);
  const description = 'Follow-up from writer ' + loser;
  await writers[loser].api.put(path(card)).set('Idempotency-Key', randomUUID())
    .send({ expectedVersion: current.__v, description }).expect(200);
  // A delayed retry of the winning request must not erase the later change.
  await edit(winner).expect(200);
  const final = await detail(writers[winner], card);
  assert.equal(final.title, current.title);
  assert.equal(final.description, description);
  assert.equal(final.__v, initial.__v + 2);
  assert.equal(final.projectRevision, initial.projectRevision + 2);
  assert.equal(final.contentVersion, 2);
  const edits = await events('issue.edited', initial.projectRevision);
  assert.deepEqual(edits.map((row) => String(row.actor)), [writers[winner].id, writers[loser].id]);
});

test('a same-lane reorder races an edit, then both intents survive without a false review revision', async () => {
  const card = rows[45];
  const initial = await detail(writers[0], card);
  const move = (snapshot) => writers[0].api.post(path(card) + '/move').send({
    status: 'backlog', previous: rows[20]._id, next: rows[21]._id, expectedRevision: snapshot.projectRevision,
  });
  const edit = (snapshot) => writers[1].api.put(path(card))
    .send({ expectedVersion: snapshot.__v, title: 'Ranked for launch' });
  const winner = singleWinner(await Promise.all([move(initial), edit(initial)]));
  const fresh = await detail(writers[1 - winner], card);
  assert.equal(fresh.__v, initial.__v + 1);
  assert.equal(fresh.contentVersion, winner === 0 ? 0 : 1);
  await (winner === 0 ? edit(fresh) : move(fresh)).expect(200);
  const final = await detail(writers[0], card);
  assert.equal(final.order, 20.5);
  assert.equal(final.title, 'Ranked for launch');
  assert.equal(final.contentVersion, 1);
  assert.equal(final.__v, initial.__v + 2);
  assert.equal(final.projectRevision, initial.projectRevision + 2);
  assert.equal((await events('issue.edited', initial.projectRevision)).length, 1);
  assert.equal((await events('issue.moved', initial.projectRevision)).length, 0);
});

test('simultaneous edits to ten different issues commit once each under consecutive project revisions', async () => {
  const before = await board(writers[0]);
  const cards = rows.slice(100, 100 + writers.length);
  await Promise.all(writers.map((writer, i) => writer.api.put(path(cards[i]))
    .send({ title: 'Reviewed item ' + i, expectedVersion: cards[i].__v }).expect(200)));
  const edits = await events('issue.edited', before.revision);
  assert.deepEqual(edits.map((row) => row.revision), writers.map((_, i) => before.revision + 1 + i));
  const stored = await Issue.find({ _id: { $in: cards.map((card) => card._id) } }).sort('order').lean();
  assert.equal(stored.length, writers.length);
  for (const [i, card] of stored.entries()) {
    assert.equal(card.__v, 1);
    assert.equal(card.contentVersion, 1);
    assert.equal(card.title, 'Reviewed item ' + i);
    const event = edits.find((row) => row.issue.equals(card._id));
    assert.equal(String(event.actor), writers[i].id);
  }
  const final = await board(writers[1]);
  assert.equal(final.revision, before.revision + writers.length);
  assert.deepEqual(final.counts, before.counts);
});
