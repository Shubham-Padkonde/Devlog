const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const http = require('supertest');
const Activity = require('../models/Activity');
const Review = require('../models/Review');
const Project = require('../models/Project');
const { initialize } = require('../services/db');
const { snapshot, readDaily } = require('../services/snapshots');
const { restore } = require('../restore-snapshot');

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.JWT_SECRET = randomUUID();
const { createApp } = require('../app');
let repl, app, api, priya, alex, outsider, project, issue;
const password = randomUUID();

async function connect(database) {
  process.env.MONGO_URI = repl.getUri(database);
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
}
async function start() {
  app = await createApp({ redisUrl: '' });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  api = http(app.server);
}
async function account(name, existingEmail) {
  const credentials = { email: existingEmail || randomUUID() + '@devlog.test', password };
  const response = await api.post(existingEmail ? '/api/auth/login' : '/api/auth/register')
    .set('X-DevLog', '1')
    .send(existingEmail ? credentials : { ...credentials, name })
    .expect(existingEmail ? 200 : 201);
  return { ...response.body.user, cookie: response.headers['set-cookie'][0].split(';')[0] };
}
function request(user, method, path, body) {
  const req = api[method]('/api/' + path).set('Cookie', user.cookie).set('X-DevLog', '1');
  return body ? req.send(body) : req;
}
const get = async (user, path) => (await request(user, 'get', path).expect(200)).body;
const today = (user = alex) => get(user, 'today');
const post = (user, path, body) => request(user, 'post', path, body);
const ask = (user = priya, reviewer = alex) =>
  post(user, issue + '/reviews', { reviewer: reviewer._id, expectedVersion: 0 });
const respond = (user, id, action, expectedVersion = 0) =>
  post(user, issue + '/reviews/' + id, { action, expectedVersion });
const mark = (event) => post(alex, project + '/seen', { eventId: event._id }).expect(204);
const history = (id) => Activity.find({ project: id }).sort('revision sequence');

async function join() {
  const invite = (await post(priya, project + '/invitations', { userId: alex._id }).expect(201)).body;
  await post(alex, 'projects/invitations/' + invite._id + '/respond', { action: 'accept' }).expect(200);
  // Establish the same starting inbox as the review scenario, after admission.
  const admission = (await today(priya)).updates[0].events.at(-1);
  assert.equal(admission.kind, 'member.added');
  await post(priya, project + '/seen', { eventId: admission._id }).expect(204);
}

before(async () => {
  repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  await connect('devlog_handoff');
}, { timeout: 90000 });
beforeEach(async () => {
  await start();
  // Separate identities for each test also leave unrelated private projects in the database.
  priya = await account('Priya');
  alex = await account('Alex');
  outsider = await account('Kai');
  const board = (await post(priya, 'projects', { name: 'Atlas' }).expect(201)).body;
  project = 'projects/' + board._id;
  await join();
  const card = (await post(priya, 'issues', { title: 'Retry checkout', projectId: board._id }).expect(201)).body;
  issue = 'issues/' + card._id;
});
afterEach(async () => app?.close());
after(async () => {
  await mongoose.disconnect();
  await repl?.stop();
});

test('an aborted write leaves no comment, activity or revision, and concurrent retries commit once', async () => {
  const before = await get(priya, issue);
  const events = await history(before.project);
  assert.ok(events.some((e) => e.kind === 'member.added'));
  assert.ok(events.some((e) => e.kind === 'issue.created'));
  const key = randomUUID();
  const comment = () =>
    post(alex, issue + '/comments', { text: 'Private QA notes' }).set('Idempotency-Key', key);

  // Reject only this receipt, after the handler has made its writes in the transaction.
  const db = mongoose.connection.db;
  await db.command({ collMod: 'receipts', validator: { _id: { $ne: alex._id + ':' + key } } });
  try {
    await comment().expect(503);
  } finally {
    await db.command({ collMod: 'receipts', validator: {} });
  }
  assert.deepEqual(await get(priya, issue), before);
  assert.deepEqual(await history(before.project).lean(), events.map((e) => e.toObject()));

  await Promise.all([comment().expect(200), comment().expect(200)]);
  const saved = await get(priya, issue);
  assert.equal(saved.comments.length, 1);
  assert.equal(saved.projectRevision, before.projectRevision + 1);
  await request(alex, 'put', issue, { expectedVersion: before.__v, title: 'Stale' }).expect(409);
  const rows = await history(before.project);
  assert.equal(rows.length, events.length + 1);
  const last = rows.at(-1);
  assert.equal(last.kind, 'issue.commented');
  assert.equal(last.revision, saved.projectRevision);
  assert.equal(String(last.actor), alex._id);
  assert.equal(String(last.comment), saved.comments[0]._id);
  assert.ok(last.at instanceof Date && Number.isInteger(last.sequence));
  assert.doesNotMatch(JSON.stringify([rows, await today(priya)]), /Private QA notes/);
});

