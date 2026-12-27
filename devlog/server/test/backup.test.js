const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { randomUUID, randomBytes } = require('node:crypto');
const request = require('supertest');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { start } = require('../backup');
const { fixture, send } = require('../scripts/import-fixture');
const { runBatch } = require('../services/importWorker');

async function signIn(app, credentials) {
  const api = request.agent(app.app).set('X-DevLog', '1');
  await api.post('/api/auth/login').send(credentials).expect(200);
  return api;
}

// Use the regular API to create the work being recovered, including the
// cross-collection activity references and an outstanding request receipt.
async function teamwork(project, issues, ownerLogin, reviewerLogin, reviewer, guest) {
  const source = await require('../app').createApp({ redisUrl: null });
  try {
    const owner = await signIn(source, ownerLogin);
    const member = await signIn(source, reviewerLogin);
    const path = '/api/projects/' + project.id;
    const card = '/api/issues/' + issues[0]._id;
    const workflow = [
      { id: 'backlog', name: 'Ready', category: 'backlog' },
      { name: 'Verify', category: 'review', wip: 4 },
      { id: 'done', name: 'Released', category: 'done' },
    ];
    const { body: updated } = await owner.put(path + '/workflow')
      .send({ workflow, expectedRevision: project.revision }).expect(200);
    const lane = updated.workflow[1];
    const blocker = '/api/issues/' + issues.at(-1)._id;
    await owner.post(blocker + '/move').send({ status: lane.id, expectedRevision: updated.revision }).expect(200);
    const mutate = async (route, data) => {
      const { body } = await owner.get(path).expect(200);
      return (await owner.post(path + route).send({ ...data, expectedRevision: body.revision }).expect(200)).body.id;
    };
    await mutate('/planning', { action: 'toggle', enabled: true });
    const sprint = await mutate('/planning', { action: 'create', name: 'Rehearsal',
      goal: 'Prepare the catalog', startDate: '2026-04-01', endDate: '2026-04-14' });
    const item = String(issues[10]._id);
    await mutate('/planning', { action: 'plan', items: [{ id: item, expectedVersion: 0 }],
      change: { sprint, points: 3, hours: 4.5 } });
    await mutate('/planning', { action: 'start', sprint });
    const release = await mutate('/releases', { action: 'create', name: 'Catalog',
      owner: reviewer.id, targetDate: '2026-04-16' });
    await mutate('/releases', { action: 'assign', release, items: [{ id: item, expectedVersion: 1 }] });
    const { body: parented } = await owner.post(card + '/links')
      .send({ kind: 'parent', target: issues[1]._id, expectedVersion: 0 }).expect(200);
    await owner.post(card + '/links')
      .send({ kind: 'blockedBy', target: issues.at(-1)._id, expectedVersion: parented.__v }).expect(200);
    const { body: shared } = await owner.post(path + '/views')
      .send({ name: 'Verification', shared: true, mode: 'board', query: { status: lane.id } }).expect(201);
    await member.put(path + '/views/' + shared._id + '/pin').send({ pinned: true }).expect(200);
    await owner.post(path + '/views')
      .send({ name: 'Personal', shared: false, mode: 'list', query: { blocked: 'yes' } }).expect(201);
    const { body: invite } = await owner.post(path + '/invitations')
      .send({ userId: guest.id, role: 'viewer' }).expect(201);
    const key = randomUUID();
    const message = { text: 'Please verify the retry policy', mentions: [reviewer.id] };
    const { body: discussed } = await owner.post(card + '/comments')
      .set('Idempotency-Key', key).send(message).expect(200);
    const ask = () => owner.post(card + '/reviews')
      .send({ reviewer: reviewer.id, expectedVersion: discussed.__v }).expect(201);
    const { body: first } = await ask();
    await member.post(card + '/reviews/' + first.reviews[0]._id)
      .send({ action: 'changes', expectedVersion: first.__v }).expect(200);
    const { body: detail } = await ask();
    return { path, card, blocker, lane, invite, shared, key, message, detail, sprint, release };
  } finally {
    await source.close();
  }
}

