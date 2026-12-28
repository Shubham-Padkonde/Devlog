const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const mongoose = require('mongoose');
const request = require('supertest');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Review = require('../models/Review');

const { columns, labelsOf } = require('../services/workflow');
const Activity = require('../models/Activity');

let repl, server, priya, alex, viewer, outsider;
before(async () => {
  repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
    CLIENT_URL: 'http://localhost:5173', MONGO_URI: repl.getUri('discovery'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await require('../services/db').initialize();
  server = await require('../app').createApp({ redisUrl: '' });
  async function register(name) {
    const api = request.agent(server.app).set('X-DevLog', '1');
    const response = await api.post('/api/auth/register')
      .send({ name, email: name + '@example.test', password: randomUUID() }).expect(201);
    return { api, id: response.body.user._id };
  }
  priya = await register('Priya');
  alex = await register('Alex');
  viewer = await register('Kim');
  outsider = await register('Kai');
});
after(async () => {
  await server?.close();
  await mongoose.disconnect();
  await repl?.stop();
});

test('search, typed filters and private and shared views respect membership and viewer rights', async () => {
  const project = await Project.create({
    name: 'Velvet', createdBy: priya.id, members: [priya.id, alex.id, viewer.id], viewers: [viewer.id],
  });
  const secret = await Project.create({ name: 'Private vault', createdBy: outsider.id, members: [outsider.id] });
  const card = { title: 'फाइल sync', reporter: priya.id, assignee: alex.id, project: project.id };
  const source = await Issue.create({ ...card, issueId: 'DL-091', priority: 'high', due: '2027-01-08' });
  const hidden = await Issue.create({
    title: 'Private vault sync', reporter: outsider.id, project: secret.id, issueId: 'DL-092',
  });
  await Issue.create({ ...card, issueId: 'DL-093', title: 'Normal release', label: 'Docs' });
  await Issue.collection.updateOne({ _id: source._id }, {
    $set: { labels: ['Feature', 'Backend'], originalKey: 'SRC-26', blockedSince: new Date(), type: 'Story' },
  });
  await Review.create({
    project: project.id, issue: source.id, requester: priya.id, reviewer: alex.id, requestedVersion: 0,
  });
  const search = async (q, recent) => (await alex.api.post('/api/search').send({ q, recent }).expect(200)).body;
  for (const q of ['dl-091', 'SRC-26', 'Backend', 'फाइल', 'sync']) {
    const result = await search(q);
    assert.deepEqual(result.issues.map((i) => i._id), [source.id]);
    assert(!JSON.stringify(result).includes('@example.test'));
  }
  assert.equal((await search('Alex')).issues.length, 2);
  assert.deepEqual((await search('Velvet')).projects, [project.id]);
  assert.deepEqual(await search('Private vault'), { issues: [], projects: [] });
  assert.deepEqual((await search('', [hidden.id, source.id])).issues.map((i) => i._id), [source.id]);
  await alex.api.post('/api/search').send({ q: { invalid: true } }).expect(400);
  const query = {
    status: 'backlog', blocked: 'week', assignee: alex.id, reviewer: 'me', label: 'Backend',
    type: 'Story', due: '2027-01-08', priority: 'high', sort: 'priority', q: 'sync',
  };
  const list = '/api/issues';
  const active = { projectId: project.id, ...query };
  for (const [path, params] of [[list, active], [list + '/mine', query]]) {
    const privatePath = path === list ? list + '/query' : list + '/query/mine';
    const { body } = await alex.api.post(privatePath).send(params).expect(200);
    assert.deepEqual(body.counts, { backlog: 1 });
    assert.equal(body.items[0]._id, source.id);
  }
  await alex.api.get(list).query({ ...active, due: '2027-02-30' }).expect(400);
  const views = '/api/projects/' + project.id + '/views';
  const create = { name: 'Shared sync', shared: true, mode: 'list', query };
  await viewer.api.post(views).send(create).expect(403);
  await outsider.api.get(views).expect(404);
  await alex.api.post(views).send({ ...create, query: { ...query, extra: 'invalid' } }).expect(400);
  const key = randomUUID();
  const save = () => alex.api.post(views).set('Idempotency-Key', key).send(create).expect(201);
  const shared = (await save()).body._id;
  assert.equal((await save()).body._id, shared);
  const personal = (await viewer.api.post(views).send({ ...create, name: 'Private', shared: false })
    .expect(201)).body._id;
  await priya.api.delete(views + '/' + personal).expect(404);
  await priya.api.put(views + '/' + personal + '/pin').send({ pinned: true }).expect(404);
  await viewer.api.put(views + '/' + shared + '/pin').send({ pinned: true }).expect(200);
  const rows = async (user) => (await user.api.get(views).expect(200)).body.views;
  assert.equal((await rows(viewer)).find((v) => v._id === shared).pinned, true);
  const ownerRows = await rows(priya);
  assert.equal(ownerRows.length, 1);
  assert.equal(ownerRows[0].pinned, false);
  assert.deepEqual(ownerRows[0].query, query);
  assert(!('pinnedBy' in ownerRows[0]));
  await viewer.api.delete(views + '/' + shared).expect(403);
  await alex.api.delete(views + '/' + shared).expect(204);
  assert.equal((await rows(viewer)).length, 1);
  await priya.api.delete('/api/projects/' + project.id + '/members/' + viewer.id).expect(200);
  await viewer.api.get(views).expect(404);
  assert.equal(await require('../models/SavedView').countDocuments({ project: project.id }), 0);
});

test('owner workflow changes preserve identity and atomically remap cards and private views', async () => {
  const project = await Project.create({
    name: 'Delivery', createdBy: priya.id, members: [priya.id, alex.id, viewer.id], viewers: [viewer.id],
  });
  const card = await Issue.create({
    issueId: 'DL-094', project: project.id, reporter: alex.id, title: 'Review release',
  });
  const base = '/api/projects/' + project.id;
  const views = base + '/views';
  await alex.api.post(views).send({
    name: 'My reviews', mode: 'list', query: { status: 'review' },
  }).expect(201);
  const [backlog, active, review, done] = columns(project);
  const labels = [...labelsOf(project), 'Accessibility'];
  const workflow = [
    { ...backlog, name: 'Intake', wip: 1 }, active, review,
    { name: 'QA', category: 'review' }, done,
  ];
  const update = (actor, changes = {}) => actor.api.put(base + '/workflow').send({
    workflow, labels, expectedRevision: 0, ...changes,
  });
  await update(outsider).expect(404);
  await update(viewer).expect(403);
  await update(alex).expect(403);
  await update(priya, { workflow: [{ ...backlog, category: 'done' }, active, review, done] }).expect(400);
  await update(priya, { workflow: [...workflow, { name: 'qa', category: 'review' }] }).expect(400);
  await update(priya, { workflow: [{ ...backlog, wip: 0 }] }).expect(400);
  await update(priya, { labels: labels.slice(1) }).expect(400);
  const saved = (await update(priya).expect(200)).body;
  assert.equal(saved.revision, 1);
  assert.equal(saved.workflow[0].id, 'backlog');
  assert.equal(saved.workflow[0].wip, 1);
  assert.deepEqual(saved.labels, labels);
  const qa = saved.workflow[3];
  assert.match(qa.id, /^s-[0-9a-f]{24}$/);
  await update(priya).expect(409);

  const archive = (mappings) => update(priya, { workflow: [active, qa, done], expectedRevision: 1, mappings });
  await archive({ backlog: 'review' }).expect(400);
  await archive({ review: qa.id }).expect(409); // Occupied Intake
  await archive({ backlog: qa.id }).expect(409); // Empty Review has a saved view
  assert.equal((await Issue.findById(card.id)).status, 'backlog');
  assert.equal((await Project.findById(project.id)).revision, 1);
  assert.equal(await Activity.countDocuments({ project: project.id, issue: card.id }), 0);
  await archive({ backlog: qa.id, review: qa.id }).expect(200);
  const moved = await Issue.findById(card.id);
  assert.equal(moved.status, qa.id);
  assert.equal(moved.category, 'review');
  assert.equal(moved.__v, card.__v + 1);
  assert.equal((await alex.api.get(views).expect(200)).body.views[0].query.status, qa.id);
  assert.deepEqual((await priya.api.get(views).expect(200)).body.views, []);
  const events = await Activity.find({ project: project.id, revision: 2 }).sort('sequence');
  assert.deepEqual(events.map((e) => e.kind), ['project.edited', 'issue.moved']);
  assert.equal(events[1].status, qa.id);
  assert.equal(events[1].category, 'review');
});

test('My issues filters, counts, manual ordering and paging use reporting categories across projects', async () => {
  const custom = 's-' + new mongoose.Types.ObjectId();
  const oldLink = 's-' + new mongoose.Types.ObjectId();
  const makeProject = (name, category) => Project.create({
    name, createdBy: viewer.id, members: [viewer.id, alex.id],
    workflow: [
      { id: 'review', name: name + ' review', category: 'review' },
      { id: custom, name: name + ' approval', category },
      ...(category === 'done' ? [{ id: oldLink, name: 'Draft', category: 'backlog' }] : []),
    ],
  });
  const a = await makeProject('Finance', 'done');
  const b = await makeProject('Platform', 'review');
  const create = (project, n, status, category, who = viewer.id) => Issue.create({
    project: project.id, reporter: viewer.id, assignee: who, title: 'Audit ' + n,
    issueId: 'DL-' + n, status, category,
  });
  const shipped = await create(a, 110, custom, 'done');
  const approval = await create(b, 111, custom, 'review');
  const legacy = await create(a, 112, 'review'); // Before the category field existed.
  const draft = await create(a, 113, oldLink, 'backlog');
  await create(b, 114, 'review', 'review', alex.id);
  const mine = (params) => viewer.api.post('/api/issues/query/mine').send(params);
  const manual = (await mine({ sort: 'manual' }).expect(200)).body;
  assert.deepEqual(manual.counts, { backlog: 1, review: 2, done: 1 });
  assert.deepEqual(manual.items.map((i) => i._id), [draft.id, approval.id, legacy.id, shipped.id]);
  const page = { status: 'review', limit: 1, sort: 'manual', q: 'audit' };
  const first = (await mine(page).expect(200)).body;
  assert.deepEqual(first.counts, { review: 2 });
  assert.equal(first.items[0]._id, approval.id);
  assert.ok(first.next);
  const second = (await mine({ ...page, cursor: first.next }).expect(200)).body;
  assert.equal(second.items[0]._id, legacy.id);
  assert.equal(second.next, null);
  await mine({ ...page, status: 'done', cursor: first.next }).expect(409);
  await mine({ status: custom }).expect(400, /Ambiguous column/);
  assert.equal((await mine({ status: oldLink }).expect(200)).body.items[0]._id, draft.id);
  const lane = (await viewer.api.get('/api/issues').query({ projectId: b.id, status: custom }).expect(200)).body;
  assert.deepEqual(lane.counts, { [custom]: 1 });
  assert.equal(lane.items[0]._id, approval.id);
});

test('indexed DL lookup includes imported aliases without hiding literal substring matches in lists', async () => {
  const project = await Project.create({ name: 'Lookup', createdBy: priya.id, members: [priya.id] });
  const other = await Project.create({ name: 'Partners', createdBy: priya.id, members: [priya.id] });
  const hidden = await Project.create({ name: 'Restricted', createdBy: outsider.id, members: [outsider.id] });
  const make = (n, changes = {}, board = project) => Issue.create({
    title: 'Issue ' + n, project: board.id, reporter: board.createdBy, issueId: 'DL-' + n, ...changes,
  });
  const native = await make(123);
  const alias = await make(124, { originalKey: 'DL-123' });
  const second = await make(125, { originalKey: 'DL-123' }, other);
  const privateAlias = await make(126, { originalKey: 'DL-123' }, hidden);
  await make(127, { title: 'Rename dl-123 [v2]' });
  await make(128, { labels: ['Frontend', 'DL-123 details'] });
  await make(129, { label: 'DL-123 tasks' });
  await make(130, { originalKey: 'OLD-DL-123' });
  await make(1234);
  const exact = (actor) => actor.api.post('/api/search').send({ q: 'dl-123' }).expect(200);
  const { issues } = (await exact(priya)).body;
  assert.equal(issues[0]._id, native.id);
  assert.deepEqual(issues.slice(1).map((i) => i._id).sort(), [alias.id, second.id].sort());
  assert.deepEqual((await exact(outsider)).body.issues.map((i) => i._id), [privateAlias.id]);
  const list = async (q) => (await priya.api.post('/api/issues/query')
    .send({ q, projectId: project.id }).expect(200)).body;
  const matches = await list('Dl-123');
  assert.deepEqual(matches.counts, { backlog: 7 });
  assert.deepEqual(matches.items.map((i) => i.issueId), [
    'DL-123', 'DL-124', 'DL-127', 'DL-128', 'DL-129', 'DL-130', 'DL-1234',
  ]);
  assert.deepEqual((await list('[v2]')).items.map((i) => i.issueId), ['DL-127']);
});