test('one open round per reviewer, role checks, stale changes and re-request after cancellation', async () => {
  await ask(priya, priya).expect(400);
  await ask(priya, outsider).expect(400);
  const attempts = await Promise.all([ask(), ask()]);
  assert.deepEqual(attempts.map((r) => r.status).sort(), [201, 409]);
  const [first] = (await get(alex, issue)).reviews;
  assert.equal(first.requester, priya._id);
  assert.equal(first.reviewer, alex._id);
  assert.equal(first.requestedVersion, 0);
  await respond(priya, first._id, 'approve').expect(403);
  await respond(alex, first._id, 'cancel').expect(403);
  await respond(priya, first._id, 'cancel').expect(200);
  assert.equal((await today()).waiting.length, 0);

  const next = (await ask().expect(201)).body.reviews.find((r) => r.status === 'open');
  assert.notEqual(next._id, first._id);
  await respond(alex, first._id, 'approve').expect(409);
  const changed = (await request(priya, 'put', issue, { expectedVersion: 0, title: 'Retry safely' }).expect(200)).body;
  await respond(alex, next._id, 'approve').expect(409);
  assert.equal((await today()).waiting[0].review._id, next._id);
  const result = (await respond(alex, next._id, 'changes', changed.__v).expect(200)).body;
  const closed = result.reviews.find((r) => r._id === next._id);
  assert.equal(closed.status, 'changes');
  assert.equal(closed.reviewedVersion, changed.__v);
  assert.equal((await today()).waiting.length, 0);
  const rows = await history(changed.project);
  assert.deepEqual(rows.filter((e) => e.review).map((e) => e.kind),
    ['review.requested', 'review.cancelled', 'review.requested', 'review.changes']);
});

