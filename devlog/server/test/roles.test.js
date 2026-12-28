const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const http = require('supertest');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Activity = require('../models/Activity');
const Review = require('../models/Review');
const { initialize } = require('../services/db');

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.JWT_SECRET = randomUUID();
const { createApp } = require('../app');
let repl, app, api, owner, member, viewer, outsider;
async function account(name) {
  const result = await api.post('/api/auth/register').set('X-DevLog', '1')
    .send({ name, password: randomUUID(), email: name + '@example.test' }).expect(201);
  return { ...result.body.user, cookie: result.headers['set-cookie'][0].split(';')[0] };
}
function request(user, method, route, data) {
  const r = api[method]('/api/' + route).set('Cookie', user.cookie).set('X-DevLog', '1');
  return data ? r.send(data) : r;
}
const get = async (user, route) => (await request(user, 'get', route).expect(200)).body;
const post = (user, route, body) => request(user, 'post', route, body);
const project = async () => (await post(owner, 'projects', { name: 'Team' }).expect(201)).body;
const invite = (p, user, role = 'member') =>
  post(owner, 'projects/' + p._id + '/invitations', { userId: user._id, role });
const respond = (user, invitation, action = 'accept') =>
  post(user, 'projects/invitations/' + invitation._id + '/respond', { action });
async function join(p, user, role) {
  const invitation = (await invite(p, user, role).expect(201)).body;
  return (await respond(user, invitation).expect(200)).body;
}

