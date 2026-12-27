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

test(
  'queued backup restores a usable indexed board and reviews above 8 MiB',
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
    await mongoose.connect(uri);
    const db = mongoose.connection.db;
    const { initialize, models } = require('../services/db');
    const User = require('../models/User');
    const Project = require('../models/Project');
    await initialize();
    const credentials = { email: 'priya@example.test', password: randomUUID() };
    const owner = await User.create({ name: 'Priya', ...credentials });
    const reviewer = await User.create({ name: 'Alex', email: 'alex@example.test', password: randomUUID() });
    const project = await Project.create({
      name: 'Recovery rehearsal', createdBy: owner._id, members: [owner._id, reviewer._id], revision: 1,
      historyStartedAt: new Date(),
    });
    // Keep writes paused throughout the dump. Random fictional descriptions
    // exercise an archive larger than the ceiling even after compression.
    const issues = Array.from({ length: 2048 }, (_, order) => ({
      _id: new mongoose.Types.ObjectId(), issueId: 'DL-' + (876 + order), title: 'Issue ' + order,
      description: randomBytes(4500).toString('base64'), status: 'backlog', priority: 'medium',
      project: project._id, reporter: owner._id, assignee: reviewer._id, order, __v: 0,
    }));
    await db.collection('issues').insertMany(issues);
    await db.collection('sequences').updateOne({ _id: 'DL' }, { $set: { counter: 875 + issues.length } });
    const review = await require('../models/Review').create({
      project: project._id, issue: issues[0]._id, requester: owner._id, reviewer: reviewer._id,
      status: 'open', requestedVersion: 0,
    });
    await require('../models/Activity').create({
      project: project._id, issue: issues[0]._id, actor: owner._id, subject: reviewer._id,
      review: review._id, kind: 'review.requested', at: new Date(), revision: 1, sequence: 0,
    });
    const counts = async () => Promise.all(models.map((model) => model.countDocuments()));
    const expected = await counts();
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
    t.diagnostic(issues.length + ' issues, compressed archive bytes ' + bytes);
    assert(bytes > 8 * 1024 * 1024);
    await promisify(execFile)('mongorestore', [
      '--uri=' + repl.getUri(),
      '--gzip',
      '--archive=' + file,
      '--maintainInsertionOrder',
      '--nsFrom=devlog_test.*',
      '--nsTo=restored.*',
    ]);
    assert.equal(
      (await mongoose.connection.client.db('restored').collection('issues').findOne()).issueId,
      'DL-876'
    );
    const restoredUri = repl.getUri('restored');
    await mongoose.disconnect();
    await mongoose.connect(restoredUri);
    assert.deepEqual(await counts(), expected);
    const restored = mongoose.connection.db;
    assert((await restored.collection('reviews').indexes()).some((i) =>
      i.unique && i.key.issue && i.key.reviewer && i.partialFilterExpression.status === 'open'));
    const event = await restored.collection('activities').findOne({ review: review._id });
    assert(event.issue.equals(issues[0]._id) && event.project.equals(project._id));
    assert.equal((await restored.collection('issues').findOne({ _id: issues.at(-1)._id })).description,
      issues.at(-1).description);

    Object.assign(process.env, {
      JWT_SECRET: randomUUID(), MONGO_URI: restoredUri, CLIENT_URL: 'http://127.0.0.1:3000',
    });
    await initialize();
    restoredApp = await require('../app').createApp({ redisUrl: null });
    const api = request.agent(restoredApp.app).set('X-DevLog', '1');
    await api.post('/api/auth/login').send(credentials).expect(200);
    const projectId = project.id;
    const { body: board } = await api.get('/api/issues').query({ projectId }).expect(200);
    assert.equal(board.counts.backlog, issues.length);
    assert.equal(board.items[0].issueId, 'DL-876');
    assert.equal(board.items[0].assignee._id, reviewer.id);
    const { body: next } = await api.get('/api/issues').query({ projectId, cursor: board.next }).expect(200);
    assert.equal(next.items[0].issueId, issues[60].issueId);
    const { body: created } = await api.post('/api/issues').send({ projectId, title: 'After restore' }).expect(201);
    assert.equal(created.issueId, 'DL-' + (876 + issues.length));
  }
);
