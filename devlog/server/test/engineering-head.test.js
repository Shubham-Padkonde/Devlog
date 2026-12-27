const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { initialize } = require('../services/db');
const { normalize, worker } = require('../services/engineering');
const { Connection, Link, Delivery } = require('../models/Engineering');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const { pull } = require('./fixtures/github');

const repoId = 9123;
const installationId = 8123;
const owner = new mongoose.Types.ObjectId();
const oldHead = 'a'.repeat(40);
const newHead = 'b'.repeat(40);
let replica;
before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  await mongoose.connect(replica.getUri('devlog_head'));
  await initialize();
});
after(async () => { await mongoose.disconnect(); await replica?.stop(); });

async function scenario(number, reverse, unavailable) {
  const project = (await Project.create({ name: 'Archive', members: [owner], createdBy: owner }))._id;
  const issueId = 'DL-' + number;
  const issue = await Issue.create({ project, issueId, reporter: owner, title: 'Reset counters' });
  const conn = await Connection.create({
    project, owner, repoId, installationId, active: true, generation: randomUUID(),
    connectedAt: new Date(Date.now() - 8000),
  });
  const updated_at = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();
  const first = pull(number, { title: issueId, updated_at });
  first.head.sha = oldHead;
  const next = { ...first, head: { ...first.head, sha: newHead } };
  const provider = {
    async access(id, scope) {
      assert.equal(id, String(owner));
      assert.equal(scope.repoId, repoId);
      return scope;
    },
    async get(id, scope, path) {
      assert.equal(id, String(owner));
      assert.equal(scope.repoId, repoId);
      if (unavailable === 'revoke') await Connection.updateOne({ project }, { $set: { active: false } });
      if (unavailable === true) throw Object.assign(Error('offline'), { safe: true, status: 503 });
      if (path === 'pulls/' + number) return next;
      if (path.startsWith('pulls/' + number + '/reviews')) return [];
      if (path.startsWith('commits/' + newHead + '/check-runs')) return { total_count: 0, check_runs: [] };
      if (path.startsWith('commits/' + newHead + '/status')) return { sha: newHead, total_count: 0, statuses: [] };
      throw Error('Unexpected API path');
    },
  };
  const consumer = worker({ provider, enabled: false });
  async function send(kind, data) {
    const facts = normalize(kind, { repository: { id: repoId }, ...data });
    await Delivery.create({ ...facts, generation: conn.generation, repoId, installationId, project, delivery: randomUUID() });
    assert.equal(await consumer.run(), true);
  }
  const opened = { action: 'opened', pull_request: first };
  const changed = { action: 'synchronize', pull_request: next, before: oldHead, after: newHead };
  const ci = id => send('check_run', { action: 'completed', check_run: {
    id, name: 'Unit', app: { id: 8 }, check_suite: { id: 21 }, head_sha: oldHead,
    completed_at: updated_at, conclusion: 'success',
  } });
  try {
    await send('pull_request', reverse ? changed : opened);
    await ci(123);
    if (!reverse) assert.equal((await Link.findOne({ project })).ci, 'success');
    await send('pull_request', reverse ? opened : changed);
    await ci(124);
    const link = await Link.findOne({ project });
    assert.notEqual(link.ci, 'success', 'old head remains green');
    assert.equal((await Issue.findById(issue)).status, 'backlog');
    if (unavailable) {
      assert.equal(link.headPending, true);
      assert.equal(link.deployed, false);
      assert.equal(link.checks.length, 0);
    } else {
      assert.equal(link.sha, newHead);
      assert.equal(link.syncedSha, newHead);
      assert(!link.headPending);
    }
  } finally {
    await Connection.deleteOne({ project });
    await Delivery.deleteMany({ project });
  }
}

test('opening A then synchronizing B at the same second cannot keep A green', () => scenario(802, false, false));
test('a late opening A cannot replace B when both provider timestamps tie', () => scenario(803, true, false));
test('an unavailable provider leaves conflicting heads unverified even after another CI signal', () => scenario(804, false, true));
test('disconnect during a head read prevents publishing late provider evidence', () => scenario(805, false, 'revoke'));

test('signed admission hides a prior success even while the worker cannot run', async () => {
  const express = require('express');
  const request = require('supertest');
  const { createHmac } = require('node:crypto');
  const { webhook } = require('../routes/githubWebhook');
  const project = (await Project.create({ name: 'Training', members: [owner], createdBy: owner }))._id;
  const issue = (await Issue.create({ project, issueId: 'DL-806', reporter: owner, title: 'Ship' }))._id;
  const conn = await Connection.create({ project, owner, repoId, installationId, active: true, generation: randomUUID() });
  const updatedAt = new Date();
  const link = await Link.create({ project, issue, repoId, number: 806, hidden: false, sha: oldHead,
    state: 'open', ci: 'success', deployed: true, checks: [{ value: 'success' }], updatedAt });
  const key = randomUUID();
  const sign = bytes => createHmac('sha256', key).update(bytes).digest('hex');
  const app = express();
  const room = [];
  app.post('/', express.raw({ type: 'application/json' }), webhook({
    configured: true, verify: req => req.get('X-Hub-Signature-256') === 'sha256=' + sign(req.body),
  }, { kick() {} }, { to: channels => ({ emit: event => room.push({ channels, event }) }) }));
  const pr = pull(806, { updated_at: updatedAt.toISOString() });
  pr.head.sha = newHead;
  const raw = JSON.stringify({ installation: { id: installationId }, repository: { id: repoId },
    action: 'synchronize', pull_request: pr, before: oldHead, after: newHead });
  const post = signature => request(app).post('/').set('Content-Type', 'application/json')
    .set('X-GitHub-Event', 'pull_request').set('X-GitHub-Delivery', randomUUID())
    .set('X-Hub-Signature-256', signature).send(raw);
  await post('bad').expect(401);
  assert.equal((await Link.findById(link)).ci, 'success');
  await post('sha256=' + sign(raw)).expect(202);
  await post('sha256=' + sign(raw)).expect(202);
  const pending = await Link.findById(link);
  assert.equal(pending.ci, 'unknown');
  assert.equal(pending.deployed, false);
  assert.equal(pending.headPending, true);
  assert.equal(await Delivery.countDocuments({ project, state: 'pending' }), 1);
  assert.deepEqual(room, [{ channels: ['user:' + owner], event: 'engineering' }]);
  await conn.deleteOne();
});
