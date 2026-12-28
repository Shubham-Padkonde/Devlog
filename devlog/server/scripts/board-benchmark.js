// Run only against a disposable replica set. No external database URL or credentials are read.
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const http = require('supertest');
Object.assign(process.env, {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  CLIENT_URL: 'http://localhost:5173',
  JWT_SECRET: randomUUID(),
});
const { createApp } = require('../app');
const { initialize } = require('../services/db');
const Issue = require('../models/Issue');
const Project = require('../models/Project');
const legacy = process.argv.includes('--legacy');
const { seed, counts } = require('./board-fixture');
// A deliberately skewed queue. All open reviews overlap assignments and
// one issue has a long review history. Time three consecutive pages of each.
async function measureToday(p, rows, member) {
  const reviewer = new mongoose.Types.ObjectId(member.id);
  const time = new Date();
  const round = (issue, status) => ({
    project: p._id, issue: issue._id, requester: p.createdBy, reviewer,
    requestedVersion: 0, createdAt: time, updatedAt: time, status,
  });
  await Issue.updateMany({ project: p._id }, { $set: { assignee: reviewer } }, { timestamps: false });
  await require('../models/Review').collection.insertMany([
    ...rows.slice(0, 1000).map((issue) => round(issue, 'open')),
    ...Array.from({ length: 9999 }, () => round(rows[0], 'cancelled')),
  ]);
  async function measure(path, key, total) {
    const seen = new Set();
    const samples = [];
    let cursor;
    for (let i = 0; i < 3; i++) {
      const start = performance.now();
      const arg = key === 'review' ? 'reviewCursor' : 'cursor';
      const response = await member.api.get(path).query(cursor ? { [arg]: cursor } : {}).expect(200);
      const ms = Math.round(performance.now() - start);
      const items = response.body[key === 'review' ? 'reviews' : 'waiting'];
      assert.equal(items.length, 20);
      assert.equal(response.body[key + 'Total'], total);
      for (const item of items) seen.add(item._id || item.issue._id);
      assert.equal(seen.size, (i + 1) * 20);
      cursor = response.body[key + 'Next'];
      assert(cursor);
      samples.push({ ms, bytes: Buffer.byteLength(response.text), distinct: seen.size });
    }
    console.log(JSON.stringify({ key, total, samples }));
  }
  await measure('/api/today', 'waiting', 9950);
  await measure('/api/issues/' + rows[0]._id, 'review', 10000);
}

