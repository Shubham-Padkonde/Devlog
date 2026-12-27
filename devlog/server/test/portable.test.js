const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { initialize } = require('../services/db');
const { parseJira } = require('../services/jira');
const { runBatch } = require('../services/importWorker');
const { send } = require('../scripts/import-fixture');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Sprint = require('../models/Sprint');
const Release = require('../models/Release');
const Fact = require('../models/SprintFact');

let replica, app, api, owner;
before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
    CLIENT_URL: 'http://localhost:5173', MONGO_URI: replica.getUri('devlog_portable'),
  });
  await mongoose.connect(process.env.MONGO_URI);
  await initialize();
  app = await require('../app').createApp({ redisUrl: '', processImports: false });
  api = request.agent(app.app).set('X-DevLog', '1');
  const { body } = await api.post('/api/auth/register')
    .send({ name: 'Ava', email: 'ava@example.test', password: randomUUID() }).expect(201);
  owner = new mongoose.Types.ObjectId(body.user._id);
}, { timeout: 90000 });
after(async () => {
  await app?.close();
  await mongoose.disconnect();
  await replica?.stop();
});

const blank = (name, workflow) => Project.create({ name, createdBy: owner, members: [owner], workflow });
const csvOf = async p => (await api.get('/api/projects/' + p.id + '/export?format=csv').expect(200)).text;
const parse = text => parseJira(Readable.from([Buffer.from(text)]));
async function transfer(csv, site, settings = {}) {
  const options = { name: 'Rehearsal', site, ...settings };
  const { body: preview } = await send(api, 'preview', options, csv).expect(200);
  assert.equal(preview.canConfirm, true, preview.warning);
  const { body: job } = await send(api, 'confirm', { ...options, token: preview.token }, csv).expect(202);
  await runBatch(job._id);
  await runBatch(job._id);
  const project = await Project.findById(job.project);
  assert.deepEqual(project.workflow.map(lane => lane.toObject()), preview.workflow);
  return project;
}

test('renamed Done and misleading open names keep explicit categories across two real CSV transfers', async () => {
  const workflow = [
    { name: 'Review', category: 'done' }, { name: 'Closed', category: 'in-progress' },
    { name: 'Doing', category: 'review' }, { name: '+Later', category: 'backlog' },
  ].map(lane => ({ ...lane, id: 's-' + new mongoose.Types.ObjectId() }));
  let p = await blank('Source', workflow);
  await Issue.insertMany(workflow.map(({ name, id, category }, i) => ({
    project: p.id, reporter: owner, issueId: 'DL-' + (1000+i), title: name, status: id, category,
  })));
  for (const site of ['one.example.test', 'two.example.test']) {
    const csv = await csvOf(p);
    assert.match(csv, /"Status category"/);
    p = await transfer(csv, site);
    const items = await Issue.find({ project: p.id });
    assert.equal(items.length, 4);
    for (const { name, category } of workflow) {
      const card = items.find(c => c.title === name);
      const lane = p.workflow.find(l => l.id === card.status);
      assert.deepEqual([lane.name, lane.category, card.category], [name, category, category]);
    }
  }
});

test('completed-only transfer retains historical work and gives new work a real backlog and sprint', async () => {
  const file = 'Issue key,Summary,Status,Resolved\nOLD-1,Already shipped,Done,2020-04-11';
  const p = await transfer(file, 'old.example.test', {
    statuses: [{ source: 'Done', name: 'Backlog', category: 'done' }],
  });
  assert.equal(p.workflow[0].category, 'backlog');
  assert.equal(new Set(p.workflow.map(l => l.name.toLowerCase())).size, 2);
  const old = await Issue.findOne({ project: p.id });
  assert.equal(old.category, 'done');
  assert.equal(old.sourceResolved.slice(0,10), '2020-04-11');
  await api.post('/api/issues').send({ projectId: p.id, title: 'New work' }).expect(201);
  const path = '/api/projects/' + p.id + '/planning';
  const post = async (input, code = 200) => (await api.post(path)
    .send({ expectedRevision: (await Project.findById(p.id)).revision, ...input }).expect(code)).body.id;
  await post({ action: 'toggle', enabled: true });
  const { body: backlog } = await api.get(path + '/items').expect(200);
  assert.deepEqual(backlog.items.map(i => [i.title, i.category]), [['New work', 'backlog']]);
  const sprint = await post({ action: 'create', name: 'Future', goal: 'Ship', startDate: '2027-02-01', endDate: '2027-02-15' });
  const add = id => ({ action: 'plan', items: [{ id, expectedVersion: 0 }], change: { sprint } });
  await post(add(old.id), 409);
  await post(add(backlog.items[0]._id));
  await post({ action: 'start', sprint });
  assert.equal((await Issue.findById(old.id)).category, 'done');
});