// Use the real parser, staging transactions and worker. Leave a second job
// halfway through so recovery exercises raw data as well as prepared rows.
async function transfer(api, key, size, status) {
  const csv = fixture(size, key);
  const options = { site: 'rehearsal.example.test', name: 'Catalog ' + key };
  const { body: plan } = await send(api, 'preview', options, csv).expect(200);
  assert.equal(plan.canConfirm, true, plan.warning);
  assert.equal(plan.compareOnly, status === 200);
  const { body } = await send(api, 'confirm', { ...options, token: plan.token }, csv).expect(status);
  return body;
}

async function transfers(credentials) {
  const source = await require('../app').createApp({ redisUrl: null, processImports: false });
  try {
    const owner = await signIn(source, credentials);
    const job = await transfer(owner, 'CAT', 1000, 202);
    for (let i = 0; i < 11; i++) await runBatch(job._id);
    const { body: receipt } = await owner.get('/api/imports/' + job._id).expect(200);
    assert.equal(receipt.state, 'completed');
    assert.equal(receipt.rows.length, 1000);
    assert.equal(receipt.totals.imported, 997);
    const staged = await transfer(owner, 'FUT', 150, 202);
    await runBatch(staged._id);
    const { body: progress } = await owner.get('/api/imports/' + staged._id).expect(200);
    assert.equal(progress.state, 'processing');
    assert.equal(progress.processed, 100);
    return { receipt, staged };
  } finally {
    await source.close();
  }
}

async function checkTransfers(api, outsider, counts, { receipt, staged }) {
  const url = '/api/imports/' + receipt._id;
  await outsider.get(url).expect(404);
  assert.deepEqual((await api.get(url).expect(200)).body, receipt);
  const projectId = receipt.project;
  const { body: board } = await api.get('/api/issues/board').query({ projectId }).expect(200);
  assert.equal(Object.values(board.counts).reduce((a, b) => a + b, 0), 997);
  const read = async (n) => (await api.get('/api/issues/' + receipt.rows[n - 1].issue).expect(200)).body;
  const [parent, child, blocked, discussion] = await Promise.all([1, 2, 3, 10].map(read));
  assert.equal(child.relations.parent.issueId, parent.issueId);
  assert.equal(blocked.relations.blockedBy[0].issueId, child.issueId);
  assert.equal(receipt.rows[9].sourceId, 'id:90010');
  assert.equal(discussion.originalKey, 'CAT-10');
  assert.match(discussion.sourceResolved, /^2020-04-13/);
  assert.deepEqual(discussion.comments.map((c) => c.text), ['First reply', 'Second reply']);
  assert(discussion.comments.every((c) => c.imported));
  const { body: matches } = await api.post('/api/search').send({ q: 'CAT-10' }).expect(200);
  assert(matches.issues.some((card) => card._id === discussion._id));
  const before = await counts();
  const replay = await transfer(api, 'CAT', 1000, 200);
  assert.equal(replay.project, projectId);
  assert.equal(replay.totals.unchanged, 997);
  assert.equal(replay.totals.conflict, 0);
  assert.deepEqual(replay.rows.map((r) => r.issueId), receipt.rows.map((r) => r.issueId));
  assert.deepEqual(await counts(), before);
  assert.deepEqual((await api.get(url).expect(200)).body, receipt);
  // Replays after an edit must preserve the recovered comment thread.
  const note = 'Decision after recovery';
  await api.post('/api/issues/' + discussion._id + '/comments').send({ text: note }).expect(200);
  const edited = await transfer(api, 'CAT', 1000, 200);
  assert.equal(edited.totals.unchanged, 996);
  assert.equal(edited.rows[9].outcome, 'conflict');
  assert.deepEqual((await read(10)).comments.map((c) => c.text), ['First reply', 'Second reply', note]);
  const pending = '/api/imports/' + staged._id;
  assert.equal((await api.get(pending).expect(200)).body.state, 'paused');
  await api.get('/api/projects/' + staged.project).expect(404);
  await api.post(pending + '/resume').send({}).expect(200);
  await runBatch(staged._id);
  await runBatch(staged._id);
  const { body: resumed } = await api.get(pending).expect(200);
  assert.equal(resumed.state, 'completed');
  assert.equal(resumed.totals.imported, 147);
  assert.equal((await transfer(api, 'FUT', 150, 200)).totals.unchanged, 147);
  return resumed.totals.imported;
}