async function run() {
  const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  let app;
  try {
    process.env.MONGO_URI = repl.getUri('devlog_benchmark');
    await mongoose.connect(process.env.MONGO_URI, { monitorCommands: true });
    await initialize();
    app = await createApp({ redisUrl: '' });
    const users = [];
    for (let i = 0; i < 10; i++) {
      const api = http.agent(app.app).set('X-DevLog', '1');
      const r = await api
        .post('/api/auth/register')
        .send({ name: 'Tester ' + i, password: randomUUID(), email: 'test' + i + '@devlog.test' })
        .expect(201);
      users.push({ api, id: r.body.user._id });
    }
    const p = await Project.create({
      name: 'Synthetic catalog',
      members: users.map((u) => u.id),
      createdBy: users[0].id,
    });
    const rows = await seed(p);
    if (process.argv.includes('--today')) {
      await measureToday(p, rows, users[1]);
      return;
    }
    const path = '/api/issues' + (legacy ? '' : '/board') + '?projectId=' + p.id;
    const result = { legacy, counts };
    const page = async (u) => {
      const { body } = await u.api.get(path).expect(200);
      assert.deepEqual(body.counts, counts);
      return body;
    };
    const start = performance.now();
    const first = await page(users[0]);
    result.firstMs = +(performance.now() - start).toFixed(1);
    result.lanes = [...new Set(first.items.map((i) => i.status))];
    if (!legacy) assert.equal(result.lanes.length, 4);
    const plan = await Issue.find({ project: p._id, status: 'backlog' })
      .sort({ order: 1, _id: 1 })
      .select('order status')
      .limit(legacy ? 0 : 21)
      .explain('executionStats');
    const { totalKeysExamined, totalDocsExamined, nReturned } = plan.executionStats;
    result.orderPlan = {
      totalKeysExamined,
      totalDocsExamined,
      nReturned,
      sortStage: JSON.stringify(plan.queryPlanner.winningPlan).includes('"SORT"'),
    };
    const stats = (samples) => {
      samples.sort((a, b) => a - b);
      return {
        n: samples.length,
        p50: +samples[Math.ceil(samples.length * 0.5) - 1].toFixed(1),
        p95: +samples[Math.ceil(samples.length * 0.95) - 1].toFixed(1),
      };
    };
    const timings = async (fn, rounds = 5) => {
      const samples = [];
      for (let i = 0; i < rounds; i++)
        await Promise.all(
          users.map(async (u, j) => {
            const t = performance.now();
            await fn(u, i * 10 + j);
            samples.push(performance.now() - t);
          })
        );
      return stats(samples);
    };
    const searchOnly = process.argv.includes('--search');
    if (!searchOnly) result.boardMs = await timings(page);
    result.searchMs = await timings(async (u, i) => {
      const { body } = await u.api.get('/api/issues?projectId=' + p.id + '&q=DL-' + (5000 + i)).expect(200);
      assert.equal(body.items.length, 1);
    });
    if (!legacy) {
      result.globalKeyMs = await timings(async (u, i) => {
        const { body } = await u.api
          .post('/api/search')
          .send({ q: 'DL-' + (5000 + i) })
          .expect(200);
        assert.equal(body.issues[0].issueId, 'DL-' + (5000 + i));
      });
    }
    if (searchOnly) {
      result.phraseMs = await timings(async (u, i) => {
        const { body } = await u.api.post('/api/issues/query')
          .send({ projectId: p.id, q: 'change ' + (5000 + i) }).expect(200);
        assert.equal(body.items.length, 1);
        assert.equal(body.items[0].issueId, 'DL-' + (5000 + i));
      });
      // Rehearse the unanchored match without changing which fields are searched.
      const pattern = new RegExp(require('../services/access').escape('DL-5000'), 'i');
      const filter = {
        project: { $in: [p._id] },
        $or: ['issueId', 'originalKey', 'title', 'label', 'labels'].map(field => ({ [field]: pattern })),
      };
      const plans = [];
      for (const hint of [null, { project: 1, _id: -1 }, { project: 1, status: 1, order: 1, _id: 1 }]) {
        const query = Issue.aggregate([
          { $match: filter },
          { $project: require('../services/issueList').projection },
          { $facet: {
            counts: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
            items: [{ $sort: { _id: -1 } }, { $limit: 61 }],
          } },
        ]);
        if (hint) query.hint(hint);
        const { queryPlanner, executionStats } = (await query.explain('executionStats')).stages[0].$cursor;
        const { totalKeysExamined, totalDocsExamined } = executionStats;
        plans.push({ hint, totalKeysExamined, totalDocsExamined, rejected: queryPlanner.rejectedPlans.length,
          selected: queryPlanner.winningPlan });
      }
      console.log(JSON.stringify({ ...result, plans }));
      return;
    }
    let writes = 0;
    mongoose.connection.getClient().on('commandStarted', ({ command }) => {
      if (command.update === 'issues') writes += command.updates.length;
    });
    const move = async (u, id, revision, previous, next) =>
      u.api
        .post('/api/issues/' + id + '/move')
        .send({
          status: 'backlog',
          expectedRevision: revision,
          ...(legacy ? { toIndex: 0 } : { previous, next }),
        })
        .expect(200);
    const t = performance.now();
    await move(users[0], rows[9699]._id, 0, null, rows[0]._id);
    result.moveMs = +(performance.now() - t).toFixed(1);
    result.issueWrites = writes;
    if (!legacy) {
      assert.equal(writes, 1);
      // One writer and nine simultaneous readers on a single shared revision.
      // Rotate the writer, without counting rejected stale writes as successes.
      const times = [];
      for (let i = 1; i <= 30; i++) {
        const j = 9699 - i;
        await Promise.all(
          users.map(async (u, k) => {
            if (k !== i % 10) return page(u);
            const start = performance.now();
            await move(u, rows[j]._id, i, null, rows[j + 1]._id);
            times.push(performance.now() - start);
          })
        );
      }
      result.contendedMoveMs = stats(times);
      result.totalIssueWrites = writes;
      assert.equal(writes, 31);
    }
    console.log(JSON.stringify(result));
  } finally {
    await app?.close();
    await mongoose.disconnect();
    await repl.stop();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