test('twelve completed statuses require an explicit choice before confirmation', async () => {
  const statuses = Array.from({ length: 12 }, (_, i) => ({ source: 'S'+i, name: 'S'+i, category: 'done' }));
  const csv = 'Issue key,Summary,Status\n' + statuses.map((s,i) => 'XL-' + i + ',Test,' + s.source).join('\n');
  const options = { site: 'full.example.test', name: 'Full', statuses };
  const { body } = await send(api, 'preview', options, csv).expect(200);
  assert.equal(body.canConfirm, false);
  assert.match(body.warning, /12|merge/i);
  await send(api, 'confirm', { ...options, token: body.token }, csv).expect(409);
  statuses[0].name = statuses[1].name;
  const p = await transfer(csv, options.site, { statuses });
  assert.equal(p.workflow.length, 12);
  assert.equal(p.workflow[0].category, 'backlog');
  assert.equal(await Issue.countDocuments({ project: p.id, category: 'done' }), 12);
});

test('legacy and plain Jira use inference, invalid or contradictory marked values are never silently inferred', async () => {
  const old = 'DevLog CSV,Issue key,Summary,Status\n1,A-1,Task,Review';
  const ordinary = 'Issue key,Summary,Status,Status category\nA-1,Task,Review,done';
  for (const csv of [old, ordinary]) assert.equal((await parse(csv)).rows[0].data.category, 'review');
  const header = 'DevLog CSV,Issue key,Summary,Status,Status category,Story points,Effort hours,Backlog order\n';
  for (const values of ['bad,1,0,0', 'done,-1,0,0', 'done,1,0.001,0', 'done,1,0,Infinity']) {
    assert.equal((await parse(header + '2,A-1,Task,Review,' + values)).rows[0].outcome, 'rejected');
  }
  await assert.rejects(parse(header + '2,A-1,Task,Review,done,,,\n2,A-2,Other,Review,review,,,'), /same category/);
});

test('JSON exports scoped sprint history and release details, CSV transfers estimates and rank without binding foreign IDs', async () => {
  const p = await blank('Current');
  await Project.updateOne({ _id: p.id }, { planning: true });
  const sprint = await Sprint.create({ project: p.id, name: 'One', goal: 'Ship', startDate: '2027-01-02',
    endDate: '2027-01-15', state: 'active', startedAt: new Date(), capacity: 3.25 });
  const release = await Release.create({ project: p.id, name: '=Beta', owner, targetDate: '2027-02-01' });
  const base = { project: p.id, reporter: owner, status: 'backlog', category: 'backlog' };
  const issue = await Issue.create({ ...base, title: 'Scoped', issueId: 'DL-1200', sprint: sprint.id,
    release: release.id, points: 0, hours: 3.25, planOrder: -0.125 });
  await Issue.create({ ...base, title: 'Missing', issueId: 'DL-1201', planOrder: -256 });
  const fact = { project: p.id, sprint: sprint.id, issue: issue.id, issueId: issue.issueId, actor: owner,
    revision: 4, at: sprint.startedAt, kind: 'commit', category: 'backlog', points: 0, hours: 3.25, blockedMs: 0 };
  await Fact.create(fact);
  await Fact.create({ ...fact, issue: new mongoose.Types.ObjectId(), issueId: 'DL-1199', kind: 'delete', revision: 8 });
  const other = await blank('Secret elsewhere');
  const foreign = await Release.create({ project: other.id, name: 'Private release', owner, targetDate: '2027-03-01' });
  const { body, text } = await api.get('/api/projects/' + p.id + '/export?format=json').expect(200);
  assert.doesNotMatch(text, /Secret elsewhere|Private release|@example.test/);
  assert.equal(body.project.planning, true);
  assert.equal(body.releases[0].owner, 'Ava');
  assert.equal(body.sprints[0].capacity, 3.25);
  assert.deepEqual(body.sprintFacts.map(f => [f.issueId, f.kind]), [['DL-1200','commit'], ['DL-1199','delete']]);
  const c = body.issues.find(i => i.title === 'Scoped');
  assert.deepEqual([c.sprint, c.release, c.points, c.hours, c.planOrder], [sprint.id, release.id, 0, 3.25, -0.125]);
  const csv = await csvOf(p);
  assert.ok(csv.includes(sprint.id) && csv.includes(release.id) && csv.includes("'=Beta"));
  const copy = await transfer(csv, 'scope.example.test');
  const restored = await Issue.findOne({ project: copy.id, title: 'Scoped' });
  assert.deepEqual([restored.points, restored.hours, restored.planOrder], [0, 3.25, -0.125]);
  assert(!restored.sprint && !restored.release);
  assert.equal(await Fact.countDocuments({ project: copy.id }), 0);
  await api.post('/api/projects/' + copy.id + '/planning')
    .send({ action: 'toggle', enabled: true, expectedRevision: copy.revision }).expect(200);
  const { body: list } = await api.get('/api/projects/' + copy.id + '/planning/items').expect(200);
  assert.deepEqual(list.items.map(item => item.title), ['Missing', 'Scoped']);
  assert.equal(list.items[0].points, undefined);
  await Issue.updateOne({ _id: issue.id }, { release: foreign.id });
  for (const format of ['json','csv']) await api.get('/api/projects/' + p.id + '/export?format=' + format).expect(409);
});
