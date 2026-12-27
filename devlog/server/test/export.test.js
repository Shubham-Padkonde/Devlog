const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const mongoose = require('mongoose');
const request = require('supertest');
const { initialize } = require('../services/db');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Comment = require('../models/Comment');
const SavedView = require('../models/SavedView');
const { runBatch } = require('../services/importWorker');

let replica, app, owner, member, viewer, outsider;
async function account(name) {
  const api = request.agent(app.app).set('X-DevLog', '1');
  const { body } = await api.post('/api/auth/register')
    .send({ name, email: name + '@example.test', password: randomUUID() }).expect(201);
  return { api, id: body.user._id };
}
before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
    CLIENT_URL: 'http://localhost:5173', MONGO_URI: replica.getUri('devlog_export'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  app = await require('../app').createApp({ redisUrl: '', processImports: false });
  owner = await account('Priya');
  member = await account('Alex');
  viewer = await account('Sam');
  outsider = await account('Kai');
}, { timeout: 90000 });
after(async () => {
  await app?.close();
  await mongoose.disconnect();
  await replica?.stop();
});

const url = (project) => '/api/projects/' + project + '/export';
const download = (actor, id, format) => actor.api.get(url(id)).query({ format });

test('only the current owner can export, with no private settings, email, credentials or cross-project references', async () => {
  const project = await Project.create({
    name: 'Launch', members: [owner.id, member.id, viewer.id], createdBy: owner.id,
    viewers: [viewer.id], mutedMentions: [member.id], seenBy: { [member.id]: { revision: 1, sequence: 0 } },
    invitations: [{ recipient: outsider.id, role: 'member', createdAt: new Date(), expiresAt: new Date(Date.now() + 60000) }],
  });
  const other = await Project.create({ name: 'Other board', members: [owner.id], createdBy: owner.id });
  await SavedView.create({ project: project.id, owner: member.id, name: 'Private search',
    shared: false, mode: 'board', query: { q: 'Personal query' } });
  const foreign = await Issue.create({ project: other.id, title: 'Secret elsewhere', issueId: 'DL-996', reporter: owner.id });
  const issue = await Issue.create({ project: project.id, title: 'Test export', issueId: 'DL-997',
    reporter: owner.id, assignee: member.id, label: 'Backend' });
  await request(app.app).get(url(project.id)).query({ format: 'json' }).expect(401);
  await download(member, project.id, 'json').expect(403);
  await download(viewer, project.id, 'csv').expect(403);
  await download(outsider, project.id, 'csv').expect(404);
  await download(owner, project.id, 'html').expect(400);
  const file = await download(owner, project.id, 'json').expect(200);
  assert.match(file.headers['content-disposition'], /^attachment;.*\.json"/);
  assert.match(file.headers['cache-control'], /no-store/);
  assert.doesNotMatch(file.text, /@example.test|password|sessionVersion|token|seenBy|mutedMentions|invitations|Private search|Personal query|Secret elsewhere/i);
  assert.deepEqual(file.body.issues[0].labels, ['Backend']);
  assert.equal(file.body.issues[0].assignee, 'Alex');
  await Issue.updateOne({ _id: issue._id }, { $set: { blockedBy: [foreign._id] } });
  const error = await download(owner, project.id, 'csv').expect(409);
  assert.doesNotMatch(error.text, /Secret elsewhere|DL-996/);
});

test('owner CSV round trip preserves formulas as text, multiline content, labels, both discussions and links', async () => {
  const project = await Project.create({
    name: 'Payments', members: [owner.id, member.id], createdBy: owner.id,
    labels: ['+Launch', 'API, v2'],
  });
  const base = { project: project.id, reporter: owner.id };
  const parent = await Issue.create({ ...base, title: 'Parent', issueId: 'DL-800', originalKey: 'OPS-1',
    comments: [{ user: member.id, text: '@ordinary text' }] });
  const blocker = await Issue.create({ ...base, title: '-Fix retries', issueId: 'DL-801', originalKey: 'OPS-2' });
  const issue = await Issue.create({
    ...base, issueId: 'DL-802', originalKey: 'OPS-3', title: '=SUM(1,2)',
    type: 'Story', priority: 'high', description: '@launch "tomorrow"\nहिन्दी, café', status: 'review',
    due: '2027-03-17', parent: parent.id, blockedBy: [blocker.id], blockedSince: new Date(),
    sourceReporter: 'Operator', reporterMapped: false, sourceCreated: '2021-01-01T02:03:04.000Z',
    labels: ['+Launch', 'API, v2'], commentCount: 2,
  });
  await Comment.insertMany([
    { project: project.id, issue: issue.id, position: 0, user: owner.id, imported: true, sourceAuthor: 'Alex; Q',
      text: 'One; two\n✓', createdAt: new Date('2021-02-01T02:03:04Z') },
    { project: project.id, issue: issue.id, position: 1, user: member.id, text: '=2+2', mentions: [owner.id] },
  ]);
  const { body: json } = await download(owner, project.id, 'json').expect(200);
  const exported = json.issues.find((card) => card.issueId === issue.issueId);
  assert.equal(exported.parent, 'DL-800');
  assert.deepEqual(exported.blockedBy, ['DL-801']);
  assert.equal(exported.reporter, null);
  assert.equal(exported.sourceReporter, 'Operator');
  assert.equal(exported.comments[0].author, 'Alex; Q');
  assert.deepEqual(exported.comments[1].mentions, ['Priya']);
  const { text: csv, headers } = await download(owner, project.id, 'csv').expect(200);
  assert.match(headers['content-disposition'], /^attachment;.*\.csv"/);
  assert.match(headers['content-type'], /^text\/csv/);
  assert.match(csv, /"Labels","Labels","Comment","Comment"/);
  for (const value of ['=SUM(1,2)', '-Fix retries', '@launch', '+Launch']) {
    assert.ok(csv.includes('"' + "'" + value));
  }

  const send = (action, options) => owner.api.post('/api/imports/' + action)
    .set('Content-Type', 'application/vnd.devlog.csv')
    .send(Buffer.from(JSON.stringify(options) + '\n' + csv));
  const options = { name: 'Rehearsal', site: 'rehearsal.example.test' };
  const { body: preview } = await send('preview', options).expect(200);
  assert.equal(preview.totals.ready, 3);
  const { body: job } = await send('confirm', { ...options, token: preview.token }).expect(202);
  assert.notEqual(job.project, project.id);
  await runBatch(job._id);
  await runBatch(job._id);
  const { body: receipt } = await owner.api.get('/api/imports/' + job._id).expect(200);
  assert.equal(receipt.state, 'completed');
  assert.equal(receipt.totals.imported, 3);
  const byKey = new Map(receipt.rows.map((row) => [row.key, row]));
  const get = async (key) => (await owner.api.get('/api/issues/' + byKey.get(key).issue).expect(200)).body;
  const restored = await get('OPS-3');
  assert.equal(restored.project, job.project);
  for (const field of ['title', 'description', 'type', 'priority', 'labels', 'due', 'sourceCreated', 'sourceReporter']) {
    assert.deepEqual(restored[field], exported[field], field);
  }
  assert.equal(restored.relations.parent.issueId, byKey.get('OPS-1').issueId);
  assert.equal(restored.relations.blockedBy[0].issueId, byKey.get('OPS-2').issueId);
  assert.deepEqual(restored.comments.map((item) => [item.sourceAuthor, item.text]), [['Alex; Q', 'One; two\n✓'], ['Alex', '=2+2']]);
  assert.equal(restored.comments[0].createdAt, exported.comments[0].createdAt);
  assert.equal((await get('OPS-1')).comments[0].text, '@ordinary text');
  assert.equal((await get('OPS-2')).title, blocker.title);
  await member.api.get('/api/issues/' + restored._id).expect(404);
});

test('wide discussions fail CSV explicitly while JSON retains every comment', async () => {
  const project = await Project.create({ name: 'Support', createdBy: owner.id, members: [owner.id] });
  const issue = await Issue.create({
    project: project.id, issueId: 'DL-900', title: 'Long thread', reporter: owner.id, commentCount: 120,
  });
  await Comment.insertMany(Array.from({ length: 120 }, (_, position) => ({
    project: project.id, issue: issue.id, position, user: owner.id, text: 'Response ' + position,
  })));
  await download(owner, project.id, 'csv').expect(413);
  const { body } = await download(owner, project.id, 'json').expect(200);
  assert.deepEqual(body.issues[0].comments.map((row) => row.text), Array.from({ length: 120 }, (_, n) => 'Response ' + n));
});
