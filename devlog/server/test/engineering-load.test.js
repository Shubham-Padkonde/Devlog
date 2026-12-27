const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { initialize } = require('../services/db');
const { Connection, Link, Delivery } = require('../models/Engineering');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const { fakeGithub } = require('./fixtures/github');

const count = 25000;
const samples = 20;
const date = n => new Date(Date.now() - (count - n) * 60000);

async function seed(conn) {
  const { repoId, installationId, project, owner, generation } = conn;
  const cards = await Issue.insertMany(Array.from({ length: 200 }, (_, i) => ({
    issueId: 'DL-' + (1001 + i), project, reporter: owner, title: 'Catalog sync ' + i,
  })));
  const links = Array.from({ length: 1000 }, (_, i) => ({
    project, repoId, issue: cards[i % cards.length]._id, number: i + 1, hidden: false, manual: false,
    title: 'Catalog sync for ' + cards[i % cards.length].issueId, author: 'luna', branch: 'feature/catalog-' + i,
    updatedAt: date(i), sha: (i + 1).toString(16).padStart(40, '0'), state: 'open', trusted: true,
    review: 'approved', ci: 'success', warning: false, deployed: false,
    checks: [{ key: 'run:16:Build', id: i + 1, value: 'success', at: +date(i) }],
  }));
  await Link.collection.insertMany(links);
  for (let start = 0; start < count; start += 500) {
    const batch = Array.from({ length: 500 }, (_, offset) => {
      const i = start + offset;
      const { sha, issue } = links[i % links.length];
      const createdAt = date(i);
      return {
        project, repoId, installationId, generation, delivery: randomUUID(), kind: 'check_run', attempts: 1,
        at: createdAt, createdAt, updatedAt: createdAt, availableAt: createdAt, state: 'done', message: 'Activity processed.',
        data: { sha, check: 'run:16:Build', checkId: i + 1, ci: 'success' },
        results: [{ issue, issueId: cards[i % cards.length].issueId, action: 'observed', message: 'Development activity recorded.' }],
      };
    });
    await Delivery.collection.insertMany(batch);
  }
  return { cards, links };
}

async function measure(name, run) {
  const elapsed = [];
  let maxBytes = 0;
  for (let i = 0; i <= samples; i++) {
    const start = performance.now();
    const bytes = await run(i);
    if (i) elapsed.push(performance.now() - start);
    maxBytes = Math.max(maxBytes, bytes || 0);
  }
  elapsed.sort((a, b) => a - b);
  const rounded = n => Number(n.toFixed(1));
  console.log('Engineering load', name, JSON.stringify({
    samples, medianMs: rounded((elapsed[9] + elapsed[10]) / 2), p95Ms: rounded(elapsed[18]), maxBytes,
  }));
}

test('25,000 deliveries and 1,000 PRs keep authorized reads bounded and the signed event queue usable',
  { timeout: 180000 }, async t => {
    const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
    let app, fake;
    t.after(async () => {
      await app?.close();
      await fake?.close();
      await mongoose.disconnect();
      await replica.stop();
    });
    Object.assign(process.env, {
      NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
      CLIENT_URL: 'http://localhost:5173', MONGO_URI: replica.getUri('devlog_engineering_load'),
    });
    await mongoose.connect(process.env.MONGO_URI);
    await initialize();
    fake = await fakeGithub();
    app = await require('../app').createApp({ redisUrl: '', github: fake.github, processEngineering: false });
    const owner = request.agent(app.app).set('X-DevLog','1');
    const user = (await owner.post('/api/auth/register').send({
      name: 'Asha', email: 'asha@example.test', password: randomUUID(),
    }).expect(201)).body.user;
    const project = await Project.create({ name: 'Atlas', members: [user._id], createdBy: user._id });
    const path = '/api/projects/' + project.id + '/engineering';
    const { url } = (await owner.post(path + '/authorize').send({}).expect(200)).body;
    await owner.get(await fake.callback(url)).expect(302);
    const { installationId, repoId } = fake.repo;
    await owner.post(path + '/connect').send({ installationId, repoId }).expect(200);
    const { cards, links } = await seed(await Connection.findOne({ project: project._id }));
    const filter = { project: project._id, repoId, 'results.issue': cards[0]._id };
    const execution = await Delivery.collection.find(filter).sort({ createdAt: -1, _id: -1 })
      .limit(20).explain('executionStats');
    assert(execution.executionStats.totalDocsExamined <= 20);
    assert(execution.executionStats.totalKeysExamined <= 21);
    await measure('issue panel', async i => {
      const response = await owner.get(path + '/issues/' + cards[i].id).expect(200);
      assert.equal(response.body.activity.length, 20);
      assert.equal(response.body.pulls.length, 5);
      assert(Buffer.byteLength(response.text) < 20000);
      return Buffer.byteLength(response.text);
    });
    await measure('history page 1', async () => {
      const response = await owner.get(path + '/history?page=1').expect(200);
      assert.equal(response.body.total, count);
      assert.equal(response.body.items.length, 20);
      assert(Buffer.byteLength(response.text) < 20000);
      return Buffer.byteLength(response.text);
    });
    await measure('signed CI delivery through commit', async i => {
      const raw = JSON.stringify({
        installation: { id: installationId }, repository: { id: repoId }, action: 'completed',
        check_run: { id: count + i + 1, app: { id: 16 }, name: 'Build', head_sha: links[i].sha,
          conclusion: 'failure', completed_at: new Date().toISOString() },
      });
      await request(app.app).post('/api/github/webhook').set('Content-Type', 'application/json')
        .set('X-GitHub-Event', 'check_run').set('X-GitHub-Delivery', randomUUID())
        .set('X-Hub-Signature-256', fake.sign(raw)).send(raw).expect(202);
      assert.equal(await app.engineering.run(), true);
    });
    assert.equal(await app.engineering.run(), false);
    assert.equal(await Link.countDocuments({ ci: 'failure', warning: false }), samples + 1);
    assert.equal(await Delivery.countDocuments({ state: 'done' }), count + samples + 1);
  });
