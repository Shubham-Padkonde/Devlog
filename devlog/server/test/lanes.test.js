const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { randomUUID } = require('node:crypto');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const http = require('supertest');
const { seed, counts } = require('../scripts/board-fixture');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const { initialize } = require('../services/db');
Object.assign(process.env, {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  CLIENT_URL: 'http://localhost:5173',
  JWT_SECRET: randomUUID(),
});
const { createApp } = require('../app');

test(
  '10,000 issues page independently, preserve totals and reject stale or ambiguous positions',
  { timeout: 120000 },
  async (t) => {
    const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
    let app;
    t.after(async () => {
      await app?.close();
      await mongoose.disconnect();
      await repl.stop();
    });
    process.env.MONGO_URI = repl.getUri('devlog_lanes');
    await mongoose.connect(process.env.MONGO_URI, { monitorCommands: true });
    await initialize();
    app = await createApp({ redisUrl: '' });
    async function person(name) {
      const api = http.agent(app.app).set('X-DevLog', '1');
      const {
        body: { user },
      } = await api
        .post('/api/auth/register')
        .send({ name, email: name + '@devlog.test', password: randomUUID() })
        .expect(201);
      return { api, id: user._id };
    }
    const a = await person('Priya'),
      b = await person('Alex'),
      outside = await person('Kai');
    const project = await Project.create({ name: 'Catalog', createdBy: a.id, members: [a.id, b.id] });
    const rows = await seed(project);
    const read = (user, query = {}) =>
      user.api.get('/api/issues/board').query({ projectId: project.id, limit: 60, ...query });
    const first = (await read(a).expect(200)).body;
    assert.deepEqual(first.counts, counts);
    assert.equal(first.items.length, 230);
    const ids = new Set();
    for (const [lane, total] of Object.entries(counts)) {
      const loaded = first.items.filter((item) => item.status === lane);
      let cursor = first.nextByLane[lane];
      while (cursor) {
        const page = (await read(a, { cursor, lane }).expect(200)).body;
        assert(page.items.length <= 60 && page.items.every((item) => item.status === lane));
        loaded.push(...page.items);
        cursor = page.nextByLane[lane];
      }
      assert.equal(loaded.length, total);
      loaded.forEach((card, i) => {
        assert.equal(card.order, i);
        assert(!('description' in card || 'comments' in card));
        ids.add(card._id);
      });
    }
    assert.equal(ids.size, 10000);
    const next = { cursor: first.nextByLane.backlog, lane: 'backlog' };
    await read(b, next).expect(409);
    await read(outside, next).expect(404);
    await read(a, { ...next, sort: 'priority' }).expect(409);
    await read(a, { ...next, priority: 'high' }).expect(409);
    await read(a, { ...next, lane: 'review' }).expect(409);
    await read(a, { ...next, cursor: 'malformed' }).expect(400);
    for (const sort of ['new', 'due', 'priority']) {
      const sorted = (await read(b, { sort, priority: 'high' }).expect(200)).body;
      assert.deepEqual(sorted.counts, { backlog: 4850, 'in-progress': 75, review: 50, done: 25 });
      const second = (
        await read(b, { sort, priority: 'high', lane: 'backlog', cursor: sorted.nextByLane.backlog }).expect(
          200
        )
      ).body;
      assert.equal(
        new Set([...sorted.items, ...second.items].map((i) => i._id)).size,
        sorted.items.length + 60
      );
    }
    const move = (u, index, previous, next, expectedRevision = 0) =>
      u.api
        .post('/api/issues/' + rows[index]._id + '/move')
        .send({
          status: 'backlog',
          previous: previous == null ? null : rows[previous]._id,
          next: next == null ? null : rows[next]._id,
          expectedRevision,
        });
    await move(a, 1, 59, null).expect(409);
    await move(a, 1, 2, 5).expect(409);
    await move(a, 1, 2, 9701).expect(409);
    await move(a, 1, 1, 2).expect(409);
    let writes = 0;
    mongoose.connection.getClient().on('commandStarted', ({ command }) => {
      if (command.update === 'issues') writes += command.updates.length;
    });
    const moved = (await move(b, 1, 2, 3).expect(200)).body;
    assert.equal(writes, 1);
    assert.equal(moved.order, 2.5);
    assert.equal(moved.contentVersion, 0);
    await read(a, next).expect(409);
    const results = await Promise.all([move(a, 10, 2, 1, 1), move(b, 20, 2, 1, 1)]);
    assert.deepEqual(results.map((x) => x.status).sort(), [200, 409]);
    const refreshed = (await read(a).expect(200)).body;
    assert.deepEqual(refreshed.counts, counts);
    assert.deepEqual(refreshed.items, (await read(b).expect(200)).body.items);
    // Rehearse exhausted precision by inserting two equal ranks in stable ID order.
    await Issue.updateMany({ _id: { $in: [rows[110]._id, rows[111]._id] } }, { $set: { order: 110 } });
    writes = 0;
    const result = (await move(a, 150, 110, 111, 2).expect(200)).body;
    assert(writes > 1 && writes <= 65);
    const around = await Issue.find({ _id: { $in: [rows[110]._id, rows[111]._id, rows[150]._id] } })
      .sort('order _id')
      .lean();
    assert(around[0].order < result.order && result.order < around[2].order);
    assert(around.every((card) => card.contentVersion === 0));
    assert.equal(around[1].issueId, rows[150].issueId);
    const changed = await Issue.countDocuments({ project: project._id, __v: { $gt: 0 } });
    assert(changed <= 67);
  }
);