test('a simultaneous cancellation and response yield exactly one terminal event', async () => {
  const [round] = (await ask().expect(201)).body.reviews;
  const race = await Promise.all([respond(priya, round._id, 'cancel'), respond(alex, round._id, 'approve')]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  const status = race[0].status === 200 ? 'cancelled' : 'approved';
  assert.equal((await get(priya, issue)).reviews[0].status, status);
  const log = await Activity.find({ review: round._id }).sort('revision sequence');
  assert.deepEqual(log.map((e) => e.kind), ['review.requested', 'review.' + status]);
  assert.deepEqual((await today()).waiting, []);
});

test('catch-up acknowledges only displayed events, never closes reviews or moves backwards', async () => {
  const key = randomUUID();
  for (let i = 0; i < 2; i++) await ask().set('Idempotency-Key', key).expect(201);
  const initial = await today();
  assert.equal(initial.waiting.length, 1);
  const round = initial.waiting[0].review;
  const [group] = initial.updates;
  assert.ok(Number.isFinite(Date.parse(group.historyStartedAt)));
  const displayed = group.events.at(-1);
  assert.equal(displayed.kind, 'review.requested');
  assert.equal(group.events.filter((e) => e.kind === displayed.kind).length, 1);
  await Promise.all([mark(displayed), post(priya, issue + '/comments', { text: 'Arrived late' }).expect(200)]);
  const newer = await today();
  assert.deepEqual(newer.updates[0].events.map((e) => e.kind), ['issue.commented']);
  assert.equal(newer.waiting[0].review._id, round._id);
  await mark(newer.updates[0].events[0]);
  await mark(displayed);
  assert.deepEqual((await today()).updates, []);
  assert.ok(!('seenBy' in await get(priya, project)));
  const version = (await get(alex, issue)).__v;
  const approval = randomUUID();
  for (let i = 0; i < 2; i++)
    await respond(alex, round._id, 'approve', version).set('Idempotency-Key', approval).expect(200);
  assert.deepEqual((await today()).waiting, []);
  const updates = (await today(priya)).updates;
  assert.deepEqual(updates.flatMap((g) => g.events.map((e) => e.kind)), ['review.approved']);
});

test('long absences drain oldest first without gaps and a cursor is scoped to its project', async () => {
  for (let i = 0; i < 22; i++) await post(priya, issue + '/comments', { text: 'Note ' + i }).expect(200);
  const [first] = (await today()).updates;
  const lastId = (await Activity.findOne({ project: first.project }).sort('-revision')).id;
  await post(alex, project + '/seen', { eventId: lastId }).expect(409);
  assert.deepEqual((await today()).updates, [first]);
  assert.equal(first.events.length, 20);
  assert.equal(first.more, true);
  const other = (await post(alex, 'projects', { name: 'Unrelated' }).expect(201)).body;
  await post(alex, 'projects/' + other._id + '/seen', { eventId: first.events.at(-1)._id }).expect(404);
  await mark(first.events.at(-1));
  const [last] = (await today()).updates;
  assert.equal(last.more, false);
  const events = [...first.events, ...last.events];
  const recorded = await Activity.find({ project: first.project, issue: { $exists: true } }).sort('revision sequence');
  assert.equal(recorded.length, 23);
  assert.deepEqual(events.map((e) => e._id), recorded.map((e) => e.id));
  await mark(last.events.at(-1));
  assert.deepEqual((await today()).updates, []);
});

test('assignment and review group together, a handoff links only current work in the selected project', async () => {
  const card = (await ask().expect(201)).body;
  await request(priya, 'put', issue, { expectedVersion: 0, assignee: alex._id }).expect(200);
  const { waiting } = await today();
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].assigned, true);
  assert.equal(waiting[0].issue._id, card._id);
  assert.equal(waiting[0].review._id, card.reviews[0]._id);
  const other = (await post(priya, 'projects', { name: 'Confidential' }).expect(201)).body;
  await post(priya, 'issues', { projectId: other._id, title: 'Internal', status: 'done' }).expect(201);
  const moved = (await post(priya, issue + '/move', {
    status: 'done', expectedRevision: (await get(priya, project)).revision,
  }).expect(200)).body;
  const summary = () => get(alex, project + '/handoff?hours=24');
  const draft = await summary();
  assert.equal(Date.parse(draft.to) - Date.parse(draft.from), 86400000);
  assert.deepEqual(draft.completed.map((c) => c._id), [card._id]);
  assert.deepEqual(draft.reviews.map((r) => r.issue._id), [card._id]);
  assert.doesNotMatch(JSON.stringify([draft, await today()]), /Confidential|Internal/);
  await respond(alex, card.reviews[0]._id, 'approve', moved.__v).expect(200);
  assert.deepEqual((await summary()).reviews, []);
  assert.deepEqual((await today()).waiting, []);
  await post(priya, issue + '/move', {
    status: 'backlog', expectedRevision: (await get(priya, project)).revision,
  }).expect(200);
  assert.deepEqual((await summary()).completed, []);
});

test('outsiders and removed members cannot read project counts, replay writes or respond', async () => {
  const key = randomUUID();
  const reverse = () => ask(alex, priya).set('Idempotency-Key', key);
  await reverse().expect(201);
  const card = (await ask().expect(201)).body;
  const round = card.reviews.find((r) => r.reviewer === alex._id);
  const event = (await today()).updates[0].events.at(-1);
  async function denied(user) {
    const feed = await today(user);
    assert.deepEqual(feed.waiting, []);
    assert.deepEqual(feed.updates, []);
    assert.equal(Object.keys(feed.revisions).length, 0);
    await request(user, 'get', project + '/handoff?hours=24').expect(404);
    await post(user, project + '/seen', { eventId: event._id }).expect(404);
    await ask(user, priya).expect(404);
    await respond(user, round._id, 'approve').expect(404);
  }
  await api.get('/api/today').expect(401);
  await denied(outsider);
  await mark(event);
  await request(priya, 'put', issue, { expectedVersion: 0, assignee: alex._id }).expect(200);
  const updated = (await request(priya, 'delete', project + '/members/' + alex._id).expect(200)).body;
  await denied(alex);
  await reverse().expect(404);
  assert.equal(await Review.countDocuments({ project: card.project, status: 'cancelled' }), 2);
  const record = await Project.findById(card.project).select('+seenBy');
  assert.ok(!record.seenBy?.has(alex._id));
  const rows = await Activity.find({ project: card.project, revision: updated.revision }).sort('sequence');
  assert.deepEqual(rows.map((e) => e.kind), ['member.removed', 'issue.assigned', 'review.cancelled', 'review.cancelled']);
  assert.deepEqual(rows.map((e) => e.sequence), [0, 1, 2, 3]);
  await join();
  assert.deepEqual((await today()).waiting, []);
  assert.deepEqual((await today()).updates, []);
});