before(async () => {
  repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  process.env.MONGO_URI = repl.getUri('devlog_roles');
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  app = await createApp({ redisUrl: '' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  api = http(app.server);
  owner = await account('Priya');
  member = await account('Alex');
  viewer = await account('Kai');
  outsider = await account('Rosa');
});
after(async () => {
  await app?.close();
  await mongoose.disconnect();
  await repl?.stop();
});

test('invitations are private, account-bound and idempotent, with no access before consent', async () => {
  const p = await project();
  const path = 'projects/' + p._id;
  await post(owner, path + '/members', { userId: member._id }).expect(410);
  await invite(p, member, 'owner').expect(400);
  await invite(p, owner).expect(409);
  const key = randomUUID();
  const send = () => invite(p, member).set('Idempotency-Key', key).expect(201);
  const pending = (await send()).body;
  assert.deepEqual((await send()).body, pending);
  await invite(p, member).expect(409);
  const other = (await invite(p, viewer, 'viewer').expect(201)).body;
  assert.equal((await get(owner, path + '/invitations')).length, 2);
  assert.deepEqual(await get(member, 'projects/invitations'), [{
    _id: pending._id, expiresAt: pending.expiresAt, projectName: p.name, role: 'member', invitedBy: owner.name,
  }]);
  assert.deepEqual(await get(outsider, 'projects/invitations'), []);
  assert.deepEqual(await get(member, 'projects'), []);
  await request(member, 'get', path).expect(404);
  await respond(member, other).expect(404);
  await respond(outsider, pending).expect(404);
  const acceptKey = randomUUID();
  const accept = () => respond(member, pending).set('Idempotency-Key', acceptKey).expect(200);
  const accepted = (await accept()).body;
  assert.deepEqual((await accept()).body, accepted);
  assert.deepEqual(accepted.members.map((u) => u._id), [owner._id, member._id]);
  assert.equal(await Activity.countDocuments({ project: p._id, kind: 'member.added' }), 1);
  for (const source of [accepted, await get(member, path), await get(member, 'dashboard')]) {
    assert.doesNotMatch(JSON.stringify(source), /invitations|mutedMentions|seenBy|@example.test/);
    assert(!JSON.stringify(source).includes(viewer._id));
  }
  await request(member, 'get', path + '/invitations').expect(403);
  await request(member, 'delete', path + '/invitations/' + other._id).expect(403);
  await respond(viewer, other, 'decline').expect(204);
  await respond(viewer, other).expect(404);
  await request(viewer, 'get', path).expect(404);
  assert.deepEqual(await get(owner, path + '/invitations'), []);
});

test('expired and revoked invitations never grant access, even during simultaneous acceptance', async () => {
  const p = await project();
  const path = 'projects/' + p._id;
  const send = async () => (await invite(p, outsider).expect(201)).body;
  const cancel = (i) => request(owner, 'delete', path + '/invitations/' + i._id);
  const expired = await send();
  assert.equal(Date.parse(expired.expiresAt) - Date.parse(expired.createdAt), 7 * 86400000);
  await Project.updateOne({ _id: p._id, 'invitations._id': expired._id },
    { $set: { 'invitations.$.expiresAt': new Date(0) } });
  assert.deepEqual(await get(outsider, 'projects/invitations'), []);
  assert.deepEqual(await get(owner, path + '/invitations'), []);
  await respond(outsider, expired).expect(410);
  const revoked = await send();
  await cancel(revoked).expect(204);
  await respond(outsider, revoked).expect(404);
  await request(outsider, 'get', path).expect(404);
  const current = await send();
  const [accept, revoke] = await Promise.all([respond(outsider, current), cancel(current)]);
  assert.deepEqual([accept.status, revoke.status], accept.status === 200 ? [200, 404] : [404, 204]);
  assert.deepEqual(await get(outsider, 'projects/invitations'), []);
  assert.equal((await Project.findById(p._id)).members.includes(outsider._id), accept.status === 200);
  assert.equal(await Activity.countDocuments({ project: p._id, kind: 'member.added' }), +(accept.status === 200));
});

test('viewers can read and acknowledge, but cannot write, receive work, or promote themselves', async () => {
  const p = await project();
  const path = 'projects/' + p._id;
  await join(p, viewer, 'viewer');
  await join(p, member);
  const input = { projectId: p._id, title: 'Title alone' };
  const card = (await post(member, 'issues', input).expect(201)).body;
  const issue = 'issues/' + card._id;
  const version = { expectedVersion: card.__v };
  const revision = { expectedRevision: card.projectRevision };
  assert.equal((await get(viewer, issue)).title, input.title);
  const event = await Activity.findOne({ project: p._id, kind: 'issue.created' });
  await post(viewer, path + '/seen', { eventId: event.id }).expect(204);
  assert(!(await get(viewer, 'today')).updates.some((entry) => entry.project._id === p._id));
  await post(member, 'issues', { ...input, assignee: viewer._id }).expect(400);
  await request(owner, 'put', issue, { ...version, assignee: viewer._id }).expect(400);
  await post(owner, issue + '/reviews', { ...version, reviewer: viewer._id }).expect(400);
  await post(viewer, 'issues', input).expect(403);
  await post(viewer, issue + '/move', { ...revision, status: 'done' }).expect(403);
  await request(viewer, 'put', issue, { ...version, title: 'No' }).expect(403);
  await post(viewer, issue + '/comments', { text: 'No' }).expect(403);
  await post(viewer, issue + '/reviews', { ...version, reviewer: owner._id }).expect(403);
  for (const user of [member, viewer]) {
    await request(user, 'delete', issue, version).expect(403);
    await request(user, 'put', path, { ...revision, name: 'No' }).expect(403);
    await request(user, 'delete', path, revision).expect(403);
    await post(user, path + '/invitations', { userId: outsider._id }).expect(403);
    await request(user, 'put', path + '/members/' + viewer._id, { ...revision, role: 'member' }).expect(403);
    await request(user, 'delete', path + '/members/' + owner._id).expect(403);
  }
  assert.equal((await get(owner, path)).revision, card.projectRevision);
});

test('downgrading releases assignments and both review directions, with stale and owner safeguards', async () => {
  const p = await project();
  const path = 'projects/' + p._id;
  const role = path + '/members/' + member._id;
  await join(p, member);
  const card = (await post(owner, 'issues', {
    projectId: p._id, title: 'In flight', assignee: member._id,
  }).expect(201)).body;
  const issue = 'issues/' + card._id;
  for (const [actor, reviewer] of [[owner, member], [member, owner]]) {
    await post(actor, issue + '/reviews', { reviewer: reviewer._id, expectedVersion: card.__v }).expect(201);
  }
  const expectedRevision = (await get(owner, path)).revision;
  const downgrade = { expectedRevision, role: 'viewer' };
  await request(owner, 'put', path + '/members/' + owner._id, downgrade).expect(409);
  await request(owner, 'put', role, { ...downgrade, expectedRevision: card.projectRevision }).expect(409);
  const changed = (await request(owner, 'put', role, downgrade).expect(200)).body;
  assert.deepEqual(changed.viewers, [member._id]);
  const current = await get(member, issue);
  assert.equal(current.assignee, null);
  assert.equal(current.contentVersion, card.contentVersion + 1);
  assert.equal(current.__v, card.__v + 1);
  assert.equal(await Review.countDocuments({ project: p._id, status: 'cancelled' }), 2);
  assert.equal(await Activity.countDocuments({ project: p._id, kind: 'member.role', role: 'viewer' }), 1);
  await post(member, issue + '/comments', { text: 'No' }).expect(403);
  const promoted = (await request(owner, 'put', role, {
    role: 'member', expectedRevision: changed.revision,
  }).expect(200)).body;
  assert.deepEqual(promoted.viewers, []);
  await post(member, 'issues', { title: 'Back', projectId: p._id }).expect(201);
  await Project.updateOne({ _id: p._id }, { $addToSet: { mutedMentions: member._id } });
  await request(owner, 'delete', role, { expectedRevision: promoted.revision }).expect(409);
  await request(owner, 'delete', role).expect(200);
  const stored = await Project.findById(p._id).select('+mutedMentions +seenBy');
  assert(!stored.seenBy?.has(member._id));
  assert(!stored.mutedMentions.includes(member._id));
  await request(member, 'get', issue).expect(404);
});

test('the private sample uses real issues, survives retry once, and can be removed completely', async () => {
  const key = randomUUID();
  const sample = () => post(owner, 'projects/sample', {}).set('Idempotency-Key', key).expect(201);
  const p = (await sample()).body;
  assert.deepEqual((await sample()).body, p);
  assert.equal(p.sample, true);
  assert.deepEqual(p.members.map((m) => m._id), [owner._id]);
  const cards = await Issue.find({ project: p._id });
  assert.equal(cards.length, 4);
  assert.deepEqual(cards.map((c) => c.status).sort(), ['backlog', 'done', 'in-progress', 'review']);
  assert.equal(new Set(cards.map((c) => c.issueId)).size, 4);
  await invite(p, member).expect(403);
  await request(member, 'get', 'projects/' + p._id).expect(404);
  await request(owner, 'delete', 'projects/' + p._id, { expectedRevision: p.revision }).expect(204);
  assert.equal(await Issue.countDocuments({ project: p._id }), 0);
  assert.equal(await Activity.countDocuments({ project: p._id }), 0);
});
