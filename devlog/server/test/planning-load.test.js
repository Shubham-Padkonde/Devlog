const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { initialize } = require('../services/db');
const { seed } = require('../scripts/board-fixture');
const Project = require('../models/Project');
const Issue = require('../models/Issue');

test('10,000 issues, 10 independent planners and a contested position in one backlog', { timeout: 150000 }, async t => {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  const apps = [];
  t.after(async () => {
    for (const app of apps) await app.close();
    await mongoose.disconnect();
    await replica.stop();
  });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
    CLIENT_URL: 'http://localhost:5173', MONGO_URI: replica.getUri('devlog_planning_load'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  const { createApp } = require('../app');
  for (let i = 0; i < 2; i++) apps.push(await createApp({ redisUrl: '' }));
  const apis = [], members = [];
  for (let i = 0; i < 10; i++) {
    const api = request.agent(apps[i % 2].app).set('X-DevLog', '1');
    const { body } = await api.post('/api/auth/register').send({
      name: 'Planner ' + i, email: 'planner' + i + '@example.test', password: randomUUID(),
    }).expect(201);
    members.push(body.user._id);
    apis.push(api);
  }
  const project = await Project.create({ name: 'Catalog', createdBy: members[0], members });
  const cards = await seed(project);
  const path = '/api/projects/' + project.id + '/planning';
  const owner = apis[0];
  const start = performance.now();
  await owner.post(path).send({ action: 'toggle', enabled: true, expectedRevision: 0 }).expect(200);
  const enabled = performance.now() - start;
  const read = async (api, page, extra = {}) =>
    (await api.get(path + '/items').query({ page, ...extra }).expect(200)).body;
  const initial = await read(owner, 1);
  assert.equal(initial.total, 9950);
  assert.equal(initial.items.length, 50);
  assert.equal((await read(owner,199)).items.at(-1).issueId, 'DL-9950');
  assert.equal((await read(owner, 1, { q: 'DL-9950' })).total, 1);
  const update = (i, revision) => apis[i].post(path).send({
    action: 'plan', expectedRevision: revision,
    items: [{ id: String(cards[i + 100]._id), expectedVersion: 0 }],
    change: { after: initial.items[0]._id, points: 2.5 },
  });
  const results = await Promise.all(apis.map((_,i) => update(i, initial.projectRevision)));
  assert.deepEqual(results.map(r => r.status).sort(), [200,...Array(9).fill(409)]);
  const winner = results.findIndex(r => r.status === 200);
  const after = await read(owner, 1);
  assert.equal(after.items[1]._id, String(cards[winner+100]._id));
  assert.equal(await Issue.countDocuments({ __v: 1 }), 1);
  await update((winner + 1) % 10, after.projectRevision).expect(200);
  const times = [];
  for (let run = 0; run < 5; run++) {
    await Promise.all(apis.map(async (api,i) => {
      const now = performance.now();
      const list = await read(api, 1 + (run * 10 + i) * 4);
      times.push(performance.now() - now);
      assert.equal(list.items.length, 50);
      assert.equal(list.total, 9950);
    }));
  }
  times.sort((a,b) => a-b);
  const ms = n => Math.round(n) + 'ms';
  t.diagnostic('10k planning enable ' + ms(enabled) + ', 50 page reads in 5 waves of 10, p50 ' +
    ms(times[24]) + ', p95 ' + ms(times[47]));

  // Fill a maximum-size sprint through the same bulk API as the browser.
  let rev = after.projectRevision + 1;
  const created = await owner.post(path).send({
    action: 'create', expectedRevision: rev++, name: 'Catalog', goal: 'Deliver the catalog',
    startDate: '2026-02-01', endDate: '2026-02-28',
  }).expect(200);
  const sprint = created.body.id;
  const batch = list => owner.post(path).send({
    action: 'plan', expectedRevision: rev, items: list.map(card => ({ id: String(card._id), expectedVersion: 0 })),
    change: { sprint, points: 2, hours: 1 },
  });
  for (let i = 200; i < 1200; i += 50) {
    await batch(cards.slice(i, i+50)).expect(200);
    rev++;
  }
  await batch([cards[1200]]).expect(409);
  const starting = performance.now();
  await owner.post(path).send({ action: 'start', sprint, expectedRevision: rev++ }).expect(200);
  const active = performance.now();
  const close = { action: 'close', sprint, destination: null, expectedRevision: rev };
  await owner.post(path).send(close).expect(200);
  const finished = performance.now();
  const report = await apis[4].get('/api/projects/' + project.id + '/sprints/' + sprint + '/report').expect(200);
  const readTime = performance.now() - finished;
  assert.equal(report.body.totals.committed, 1000);
  assert.equal(report.body.totals.carryover, 1000);
  assert.equal(report.body.total, 1000);
  assert.equal(report.body.rows.length, 20);
  const last = await apis[4].get('/api/projects/' + project.id + '/sprints/' + sprint + '/report')
    .query({ revision: report.body.projectRevision, page: 50 }).expect(200);
  assert.equal(last.body.rows.length, 20);
  assert.equal(new Set([...report.body.rows,...last.body.rows].map(r => r.issue)).size, 40);
  assert.deepEqual(last.body.totals, report.body.totals);
  await owner.post(path).send(close).expect(200);
  assert.equal((await read(owner,1)).total, 9950);
  t.diagnostic('1k issue sprint start ' + ms(active-starting) + ', close ' + ms(finished-active) +
    ', report ' + ms(readTime) + ', ' + Buffer.byteLength(report.text) + ' JSON bytes');
});