test('issue deletion removes its history only and project deletion removes all dependent records', async () => {
  const first = (await ask().expect(201)).body;
  const second = (await post(priya, 'issues', { title: 'Keep me', projectId: first.project }).expect(201)).body;
  await post(priya, 'issues/' + second._id + '/reviews', { reviewer: alex._id, expectedVersion: 0 }).expect(201);
  await request(priya, 'delete', issue, { expectedVersion: 0 }).expect(204);
  for (const model of [Activity, Review]) assert.equal(await model.countDocuments({ issue: first._id }), 0);
  assert.deepEqual((await today()).waiting.map((item) => item.issue._id), [second._id]);
  await request(priya, 'delete', project, { expectedRevision: (await get(priya, project)).revision }).expect(204);
  for (const model of [Activity, Review]) assert.equal(await model.countDocuments({ project: first.project }), 0);
  assert.deepEqual((await today()).waiting, []);
  assert.deepEqual((await today()).updates, []);
});

test('measure authorized Today and handoff reads on the same active project', async (t) => {
  const card = (await ask().expect(201)).body;
  for (let i = 0; i < 5; i++) {
    await post(priya, 'issues', {
      projectId: card.project, title: 'Checkout step ' + i, status: i < 3 ? 'done' : 'in-progress',
      assignee: alex._id,
    }).expect(201);
  }
  const paths = ['today', project + '/handoff?hours=24'];
  for (const path of paths) {
    const read = async () => {
      const start = performance.now();
      const data = await get(alex, path);
      const ms = performance.now() - start;
      if (path === 'today') {
        assert.equal(data.waiting.length, 3);
        assert.equal(data.waiting[0].review.issue, card._id);
        assert.equal(data.updates[0].events.length, 7);
      } else {
        assert.equal(data.completed.length, 3);
        assert.equal(data.reviews.length, 1);
        assert.equal(data.reviews[0].issue._id, card._id);
      }
      return ms;
    };
    const first = await read();
    const times = [];
    for (let i = 0; i < 30; i++) times.push(await read());
    times.sort((a, b) => a - b);
    t.diagnostic((path === 'today' ? 'Today' : 'Handoff') + ', 6 issues, first ' + first.toFixed(1) +
      ' ms, 30 serial requests, p50 ' + times[14].toFixed(1) + ' ms, p95 ' + times[28].toFixed(1) + ' ms');
  }
});

test('restored accounts retain read positions, source links and review rounds across app restart', async () => {
  const original = randomUUID();
  const initial = (await ask().set('Idempotency-Key', original).expect(201)).body;
  await mark((await today()).updates[0].events.at(-1));
  await respond(alex, initial.reviews[0]._id, 'approve').expect(200);
  const expected = await today(priya);
  const secret = randomBytes(32).toString('hex');
  const now = new Date();
  const db = mongoose.connection.db;
  const counts = await snapshot(db, secret, now);
  const archive = await readDaily(db, secret, now.toISOString().slice(0, 10));
  const destination = db.client.db('devlog_restore_handoff');
  assert.deepEqual(await restore(destination, archive, secret), counts);

  await app.close();
  await mongoose.disconnect();
  await connect(destination.databaseName);
  await start();
  priya = await account('Priya', priya.email);
  alex = await account('Alex', alex.email);
  assert.deepEqual(await today(priya), expected);
  assert.deepEqual((await today()).updates, []);
  assert.equal((await get(alex, issue)).reviews[0].status, 'approved');
  await ask().set('Idempotency-Key', original).expect(201);
  assert.deepEqual((await today()).waiting, []);
  const next = (await ask().expect(201)).body.reviews.find((r) => r.status === 'open');
  await ask().expect(409);
  const [waiting] = (await today()).waiting;
  assert.equal(waiting.issue._id, initial._id);
  assert.equal(waiting.review._id, next._id);
  await respond(alex, next._id, 'approve').expect(200);
  assert.deepEqual((await today()).waiting, []);
  const approvals = await Activity.find({ project: initial.project, kind: 'review.approved' });
  assert.deepEqual(new Set(approvals.map((e) => String(e.review))), new Set([initial.reviews[0]._id, next._id]));
});