// A raw worker archive bypasses restore-snapshot.js. Exercise the isolated
// target-only expiry step in docs/operations.md before opening API access.
async function expireInvitations(target, invite) {
  assert.equal(target.databaseName, 'devlog_restore_large');
  const projects = target.collection('projects');
  const restoredAt = new Date();
  const pending = { 'invitations.expiresAt': { $gt: restoredAt } };
  assert.equal(await projects.countDocuments(pending), 1);
  const result = await projects.updateMany(
    pending,
    { $set: { 'invitations.$[pending].expiresAt': restoredAt } },
    { arrayFilters: [{ 'pending.expiresAt': { $gt: restoredAt } }] }
  );
  await target.collection('notifications').updateMany({ kind: 'invitation', expiresAt: { $gt: restoredAt } },
    { $set: { expiresAt: restoredAt } });
  assert.equal(result.modifiedCount, 1);
  assert.equal(await projects.countDocuments(pending), 0);
  const [expired] = (await projects.findOne({ 'invitations._id': new mongoose.Types.ObjectId(invite._id) })).invitations;
  assert.equal(String(expired._id), invite._id);
  assert.deepEqual(expired.expiresAt, restoredAt);
}

test(
  'queued backup above 8 MiB restores boards, discussions, workflow, links, views, reviews and resumable imports',
  {
    skip: !process.env.TEST_REDIS_URL || !process.env.TEST_BACKUP,
    timeout: 90000,
  },
  async (t) => {
    const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'devlog-restore-'));
    let service, restoredApp;
    t.after(async () => {
      await restoredApp?.close();
      await service?.close();
      await mongoose.disconnect();
      await repl.stop();
      await fs.rm(directory, { recursive: true, force: true });
    });
    const uri = repl.getUri('devlog_test');
    Object.assign(process.env, {
      NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
      MONGO_URI: uri, CLIENT_URL: 'http://127.0.0.1:3000',
    });
    await mongoose.connect(uri);
    const db = mongoose.connection.db;
    const { initialize, models } = require('../services/db');
    const User = require('../models/User');
    const Project = require('../models/Project');
    await initialize();
    const credentials = { email: 'priya@example.test', password: randomUUID() };
    const owner = await User.create({ name: 'Priya', ...credentials });
    const reviewerLogin = { email: 'alex@example.test', password: randomUUID() };
    const guestLogin = { email: 'kai@example.test', password: randomUUID() };
    const reviewer = await User.create({ name: 'Alex', ...reviewerLogin });
    const guest = await User.create({ name: 'Kai', ...guestLogin });
    const project = await Project.create({
      name: 'Recovery rehearsal', createdBy: owner._id, members: [owner._id, reviewer._id], revision: 1,
      historyStartedAt: new Date(),
    });
    // Random fictional descriptions exceed the ceiling even after compression.
    const issues = Array.from({ length: 2048 }, (_, order) => ({
      _id: new mongoose.Types.ObjectId(), issueId: 'DL-' + (876 + order), title: 'Issue ' + order,
      description: randomBytes(4500).toString('base64'), status: 'backlog', priority: 'medium',
      project: project._id, reporter: owner._id, assignee: reviewer._id, order, __v: 0,
    }));
    issues[0].comments = Array.from({ length: 20 }, (_, i) => ({
      _id: new mongoose.Types.ObjectId(), user: reviewer._id, text: 'Original ' + i, createdAt: new Date(),
    }));
    await db.collection('issues').insertMany(issues);
    await db.collection('sequences').updateOne({ _id: 'DL' }, { $set: { counter: 875 + issues.length } });
    // This fixture predates movement categories. The API move below also
    // creates a current event with the reporting category it moved from.
    await db.collection('activities').insertOne({
      project: project._id, issue: issues[0]._id, actor: owner._id, revision: 1, sequence: 0,
      kind: 'issue.moved', status: 'backlog', at: new Date(),
    });
    const { path: projectPath, card, blocker, lane, invite, shared, key, message, detail, sprint, release } =
      await teamwork(project, issues, credentials, reviewerLogin, reviewer, guest);
    const ledger = ['importjobs', 'importrows'];
    for (const name of ledger) assert.equal(await db.collection(name).countDocuments(), 0);
    const migration = await transfers(credentials);
    const engineering = ['engineeringconnections','pulllinks','engineeringdeliveries'];
    const { fakeGithub, pull } = require('./fixtures/github');
    const fake = await fakeGithub();
    const source = await require('../app').createApp({ github: fake.github, redisUrl: null, processEngineering: false });
    try {
      const user = await signIn(source, credentials);
      const base = projectPath + '/engineering';
      const auth = await user.post(base + '/authorize').send({}).expect(200);
      await user.get(await fake.callback(auth.body.url)).expect(302);
      const { installationId, repoId } = fake.repo;
      await user.post(base + '/connect').send({ installationId, repoId }).expect(200);
      const rule = { trigger: 'failed' };
      const { body: preview } = await user.post(base + '/preview').send(rule).expect(200);
      await user.post(base + '/rules').send({ ...rule, enabled: true, preview: preview.preview }).expect(200);
      fake.pulls.set(42, pull(42));
      await user.post(base + '/issues/' + issues[22]._id + '/link').send({ number: 42 }).expect(200);
      const finalDetail = (await user.get(card).expect(200)).body;
      assert.equal(finalDetail.projectRevision, detail.projectRevision + 3);
      detail.projectRevision = finalDetail.projectRevision;
      assert.deepEqual(finalDetail, detail);
      for (const branch of ['docs', 'ui']) {
        const payload = JSON.stringify({ installation: { id: installationId }, repository: { id: repoId },
          ref: 'refs/heads/' + issues[22].issueId + '/' + branch, after: 'a'.repeat(40) });
        await request(source.app).post('/api/github/webhook').set('Content-Type','application/json')
          .set('X-Hub-Signature-256', fake.sign(payload)).set('X-GitHub-Delivery', randomUUID())
          .set('X-GitHub-Event', 'push').send(payload).expect(202);
        if (branch === 'docs') await source.engineering.run();
      }
    } finally {
      await source.close();
      await fake.close();
    }
    // All writers are stopped throughout the dump and restore.
    const counts = async () => Object.fromEntries(await Promise.all(
      models.map(async (model) => [model.collection.collectionName, await model.countDocuments()])
    ));
    const expected = await counts();
    for (const name of ['users', 'projects', 'issues', 'sequences', 'receipts', 'activities',
      'reviews', 'comments', 'savedviews', 'sprints', 'sprintfacts', 'releases', 'notifications', ...engineering]) assert(expected[name] > 0, name);
    assert.equal(expected.importjobs, 2);
    assert.equal(expected.importrows, 1150);
    service = await start({
      redisUrl: process.env.TEST_REDIS_URL,
      uri,
      directory,
      name: 'backup-test-' + randomUUID(),
    });
    assert.equal((await service.queue.getJobSchedulers()).length, 1);
    await service.queue.removeJobScheduler('nightly');
    const completed = once(service.worker, 'completed', { signal: AbortSignal.timeout(25000) });
    await service.queue.add('backup', {}, { removeOnComplete: true });
    const [, result] = await completed;
    const file = path.join(directory, result.archive);
    const bytes = (await fs.stat(file)).size;
    t.diagnostic(issues.length + ' native issues, 997 imported, 150 staged rows, compressed archive bytes ' + bytes);
    assert(bytes > 8 * 1024 * 1024);
    await promisify(execFile)('mongorestore', [
      '--uri=' + repl.getUri(),
      '--gzip',
      '--archive=' + file,
      '--maintainInsertionOrder',
      '--nsFrom=devlog_test.*',
      '--nsTo=devlog_restore_large.*',
    ]);
    const target = mongoose.connection.client.db('devlog_restore_large');
    for (const name of [...ledger, ...engineering, 'notifications', 'sprints', 'sprintfacts', 'releases']) {
      const records = (database) => database.collection(name).find().sort({ _id: 1 }).toArray();
      assert.deepEqual(await records(target), await records(db));
    }
    const active = { state: { $in: ['queued', 'processing'] } };
    const pause = await target.collection('importjobs').updateMany(active, { $set: { state: 'paused' } });
    assert.equal(pause.modifiedCount, 1);
    assert.equal(await db.collection('importjobs').countDocuments(active), 1);
    const { isolateDump } = require('../services/recoverEngineering');
    await assert.rejects(isolateDump(db), /Isolated restore required/);
    await isolateDump(target);
    assert.equal(await db.collection('engineeringconnections').countDocuments({ active: true }), 1);
    assert.equal(await target.collection('engineeringconnections').countDocuments({ active: true }), 0);
    assert.equal(await target.collection('engineeringconnections').countDocuments({ 'rules.enabled': true }), 0);
    assert.equal(await target.collection('engineeringdeliveries').countDocuments({ state: 'done' }), 1);
    assert.equal(await target.collection('engineeringdeliveries').countDocuments({ state: 'ignored' }), 1);
    assert((await target.collection('pulllinks').indexes()).some(i => i.unique && i.key.repoId && i.key.issue));
    await expireInvitations(target, invite);
    const original = await db.collection('projects').findOne({ _id: project._id });
    assert.equal(original.invitations[0].expiresAt.toISOString(), invite.expiresAt);
    const restoredUri = repl.getUri('devlog_restore_large');
    await mongoose.disconnect();
    await mongoose.connect(restoredUri);
    assert.deepEqual(await counts(), expected);
    const restored = mongoose.connection.db;
    assert((await restored.collection('importjobs').indexes()).some((i) => i.unique && i.key.project));
    assert((await restored.collection('importrows').indexes()).some((i) => i.unique && i.key.job && i.key.number));
    assert((await restored.collection('importrows').indexes()).some((i) =>
      i.unique && i.key.project && i.key.site && i.key.projectKey && i.key.sourceId));
    assert((await restored.collection('reviews').indexes()).some((i) =>
      i.unique && i.key.issue && i.key.reviewer && i.partialFilterExpression.status === 'open'));
    assert((await restored.collection('comments').indexes()).some((i) => i.unique && i.key.issue && i.key.position));
    assert((await restored.collection('savedviews').indexes()).some((i) =>
      i.unique && i.key.project && i.key.owner && i.key.name));
    assert((await restored.collection('issues').indexes()).some((i) => i.key.project && i.key.blockedBy));
    const round = detail.reviews.find((row) => row.status === 'open');
    const event = await restored.collection('activities').findOne({ review: new mongoose.Types.ObjectId(round._id) });
    assert(event.issue.equals(issues[0]._id) && event.project.equals(project._id));
    const moves = await restored.collection('activities').find({ kind: 'issue.moved' }).sort({ revision: 1 }).toArray();
    assert.deepEqual(moves.map((move) => [move.previousCategory, move.category]), [
      [undefined, undefined], ['backlog', 'review'],
    ]);
    assert.equal((await restored.collection('issues').findOne({ _id: issues.at(-1)._id })).description,
      issues.at(-1).description);

    Object.assign(process.env, { JWT_SECRET: randomUUID(), MONGO_URI: restoredUri });
    await initialize();
    restoredApp = await require('../app').createApp({ redisUrl: null, processImports: false });
    const api = await signIn(restoredApp, credentials);
    const member = await signIn(restoredApp, reviewerLogin);
    const outsider = await signIn(restoredApp, guestLogin);
    assert.equal((await outsider.get('/api/inbox').expect(200)).body.unread, 0);
    assert((await member.get('/api/inbox').expect(200)).body.items.some(n => n.kind === 'review.requested'));
    assert.deepEqual((await outsider.get('/api/projects/invitations').expect(200)).body, []);
    await outsider.post('/api/projects/invitations/' + invite._id + '/respond')
      .send({ action: 'accept' }).expect(410);
    await outsider.get(card).expect(404);
    const projectId = project.id;
    const { body: board } = await api.get('/api/issues').query({ projectId }).expect(200);
    assert.deepEqual(board.counts, { backlog: issues.length - 1, [lane.id]: 1 });
    assert.equal(board.items[0].issueId, 'DL-876');
    assert.equal(board.items[0].assignee._id, reviewer.id);
    const { body: next } = await api.get('/api/issues').query({ projectId, cursor: board.next }).expect(200);
    assert.equal(next.items[0].issueId, issues[60].issueId);

    const { body: projectData } = await member.get(projectPath).expect(200);
    assert.deepEqual(projectData.workflow[1], lane);
    const views = async (actor) => (await actor.get(projectPath + '/views').expect(200)).body.views;
    const visible = await views(member);
    assert.deepEqual(visible.map((view) => view._id), [shared._id]);
    assert.equal(visible[0].pinned, true);
    assert.equal((await views(api)).length, 2);
    const { body: filtered } = await member.post('/api/issues/query/board')
      .send({ projectId, ...visible[0].query }).expect(200);
    assert.deepEqual(filtered.items.map((item) => item.issueId), [issues.at(-1).issueId]);
    assert.equal(filtered.items[0].category, 'review');

    // The first page includes links, both review rounds, exact IDs and timestamps.
    assert.deepEqual((await api.get(card).expect(200)).body, detail);
    assert.equal(detail.relations.parent.issueId, issues[1].issueId);
    assert.equal(detail.relations.blockedBy[0].issueId, issues.at(-1).issueId);
    assert.equal(detail.commentCount, 21);
    const { body: previous } = await member.get(card + '/comments')
      .query({ before: detail.olderComments }).expect(200);
    assert.deepEqual(previous.comments.map((row) => row._id), [String(issues[0].comments[0]._id)]);
    const { body: mentions } = await member.get('/api/issues/mentions').expect(200);
    assert.deepEqual(mentions.items.map((row) => row._id), [detail.comments.at(-1)._id]);
    const { body: replay } = await api.post(card + '/comments').set('Idempotency-Key', key).send(message).expect(200);
    assert.deepEqual(replay, detail);
    const { body: reviewed } = await member.post(card + '/reviews/' + round._id)
      .send({ action: 'approve', expectedVersion: detail.__v }).expect(200);
    assert.deepEqual(reviewed.reviews.map((r) => r.status).sort(), ['approved', 'changes']);
    assert.equal(reviewed.reviews.find((r) => r._id === round._id).reviewedVersion, detail.contentVersion);
    const handoff = async () => (await api.get(projectPath + '/handoff').expect(200)).body;
    assert.equal((await handoff()).blockers[0].issue._id, detail._id);
    await member.post(blocker + '/move').send({ status: 'done', expectedRevision: reviewed.projectRevision }).expect(200);
    const resolved = await handoff();
    assert.deepEqual(resolved.blockers, []);
    assert.equal(resolved.completed[0].issueId, issues.at(-1).issueId);
    assert.ok((await api.get(card).expect(200)).body.blockedMs > 0);
    const { body: reply } = await member.post(card + '/comments').send({ text: 'Fixed' }).expect(200);
    assert.equal(reply.commentCount, 22);
    assert.equal(reply.comments.at(-1).position, 21);
    assert((await restored.collection('sprints').indexes()).some(i =>
      i.unique && i.key.project && i.partialFilterExpression.state === 'active'));
    const reportPath = projectPath + '/sprints/' + sprint + '/report';
    const originalScope = (await member.get(reportPath).expect(200)).body;
    assert.equal(originalScope.totals.committed, 1);
    assert.equal(originalScope.rows[0].points, 3);
    const linked = await restored.collection('issues').findOne({ _id: issues[10]._id });
    assert.equal(String(linked.release), release);
    await api.post(projectPath + '/planning').send({ action: 'close', sprint, destination: null,
      expectedRevision: originalScope.projectRevision }).expect(200);
    assert.equal((await member.get(reportPath).expect(200)).body.totals.carryover, 1);
    const resumed = await checkTransfers(api, outsider, counts, migration);
    const { body: created } = await api.post('/api/issues').send({ projectId, title: 'After restore' }).expect(201);
    assert.equal(created.issueId, 'DL-' + (876 + issues.length + migration.receipt.totals.imported + resumed));
  }
);
