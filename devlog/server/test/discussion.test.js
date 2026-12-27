const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const mongoose = require('mongoose');
const { ObjectId } = mongoose.Types;
const http = require('supertest');
const { initialize } = require('../services/db');
const { snapshot, readDaily } = require('../services/snapshots');
const { restore } = require('../restore-snapshot');
const { migrate } = require('../services/discussion');
const { run } = require('../migrate-discussions');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Comment = require('../models/Comment');

let db, app, owner, member, viewer, outsider;
const inbox = '/api/issues/mentions';
async function account(name) {
  const api = http.agent(app.app).set('X-DevLog', '1');
  const { body } = await api.post('/api/auth/register')
    .send({ name, email: name + '@example.test', password: randomUUID() }).expect(201);
  return { api, id: body.user._id };
}
before(async () => {
  db = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
    CLIENT_URL: 'http://localhost:5173', MONGO_URI: db.getUri('devlog_discussion'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  app = await require('../app').createApp({ redisUrl: '' });
  owner = await account('Priya');
  member = await account('Alex');
  viewer = await account('Jan');
  outsider = await account('Kai');
}, { timeout: 90000 });
after(async () => {
  await app?.close();
  await mongoose.disconnect();
  await db?.stop();
});

async function thread(size) {
  const project = await Project.create({
    name: 'Checkout', createdBy: owner.id, members: [owner.id, member.id, viewer.id], viewers: [viewer.id],
  });
  const comments = Array.from({ length: size }, (_, i) => ({
    _id: new ObjectId(), user: new ObjectId(i % 2 ? owner.id : member.id),
    text: 'Original ' + i, createdAt: new Date(1700000000000 - i), updatedAt: new Date(1700000000000 + i),
  }));
  const issue = await Issue.create({
    project: project._id, title: 'Retry', issueId: randomUUID(), reporter: owner.id, comments,
  });
  const path = '/api/issues/' + issue.id;
  return { project, issue, path, messages: path + '/comments' };
}

test('migration preserves original IDs, authors, dates and order and can restart after rollback', async () => {
  const { issue, path, messages } = await thread(45);
  const page = async (before) => (await member.api.get(messages).query({ before }).expect(200)).body;
  const first = (await member.api.get(path).expect(200)).body;
  assert.equal(first.commentCount, 45);
  assert.equal(first.comments.length, 20);
  assert.deepEqual(await run(), { planned: 1, threads: 0, comments: 0 });
  await assert.rejects(mongoose.connection.transaction(async (session) => {
    await migrate(await Issue.findById(issue._id).session(session), session);
    throw Error('Interrupted');
  }), /Interrupted/);
  assert.equal((await Issue.findById(issue._id)).comments.length, 45);
  assert.equal(await Comment.countDocuments({ issue: issue._id }), 0);
  assert.deepEqual(await run({ apply: true }), { planned: 1, migrated: 1, threads: 1, comments: 45 });
  assert.deepEqual(await run({ apply: true }), { planned: 0, migrated: 0, threads: 1, comments: 45 });
  assert.deepEqual((await member.api.get(path).expect(200)).body, first);
  const stored = await Issue.findById(issue._id);
  assert.equal(stored.__v, issue.__v);
  assert.equal(stored.comments.length, 0);
  assert.equal(stored.updatedAt.getTime(), issue.updatedAt.getTime());

  await owner.api.post(messages).send({ text: 'Concurrent append' }).expect(200);
  const next = await page(first.olderComments);
  const last = await page(next.olderComments);
  assert.equal(last.olderComments, null);
  const all = [...last.comments, ...next.comments, ...first.comments];
  assert.deepEqual(all.map((c) => [c._id, c.user._id, c.text, c.createdAt, c.updatedAt]),
    issue.comments.map((c) => [c.id, String(c.user), c.text, c.createdAt.toISOString(), c.updatedAt.toISOString()]));
  assert.ok(all.every((c) => !c.user.email && !c.user.password));
  const wrong = await thread(1);
  await member.api.get(wrong.messages).query({ before: first.olderComments }).expect(404);
  await member.api.get(messages).query({ before: 'invalid' }).expect(400);
  await outsider.api.get(messages).query({ before: first.olderComments }).expect(404);
});

test('simultaneous appends cross the inline boundary once, keep full list totals and restore', async () => {
  const { project, issue, path, messages } = await thread(20);
  const key = randomUUID();
  const once = () => owner.api.post(messages).set('Idempotency-Key', key).send({ text: 'Retry' }).expect(200);
  await Promise.all([once(), once(), member.api.post(messages).send({ text: 'New reply' }).expect(200)]);
  const detail = (await owner.api.get(path).expect(200)).body;
  assert.equal(detail.commentCount, 22);
  assert.equal(detail.comments.length, 20);
  assert.equal(detail.contentVersion, 2);
  assert.deepEqual(detail.comments.slice(-2).map((c) => c.text).sort(), ['New reply', 'Retry']);
  const list = (await owner.api.get('/api/issues').query({ projectId: project.id }).expect(200)).body;
  assert.equal(list.items[0].commentCount, 22);
  assert.ok(!('comments' in list.items[0]));
  const source = mongoose.connection.db;
  const secret = randomBytes(32).toString('hex');
  const now = new Date();
  const expected = await snapshot(source, secret, now);
  const daily = await readDaily(source, secret, now.toISOString().slice(0, 10));
  const target = source.client.db('devlog_restore_discussion');
  assert.deepEqual(await restore(target, daily, secret), expected);
  const rows = await target.collection('comments').find({ issue: issue._id }).sort('position').toArray();
  assert.equal(rows.length, 22);
  assert.deepEqual(rows.slice(-20).map((c) => String(c._id)), detail.comments.map((c) => c._id));
  await owner.api.delete(path).send({ expectedVersion: detail.__v }).expect(204);
  assert.equal(await Comment.countDocuments({ issue: issue._id }), 0);
});

test('explicit mentions link to a single comment, respect private mute state and disappear on revocation', async () => {
  const { project, messages } = await thread(1);
  const mute = inbox + '/' + project.id;
  const body = { text: 'Private launch question', mentions: [member.id] };
  const read = async (account = member) => (await account.api.get(inbox).expect(200)).body;
  for (const mentions of [[outsider.id], [owner.id], [member.id, member.id]]) {
    await owner.api.post(messages).send({ ...body, mentions }).expect(400);
  }
  await viewer.api.post(messages).send(body).expect(403);
  await outsider.api.post(messages).send(body).expect(404);
  await outsider.api.put(mute).send({ muted: true }).expect(404);
  await owner.api.post(messages).send({ text: 'Plain @Alex' }).expect(200);
  assert.deepEqual((await read()).items, []);
  const sent = (await owner.api.post(messages).send(body).expect(200)).body;
  const id = sent.comments.at(-1)._id;
  assert.equal(sent.comments.length, 3);
  assert.deepEqual(sent.comments.at(-1).mentions, [member.id]);
  const page = await read();
  assert.deepEqual(page.items.map((item) => item._id), [id]);
  assert.ok(!JSON.stringify(page).includes(body.text));
  assert.deepEqual((await read(outsider)).items, []);
  assert.deepEqual((await read(viewer)).items, []);
  const focused = (await member.api.get(messages).query({ focus: id }).expect(200)).body;
  assert.deepEqual(focused.comments, [sent.comments.at(-1)]);
  await member.api.put(mute).send({ muted: true }).expect(204);
  assert.deepEqual((await read()).muted, [project.id]);
  assert.deepEqual((await read(owner)).muted, []);
  assert.ok(!('mutedMentions' in (await owner.api.get('/api/projects/' + project.id)).body));
  assert.deepEqual((await read()).items, []);
  await member.api.put(mute).send({ muted: false }).expect(204);
  assert.deepEqual((await read()).items, page.items);
  await owner.api.delete('/api/projects/' + project.id + '/members/' + member.id).expect(200);
  await member.api.get(messages).query({ focus: id }).expect(404);
  assert.deepEqual((await read()).items, []);
  await owner.api.post(messages).send(body).expect(400);
  const { revision } = await Project.findById(project._id);
  await owner.api.delete('/api/projects/' + project.id).send({ expectedRevision: revision }).expect(204);
  assert.equal(await Comment.countDocuments({ project: project._id }), 0);
});

test('mention cursors are private, stable on tied times and invalid after a mute', async () => {
  const { issue, project } = await thread(0);
  const createdAt = new Date();
  const mentions = Array.from({ length: 22 }, (_, position) => ({
    _id: new ObjectId(), project: project._id, issue: issue._id, user: owner.id,
    mentions: [viewer.id], text: 'Follow up ' + position, position, createdAt,
  }));
  await Comment.insertMany(mentions);
  await Issue.updateOne({ _id: issue._id }, { $set: { commentCount: mentions.length } });
  const first = (await viewer.api.get(inbox).expect(200)).body;
  assert.equal(first.items.length, 20);
  assert.ok(first.next);
  const next = { cursor: first.next };
  const tail = (await viewer.api.get(inbox).query(next).expect(200)).body;
  assert.equal(tail.next, null);
  assert.deepEqual([...first.items, ...tail.items].map((item) => item._id),
    mentions.toReversed().map((item) => String(item._id)));
  await member.api.get(inbox).query(next).expect(409);
  await viewer.api.put(inbox + '/' + project.id).send({ muted: true }).expect(204);
  await viewer.api.get(inbox).query(next).expect(409);
});