test('moving a reviewed issue changes the write token, never its reviewed content', async () => {
  const initial = (await ask().expect(201)).body;
  const round = initial.reviews[0];
  const other = (await post(priya, 'issues', { projectId: initial.project, title: 'Neighbor' }).expect(201)).body;
  const moved = (await post(priya, issue + '/move', {
    status: 'backlog', toIndex: 1, expectedRevision: other.projectRevision,
  }).expect(200)).body;
  assert.ok(moved.__v > initial.__v);
  await respond(alex, round._id, 'approve', initial.__v).expect(409);
  const approved = (await respond(alex, round._id, 'approve', moved.__v).expect(200)).body;
  assert.equal(approved.reviews[0].reviewedVersion, round.requestedVersion);
  assert.equal(approved.contentVersion, round.requestedVersion);

  // Deleting the preceding card can renumber the reviewed card a second time.
  const neighbor = 'issues/' + other._id;
  await request(priya, 'delete', neighbor, { expectedVersion: (await get(priya, neighbor)).__v }).expect(204);
  const current = await get(priya, issue);
  assert.equal(current.contentVersion, approved.contentVersion);
  const next = (await post(priya, issue + '/reviews', {
    reviewer: alex._id, expectedVersion: current.__v,
  }).expect(201)).body;
  assert.equal(next.reviews.find((r) => r.status === 'open').requestedVersion, approved.contentVersion);
  const done = (await post(priya, issue + '/move', {
    status: 'done', expectedRevision: next.projectRevision,
  }).expect(200)).body;
  assert.equal(done.contentVersion, current.contentVersion + 1);
  const note = (await post(priya, issue + '/comments', { text: 'Validated' }).expect(200)).body;
  assert.equal(note.contentVersion, done.contentVersion + 1);
  const assigned = (await request(priya, 'put', issue, { expectedVersion: note.__v, assignee: alex._id }).expect(200)).body;
  assert.equal(assigned.contentVersion, note.contentVersion + 1);
  await request(priya, 'delete', project + '/members/' + alex._id).expect(200);
  assert.equal((await get(priya, issue)).contentVersion, assigned.contentVersion + 1);
});

test('pre-upgrade review rounds retain their version through a no-op save and a later edit', async () => {
  const first = (await post(priya, issue + '/comments', { text: 'Initial change' }).expect(200)).body;
  const requested = (await post(priya, issue + '/reviews', {
    reviewer: alex._id, expectedVersion: first.__v,
  }).expect(201)).body;
  const approved = (await respond(alex, requested.reviews[0]._id, 'approve', first.__v).expect(200)).body;
  // Model an existing nonzero version which predates separate content version tracking.
  await mongoose.connection.db.collection('issues').updateOne(
    { _id: new mongoose.Types.ObjectId(first._id) }, { $unset: { contentVersion: '' } }
  );
  const saved = (await request(priya, 'put', issue, {
    expectedVersion: first.__v, title: first.title,
  }).expect(200)).body;
  assert.equal(saved.contentVersion, approved.reviews[0].reviewedVersion);
  const updated = (await request(priya, 'put', issue, {
    expectedVersion: saved.__v, title: 'Actual change',
  }).expect(200)).body;
  assert.equal(updated.contentVersion, first.__v + 1);
  assert.deepEqual(updated.reviews, approved.reviews);
});

test('an unrelated card moved ahead of an approval never invalidates that approval', async () => {
  const initial = (await ask().expect(201)).body;
  const approved = (await respond(alex, initial.reviews[0]._id, 'approve').expect(200)).body;
  const neighbor = (await post(priya, 'issues', { projectId: initial.project, title: 'Another card' }).expect(201)).body;
  await post(priya, 'issues/' + neighbor._id + '/move', {
    status: 'backlog', toIndex: 0, expectedRevision: neighbor.projectRevision,
  }).expect(200);
  const current = await get(priya, issue);
  assert.equal(current.contentVersion, approved.reviews[0].reviewedVersion);
  assert.deepEqual(current.reviews, approved.reviews);
  const edited = (await request(priya, 'put', issue, {
    expectedVersion: current.__v, title: 'Changed after approval',
  }).expect(200)).body;
  assert.equal(edited.contentVersion, approved.contentVersion + 1);
  await request(priya, 'put', issue, { expectedVersion: current.__v, title: 'Stale tab' }).expect(409);
});
