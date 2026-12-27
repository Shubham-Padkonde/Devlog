const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const mongoose = require('mongoose');
const request = require('supertest');
const { initialize } = require('../services/db');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Comment = require('../models/Comment');
const { addBytes, csvWarning } = require('../services/exportLimits');
const { parseJira } = require('../services/jira');
const { runBatch } = require('../services/importWorker');
const { send } = require('../scripts/import-fixture');

let replica, app, api, owner;
before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
    CLIENT_URL: 'http://localhost:5173', MONGO_URI: replica.getUri('devlog_csv'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  app = await require('../app').createApp({ redisUrl: '', processImports: false });
  api = request.agent(app.app).set('X-DevLog', '1');
  const { body } = await api.post('/api/auth/register')
    .send({ name: 'Casey', email: 'casey@example.test', password: randomUUID() }).expect(201);
  owner = new mongoose.Types.ObjectId(body.user._id);
}, { timeout: 90000 });
after(async () => {
  await app?.close();
  await mongoose.disconnect();
  await replica?.stop();
});

const board = name => Project.create({ name, createdBy: owner, members: [owner] });
const download = project => api.get('/api/projects/' + project.id + '/export?format=csv');
const parse = text => parseJira(Readable.from([Buffer.from(text)]));

test('mixed CSV keeps historical aliases and account IDs independent of relationship keys and local names', async () => {
  const project = await board('Mixed');
  const base = { project: project.id, reporter: owner };
  const epic = await Issue.create({ ...base, title: 'Epic', issueId: 'DL-400', type: 'Epic', originalKey: 'OPS-81' });
  const blocker = await Issue.create({ ...base, title: 'Blocker', issueId: 'DL-402', originalKey: 'DL-401',
    sourceAssignee: 'Alex Singh', sourceAssigneeId: 'account:alpha', sourceReporter: 'Alex Singh',
    sourceReporterId: 'account:beta', assignee: owner, reporterMapped: true });
  await Issue.create({ ...base, title: 'Native', issueId: 'DL-401', parent: epic.id, blockedBy: [blocker.id] });
  const { text: csv } = await download(project).expect(200);
  const options = { name: 'Restored', site: 'mixed.example.test' };
  const { body: preview } = await send(api, 'preview', options, csv).expect(200);
  assert.equal(preview.totals.ready, 3);
  const { body: job } = await send(api, 'confirm', { ...options, token: preview.token }, csv).expect(202);
  await runBatch(job._id);
  await runBatch(job._id);
  const cards = await Issue.find({ project: job.project }).lean();
  assert.equal(cards.length, 3);
  const native = cards.find(issue => issue.title === 'Native');
  const restored = cards.find(issue => issue.title === 'Blocker');
  assert(!native.originalKey);
  assert.equal(restored.originalKey, 'DL-401');
  assert.equal(restored.sourceAssignee, 'Alex Singh');
  assert.equal(restored.sourceReporter, 'Alex Singh');
  assert.equal(restored.sourceAssigneeId, 'account:alpha');
  assert.equal(restored.sourceReporterId, 'account:beta');
  assert.equal(restored.assignee, null);
  assert.equal(String(native.blockedBy[0]), String(restored._id));
  assert.equal(cards.find(issue => issue._id.equals(native.parent)).originalKey, 'OPS-81');
});

test('100 comments and 128 columns round-trip, 129 columns fail, 101 comments require explicit consent', async () => {
  const project = await board('Boundary');
  const labels = Array.from({ length: 11 }, (_, n) => 'Label ' + n);
  const issue = await Issue.create({
    project: project.id, issueId: 'DL-900', title: 'Discussion', reporter: owner,
    labels, commentCount: 100, description: 'One, "two"\r\nThree\nनमस्ते',
  });
  const notes = Array.from({ length: 101 }, (_, position) => ({
    project: project.id, issue: issue.id, position, user: owner, text: 'Note "' + position + '"\r\nFollow up',
  }));
  await Comment.insertMany(notes.slice(0, 100));
  const { text } = await download(project).expect(200);
  const { rows, headers } = await parse(text);
  assert.equal(headers.length, 128);
  assert.equal(rows[0].data.description, issue.description);
  assert.deepEqual(rows[0].data.comments.map(c => c.text), notes.slice(0, 100).map(c => c.text));
  await Comment.create(notes[100]);
  await Issue.updateOne({ _id: issue._id }, { $set: { commentCount: 101 } });
  const tooWide = await download(project).expect(413);
  assert.match(tooWide.body.message, /128 CSV columns/);
  assert.equal(tooWide.headers['content-disposition'], undefined);
  await Issue.updateOne({ _id: issue._id }, { $set: { labels: labels.slice(1) } });
  const warning = await download(project).expect(422);
  assert.match(warning.body.message, /100 comments/);
  assert.equal(warning.headers['content-disposition'], undefined);
  assert.doesNotMatch(warning.text, /Follow up/);
  await Issue.updateOne({ _id: issue._id }, { $set: { title: 'Changed' } });
  const changed = await download(project).set('X-DevLog-Accept-CSV', warning.body.digest).expect(422);
  assert.notEqual(changed.body.digest, warning.body.digest);
  const accepted = await download(project).set('X-DevLog-Accept-CSV', changed.body.digest).expect(200);
  assert.equal(accepted.text.match(/Follow up/g).length, 101);
  await assert.rejects(parse(accepted.text), /100 comments/);
});

test('CSV export accepts exactly 8 MiB in UTF-8, then warns at the next byte', { timeout: 90000 }, async () => {
  const project = await board('Large');
  const issues = Array.from({ length: 500 }, (_, n) => ({
    _id: new mongoose.Types.ObjectId(), issueId: 'DL-' + (7000 + n), title: 'Draft', project: project._id,
    reporter: owner, status: 'backlog', description: '',
  }));
  await Issue.collection.insertMany(issues);
  const seed = await download(project).expect(200);
  const limit = 8 * 1024 * 1024;
  let remaining = limit - Buffer.byteLength(seed.text);
  const updates = issues.map(({ _id }) => {
    const n = Math.min(Math.floor(remaining / 3), 6000);
    const description = 'न'.repeat(n) + 'x'.repeat(Math.min(6000 - n, remaining % 3));
    remaining -= Buffer.byteLength(description);
    return { updateOne: { filter: { _id }, update: { $set: { description } } } };
  });
  assert.equal(remaining, 0);
  await Issue.collection.bulkWrite(updates);
  const csv = await download(project).expect(200);
  assert.equal(Buffer.byteLength(csv.text), limit);
  assert.equal((await parse(csv.text)).rows.length, issues.length);
  await Issue.collection.updateOne({ _id: issues[0]._id }, { $set: { title: 'Draft!' } });
  const warning = await download(project).expect(422);
  assert.match(warning.body.message, /8 MiB/);
  assert.equal(warning.headers['content-disposition'], undefined);
});

test('64 MiB hard cap counts bytes, and restricted or omitted data triggers a warning', async () => {
  const limit = 64 * 1024 * 1024;
  assert.equal(addBytes(limit - 3, 'न'), limit);
  assert.throws(() => addBytes(limit - 2, 'न'), /64 MiB/);
  const input = 'Issue key,Summary,Comment\nA-1,Task,';
  const totals = { comments: 1, links: 0 };
  assert.match(await csvWarning(Buffer.from(input + '[private]'), totals), /excluded/);
  assert.match(await csvWarning(Buffer.from(input + 'a'.repeat(6001)), totals), /omitted/);
});
