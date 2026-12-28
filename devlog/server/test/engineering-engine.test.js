const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { initialize } = require('../services/db');
const { normalize, worker, issueKeys, latest, reviewState, ciState, pullSnapshot } = require('../services/engineering');
const { Connection, Link, Delivery } = require('../models/Engineering');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Activity = require('../models/Activity');
const ImportRow = require('../models/ImportRow');
const Sprint = require('../models/Sprint');
const Fact = require('../models/SprintFact');
const { pull } = require('./fixtures/github');
const { ObjectId } = mongoose.Types;
const repoId = 9123;
const installationId = 8123;
const owner = new ObjectId();
let clock = Date.now();
const at = n => new Date(clock + n * 1000).toISOString();
const standard = [
  ['opened', 'review'], ['changes_requested', 'in-progress'], ['merged', 'done'], ['failed'], ['deployed'],
].map(([trigger, target]) => ({ trigger, target, enabled: true, enabledAt: at(-120) }));

let replica, project, issue, conn, provider, consumer, notices;
before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  await mongoose.connect(replica.getUri('isolated_engineering'));
  await initialize();
});
after(async () => {
  await mongoose.disconnect();
  await replica?.stop();
});
function add(issueId, fields) {
  return Issue.create({ project, reporter: owner, title: 'Catalog', issueId, ...fields });
}
beforeEach(async () => {
  await Promise.all([Connection, Link, Delivery, Issue, Project, ImportRow, Activity, Sprint, Fact].map(m => m.deleteMany({})));
  project = (await Project.create({ name: 'Orbit', createdBy: owner, members: [owner], planning: true }))._id;
  issue = await add('DL-12');
  clock = Date.now();
  conn = await Connection.create({
    project, owner, repoId, installationId, generation: randomUUID(), active: true, connectedAt: at(-200), rules: standard,
  });
  provider = {
    async access(actor, repo) {
      assert.equal(actor, String(owner));
      assert.equal(repo.repoId, repoId);
      return repo;
    },
  };
  notices = [];
  const io = { to: () => ({ emit: (...args) => notices.push(args) }) };
  consumer = worker({ provider, io, enabled: false });
});
const pr = (n, date, changes) => pull(n, { title: 'Fix DL-12', updated_at: date, ...changes });
const open = p => ['pull_request', { action: 'opened', pull_request: p }];
const merge = p => ['pull_request', { action: 'closed', pull_request: {
  ...p, state: 'closed', merged: true, merge_commit_sha: 'c'.repeat(40),
} }];
function run(sha, name, id, conclusion, n) {
  return ['check_run', { action: 'completed', check_run: { id, check_suite: { id: 1 }, name, head_sha: sha, conclusion, completed_at: at(n) } }];
}
async function enqueue([kind, payload]) {
  const event = normalize(kind, { ...payload, repository: { id: repoId } });
  return Delivery.create({ project, repoId, installationId, generation: conn.generation, delivery: randomUUID(), ...event });
}
async function processEvent(input) {
  const job = await enqueue(input);
  assert.equal(await consumer.run(), true);
  const result = await Delivery.findById(job._id);
  assert(['done','ignored'].includes(result.state), result.message);
  return result;
}
const status = async () => (await Issue.findById(issue._id)).status;

test('normalization keeps bounded, exact project keys and rejects malformed provider data', () => {
  assert.deepEqual(issueKeys('DL-12 DL-123 DL-12x DL-123_89 DL-001 feat/dl-12-more _DL-1 ÅDL-2', 'ab_cd-23'), [
    'DL-12', 'DL-123', 'DL-001', 'AB_CD-23',
  ]);
  assert.throws(() => issueKeys(Array.from({ length: 41 }, (_, i) => 'A-' + i).join(' ')), { status: 400 });
  assert.throws(() => normalize('pull_request', { action: 'opened', pull_request: pull(9), repository: { id: 5 } }), { status: 400 });
  assert.throws(() => pullSnapshot(pull(1, { head: { sha: 'bad', ref: 'branch' } })), { status: 400 });
  assert.throws(() => normalize('check_run', { action: 'completed', check_run: { id: 1 } }), { status: 400 });
  assert.equal(normalize('push', { ref: 'refs/tags/DL-12' }), null);
  assert.equal(normalize('deployment_status', { deployment: {}, deployment_status: { state: 'failure' } }), null);
  assert.equal(normalize('unrelated', {}), null);
  const red = { key: 'build', value: 'failure', id: 1, at: 1 };
  assert.equal(ciState(latest([red, { ...red, key: 'lint', value: 'success', id: 2 }])), 'failure');
  assert.equal(reviewState(latest([{ ...red, value: 'changes_requested' }, { ...red, value: 'commented', at: 2 }])),
    'changes_requested');
});

test('commit and PR keys resolve inside the project, skip ambiguous aliases and keep explicit unlinks', async () => {
  const other = await add('DL-123', { originalKey: 'OPS-17' });
  const conflict = await add('DL-205', { originalKey: 'DL-12' });
  const foreign = await add('DL-222', { project: new ObjectId(), originalKey: 'OPS-17' });
  await ImportRow.create({ project, issue: conflict._id, job: new ObjectId(), key: 'LEGACY-8', number: 1, outcome: 'imported' });
  const push = await processEvent(['push', { ref: 'refs/heads/OPS-17-new', after: 'a'.repeat(40),
    commits: [{ message: 'LEGACY-8 confidential text DL-222' }] }]);
  assert.deepEqual(push.results.map(r => r.issueId).sort(), ['DL-123', 'DL-205']);
  assert.equal(JSON.stringify(push).includes('confidential text'), false);
  const ambiguous = await processEvent(open(pr(1, at(1))));
  assert.match(ambiguous.message, /ambiguous/i);
  assert.equal(await Link.countDocuments(), 0);
  const p = pr(2, at(2), { title: 'DL-1234', body: 'DL-222 OPS-17. Private details.' });
  const job = await processEvent(open(p));
  assert.equal(JSON.stringify(job).includes('Private details'), false);
  assert.equal(job.results[0].issueId, other.issueId);
  assert.equal(await Link.countDocuments({ issue: { $in: [foreign._id, issue._id] } }), 0);
  await Link.updateOne({ number: 2 }, { $set: { manual: true, hidden: true } });
  assert.equal((await processEvent(merge({ ...p, updated_at: at(3) }))).state, 'ignored');
  assert.equal((await Issue.findById(other._id)).status, 'review');
  assert.equal(await status(), 'backlog');
});

test('concurrent consumers commit one transition, a sprint fact and private invalidations', async () => {
  const sprint = await Sprint.create({ project, name: 'Flight', goal: 'Improve tracking', state: 'active', startedAt: new Date(),
    startDate: '2026-10-02', endDate: '2026-10-09' });
  await Issue.updateOne({ _id: issue._id }, { $set: { sprint: sprint._id } });
  const event = open(pr(1, at(1)));
  const job = await enqueue(event);
  const attempts = await Promise.all([consumer.run(), consumer.run(), consumer.run()]);
  assert.equal(attempts.filter(Boolean).length, 1);
  assert.equal((await Delivery.findById(job._id)).attempts, 1);
  const duplicate = await processEvent(event);
  assert.equal(duplicate.state, 'ignored');
  assert.equal(await status(), 'review');
  assert.equal((await Project.findById(project)).revision, 1);
  assert.equal(await Activity.countDocuments({ kind: 'issue.moved', actor: owner }), 1);
  assert.equal(await Fact.countDocuments({ kind: 'move', issue: issue._id, category: 'review' }), 1);
  assert.deepEqual(notices.filter(([kind]) => kind === 'changed'), [['changed', { project: String(project), revision: 1 }]]);
  assert.equal(JSON.stringify(notices).includes('DL-12'), false);
  assert.equal((await Issue.findById(issue._id)).contentVersion, 1);
});

test('review clocks, merge, competing PRs and an intervening human edit protect newer decisions', async () => {
  const first = await processEvent(open(pr(1, at(2))));
  assert.equal(first.results[0].action, 'opened');
  const review = (id, n, state) => ['pull_request_review', {
    action: 'submitted', pull_request: pr(1, at(2)),
    review: { id, state, submitted_at: at(n), user: { login: 'hal' } },
  }];
  await processEvent(review(1, 3, 'changes_requested'));
  assert.equal(await status(), 'in-progress');
  await processEvent(review(2, 4, 'approved'));
  await processEvent(review(1, 3, 'changes_requested'));
  assert.equal((await Link.findOne()).review, 'approved');
  await processEvent(merge(pr(1, at(8))));
  assert.equal(await status(), 'done');
  assert.equal((await Link.findOne()).deployed, false);
  const late = await processEvent(open(pr(2, at(7))));
  assert.match(late.results[0].message, /newer automation/);
  const job = await enqueue(open(pr(3, at(9))));
  await Issue.updateOne({ _id: issue._id }, {
    $inc: { __v: 1 }, $set: { title: 'Human edit', updatedAt: new Date(+job.createdAt + 1) },
  }, { timestamps: false });
  await consumer.run();
  assert.match((await Delivery.findById(job._id)).results[0].message, /issue changed/);
  assert.equal(await status(), 'done');
  assert.equal(await Activity.countDocuments({ kind: 'issue.moved' }), 3);
});

test('automation stays off for drafts, forks, mismatched or retired columns and disabled rules', async () => {
  await processEvent(open(pr(1, at(1), { draft: true })));
  assert.equal((await Link.findOne()).state, 'draft');
  const fork = pr(2, at(2));
  fork.head.repo = { id: 901 };
  assert.equal((await processEvent(open(fork))).state, 'ignored');
  const filter = { _id: conn._id, 'rules.trigger': 'opened' };
  const change = fields => Connection.updateOne(filter, { $set: fields });
  await change({ 'rules.$.from': 'done' });
  assert.match((await processEvent(open(pr(3, at(3))))).results[0].message, /condition/);
  const custom = 's-' + new ObjectId();
  await change({ 'rules.$.target': custom, 'rules.$.from': 'backlog' });
  assert.match((await processEvent(open(pr(4, at(4))))).results[0].message, /workflow/);
  await Project.updateOne({ _id: project }, { $set: { workflow: [
    { name: 'To do', id: 'backlog', category: 'backlog' }, { name: 'Check', id: custom, category: 'review' },
  ] } });
  const queued = await enqueue(open(pr(5, at(5))));
  await change({ 'rules.$.enabled': false });
  await consumer.run();
  assert.match((await Delivery.findById(queued._id)).results[0].message, /No enabled/);
  assert.equal(await status(), 'backlog');
  await change({ 'rules.$.enabled': true });
  await processEvent(open(pr(6, at(6))));
  assert.equal(await status(), custom);
});

test('independent CI contexts preserve failures, ignore stale results and reset on head change', async () => {
  const p = pr(1, at(1));
  const sha = p.head.sha;
  await processEvent(open(p));
  await processEvent(run(sha, 'test', 12, 'failure', 3));
  await processEvent(run(sha, 'lint', 13, 'success', 5));
  await processEvent(run(sha, 'test', 11, 'success', 2));
  let row = await Link.findOne();
  assert.equal(row.ci, 'failure');
  assert.equal(row.warning, true);
  await processEvent(run(sha, 'test', 14, 'success', 6));
  row = await Link.findOne();
  assert.equal(row.ci, 'success');
  assert.equal(row.warning, false);
  await processEvent(['status', { sha, context: 'audit', id: 15, state: 'error', created_at: at(7) }]);
  assert.equal((await Link.findOne()).ci, 'failure');
  p.head.sha = 'd'.repeat(40);
  p.updated_at = at(8);
  await processEvent(['pull_request', { action: 'synchronize', pull_request: p }]);
  assert.equal((await processEvent(run(sha, 'test', 15, 'failure', 9))).state, 'ignored');
  assert.equal((await Link.findOne()).ci, 'unknown');
});

test('deployment requires independent confirmation of the current success and exact commit', async () => {
  await processEvent(merge(pr(1, at(1))));
  const deployment = { id: 8, environment: 'staging', sha: 'c'.repeat(40) };
  const success = { id: 32, created_at: at(3), state: 'success' };
  const event = ['deployment_status', { deployment, deployment_status: success }];
  function serve(rawDeployment, last) {
    provider.get = async (owner, repo, path) => path === 'deployments/8' ? rawDeployment : [last];
  }
  serve(deployment, { ...success, id: 33, state: 'failure' });
  assert.equal((await processEvent(event)).state, 'ignored');
  serve({ ...deployment, sha: 'd'.repeat(40) }, success);
  assert.equal((await processEvent(event)).state, 'ignored');
  serve(deployment, { ...success, environment: 'production' });
  assert.equal((await processEvent(event)).state, 'ignored');
  assert.equal((await Link.findOne()).deployed, false);
  serve(deployment, success);
  await processEvent(event);
  assert.equal((await Link.findOne()).environment, 'staging');
  assert.equal((await Link.findOne()).deployed, true);
});

test('rate limits use bounded backoff, permission changes and connection generations fence in-flight workers', async () => {
  const original = provider.access;
  provider.access = async () => {
    throw Object.assign(Error('private provider failure'), { status: 429, safe: true, retryAfter: 60 });
  };
  const job = await enqueue(open(pr(1, at(1))));
  for (let i = 0; i < 4; i++) {
    await Delivery.updateOne({ _id: job._id }, { $set: { availableAt: new Date(0) } });
    const start = Date.now();
    await consumer.run();
    const saved = await Delivery.findById(job._id);
    assert.equal(saved.attempts, i + 1);
    assert.equal(saved.state, i === 3 ? 'failed' : 'pending');
    assert(!saved.message.includes('private provider failure'));
    if (i < 3) assert(+saved.availableAt >= start + 60000);
  }
  assert.equal(await consumer.run(), false);
  provider.access = async (...args) => {
    await Project.updateOne({ _id: project }, { $pull: { members: owner } });
    return original(...args);
  };
  assert.equal((await processEvent(open(pr(2, at(2))))).state, 'ignored');
  await Project.updateOne({ _id: project }, { $push: { members: owner } });
  provider.access = async (...args) => {
    await Connection.updateOne({ _id: conn._id }, { $set: { generation: randomUUID() } });
    return original(...args);
  };
  assert.equal((await processEvent(open(pr(3, at(3))))).state, 'ignored');
  assert.equal(await status(), 'backlog');
});

test('an expired consumer cannot commit after recovery with a replacement lease', async () => {
  const job = await enqueue(open(pr(1, at(1))));
  const replacement = worker({ provider: { ...provider }, enabled: false });
  provider.access = async () => {
    await Delivery.updateOne({ _id: job._id }, { $set: { availableAt: new Date(0) } });
    assert.equal(await replacement.run(), true);
    return { repoId };
  };
  await consumer.run();
  const row = await Delivery.findById(job._id);
  assert.equal(row.attempts, 2);
  assert.equal(row.state, 'done');
  assert.equal(await Activity.countDocuments(), 1);
  assert.equal(await status(), 'review');
});

test('a close without a key fences delayed and same-second opens and stale review snapshots', async () => {
  const when = at(3);
  const close = {
    action: 'closed', pull_request: pr(1, when, { state: 'closed', title: 'No references' }),
  };
  await processEvent(['pull_request', close]);
  assert.equal((await processEvent(open(pr(1, at(2))))).state, 'ignored');
  assert.equal((await processEvent(open(pr(1, when)))).state, 'ignored');
  assert.equal(await Link.countDocuments(), 0);
  assert.equal(await status(), 'backlog');

  const p = pr(2, at(4));
  await processEvent(open(p));
  const closed = pr(2, at(5), { state: 'closed', title: 'Newer title' });
  await processEvent(['pull_request', { action: 'closed', pull_request: closed }]);
  await processEvent(['pull_request_review', {
    action: 'submitted', pull_request: { ...p, updated_at: closed.updated_at },
    review: { id: 51, state: 'changes_requested', submitted_at: at(6), user: { login: 'hal' } },
  }]);
  const link = await Link.findOne();
  assert.equal(link.state, 'closed');
  assert.equal(link.title, 'Newer title');
  assert.equal(await status(), 'review');
});

test('a committed review on the same second suppresses a late open without losing the review', async () => {
  const when = at(2);
  const p = pr(1, when);
  await processEvent(['pull_request_review', {
    action: 'submitted', pull_request: p,
    review: { id: 61, state: 'changes_requested', submitted_at: when, user: { login: 'hal' } },
  }]);
  assert.equal(await status(), 'in-progress');
  await processEvent(open(p));
  assert.equal(await status(), 'in-progress');
  assert.equal((await Link.findOne()).review, 'changes_requested');
  assert.equal(await Activity.countDocuments({ kind: 'issue.moved' }), 1);
});

test('CI arriving before a PR or a new head reconciles without retroactive automation', async () => {
  const p = pr(1, at(2));
  const sha = p.head.sha;
  assert.equal((await processEvent(run(sha, 'test', 4, 'failure', 1))).state, 'ignored');
  await processEvent(open(p));
  const first = await Link.findOne();
  assert.equal(first.ci, 'failure');
  assert.equal(first.warning, false);
  assert.equal(await status(), 'review');

  const next = 'd'.repeat(40);
  await processEvent(['status', { sha: next, context: 'audit', id: 21, state: 'error', created_at: at(4) }]);
  await processEvent(['status', { sha: next, context: 'audit', id: 20, state: 'success', created_at: at(3) }]);
  await processEvent(run(next, 'lint', 5, 'success', 4));
  const sync = { ...p, updated_at: at(5), head: { ...p.head, sha: next } };
  await processEvent(['pull_request', { action: 'synchronize', pull_request: sync }]);
  const second = await Link.findOne();
  assert.equal(second.checks.length, 2);
  assert.equal(second.ci, 'failure');
  assert.equal(second.warning, false);
  await processEvent(['status', { sha: next, context: 'audit', id: 22, state: 'success', created_at: at(6) }]);
  assert.equal((await Link.findOne()).ci, 'success');
  assert.equal(await Activity.countDocuments(), 1);
});

test('an incomplete CI replay cannot claim success and hidden links do not consume visible capacity', async () => {
  const p = pr(1, at(4));
  await Link.collection.insertMany(Array.from({ length: 104 }, () => ({
    project, repoId, issue: new ObjectId(), number: 1, hidden: true,
  })));
  await Delivery.collection.insertMany(Array.from({ length: 101 }, (_, i) => ({
    project, repoId, installationId, generation: conn.generation, delivery: randomUUID(), kind: 'check_run',
    data: { sha: p.head.sha, check: 'run:16:Build', checkId: i + 1, ci: 'success' },
    state: 'ignored', at: new Date(clock + i),
  })));
  await processEvent(open(p));
  const link = await Link.findOne({ issue: issue._id });
  assert.equal(link.ciPartial, true);
  assert.equal(link.ci, 'unknown');
  assert.equal(link.checks[0].id, 101);
});

test('a same-second merge advances its own PR while a competing PR cannot win a tie', async () => {
  const when = at(1);
  const p = pr(1, when);
  await processEvent(open(p));
  assert.equal(await status(), 'review');
  const competing = await processEvent(merge(pr(2, when)));
  assert.match(competing.results[0].message, /newer automation/);
  assert.equal(await status(), 'review');
  await processEvent(merge(p));
  assert.equal(await status(), 'done');
  await processEvent(open(p));
  assert.equal(await status(), 'done');
  assert.equal(await Activity.countDocuments({ kind: 'issue.moved' }), 2);
});

const build = (sha, suite, id, conclusion, n, extra = {}) => ['check_run', {
  action: 'completed', check_run: {
    app: { id: 16 }, check_suite: { id: suite }, id, name: 'build', head_sha: sha,
    conclusion, completed_at: at(n), ...extra,
  },
}];

for (const replay of [false, true]) {
  const source = replay ? 'historical replay' : 'live delivery';
  async function processBuilds(p, inputs) {
    if (!replay) await processEvent(open(p));
    for (const input of inputs) await processEvent(input);
    if (replay) await processEvent(open(p));
    return Link.findOne({ number: p.number }).lean();
  }

  test(source + ' keeps independent build checks for the same app, SHA and job name', async () => {
    const p = pr(1, at(1)), sha = p.head.sha;
    const link = await processBuilds(p, [build(sha, 31, 1, 'failure', 2), build(sha, 32, 2, 'success', 3)]);
    assert.equal(link.ci, 'failure');
    assert.equal(link.warning, !replay);
    assert.deepEqual(link.checks.map(c => c.id).sort(), [1, 2]);
    await processEvent(build(sha, 31, 3, 'success', 5));
    const fixed = await Link.findOne();
    assert.equal(fixed.ci, 'success');
    assert.equal(fixed.warning, false);
    assert.deepEqual(fixed.checks.map(c => c.id).sort(), [2, 3]);
  });

  for (const reverse of [false, true]) test(source + ' orders overlapping attempts by run, ' +
    (reverse ? 'newest first' : 'oldest first'), async () => {
    const p = pr(1, at(1)), sha = p.head.sha;
    const inputs = [
      build(sha, 31, 1, 'failure', 8, { started_at: at(2) }),
      build(sha, 31, 2, 'success', 5, { started_at: at(3) }),
    ];
    const link = await processBuilds(p, reverse ? inputs.reverse() : inputs);
    assert.deepEqual(link.checks.map(c => c.id), [2]);
    assert.equal(link.ci, 'success');
    assert.equal(link.warning, false);
    await processEvent(build(sha, 31, 4, 'failure', 10));
    await processEvent(build(sha, 31, 3, 'success', 11));
    assert.equal((await Link.findOne()).ci, 'failure');
  });
}

test('incomplete identities and contradictory terminal evidence cannot turn CI green', async () => {
  const p = pr(1, at(1)), sha = p.head.sha;
  await processEvent(open(p));
  await processEvent(build(sha, 31, 1, 'failure', 2, { check_suite: null }));
  await processEvent(build(sha, 32, 2, 'success', 3, { check_suite: null }));
  assert.equal((await Link.findOne()).ci, 'unknown');
  const { checkSnapshot } = require('../services/engineering');
  const rows = ['failure', 'success'].map(result => checkSnapshot(build(sha, 31, 3, result, 4)[1].check_run));
  for (const order of [rows, [...rows].reverse()]) assert.equal(ciState(latest(order)), 'unknown');
});

const decision = (p, id, n, state, login = 'hal', commit = p.head.sha) => ['pull_request_review', {
  action: state === 'dismissed' ? 'dismissed' : 'submitted', pull_request: p,
  review: { id, state, submitted_at: at(n), user: { login }, commit_id: commit },
}];

for (const reverse of [false, true]) test('review decisions survive repeated comments, ' +
  (reverse ? 'comments first' : 'decision first'), async () => {
  const p = pr(1, at(1));
  await processEvent(open(p));
  const rows = [decision(p, 1, 2, 'changes_requested'), decision(p, 2, 3, 'commented'),
    decision(p, 3, 4, 'commented')];
  for (const row of reverse ? rows.reverse() : rows) await processEvent(row);
  const link = await Link.findOne();
  assert.equal(link.review, 'changes_requested');
  assert.equal(link.reviews.length, 1);
  assert.equal(await status(), 'in-progress');
  await processEvent(decision(p, 4, 5, 'approved'));
  await processEvent(decision(p, 5, 6, 'changes_requested', 'gia'));
  assert.equal((await Link.findOne()).review, 'changes_requested');
  await processEvent(decision(p, 5, 6, 'dismissed', 'gia'));
  await processEvent(decision(p, 5, 6, 'changes_requested', 'gia'));
  assert.equal((await Link.findOne()).review, 'approved');
});

test('a dismissal cannot erase a newer decision or carry a decision across head changes', async () => {
  const p = pr(1, at(1));
  await processEvent(open(p));
  await processEvent(decision(p, 1, 2, 'changes_requested'));
  await processEvent(decision(p, 2, 3, 'approved'));
  await processEvent(decision({ ...p, updated_at: at(4) }, 1, 2, 'dismissed'));
  assert.equal((await Link.findOne()).review, 'approved');
  const sync = { ...p, updated_at: at(5), head: { ...p.head, sha: 'c'.repeat(40) } };
  await processEvent(['pull_request', { action: 'synchronize', pull_request: sync }]);
  await processEvent(decision(sync, 1, 2, 'changes_requested', 'hal', p.head.sha));
  assert.equal((await Link.findOne()).review, 'pending');
  assert.equal((await Link.findOne()).reviews.length, 0);
});

test('snapshot reduction separates workflows and lets explicit attempts outrank creation and finish times', () => {
  const { checkSnapshot } = require('../services/engineering');
  const row = (id, workflow, conclusion, attempt) => checkSnapshot({
    id, name: 'build', app: { id: 16 }, check_suite: { id: 31 }, workflow_id: workflow,
    run_attempt: attempt, conclusion, completed_at: at(id),
  });
  const rows = [row(5, 11, 'success', 1), row(4, 11, 'failure', 2), row(6, 12, 'success', 1)];
  for (const order of [rows, [...rows].reverse()]) {
    const checks = latest(order);
    assert.deepEqual(checks.map(c => c.id).sort(), [4, 6]);
    assert.equal(ciState(checks), 'failure');
  }
});

test('a live 101st context cannot leave 100 green checks looking complete', async () => {
  const p = pr(1, at(1));
  await processEvent(open(p));
  const checks = Array.from({ length: 100 }, (_, i) => ({
    id: i + 1, key: 'status:job' + i, value: 'success', at: +new Date(at(2)),
  }));
  await Link.updateOne({ number: 1 }, { $set: { checks, ci: 'success' } });
  await processEvent(build(p.head.sha, 31, 101, 'failure', 3));
  const link = await Link.findOne();
  assert.equal(link.ciPartial, true);
  assert.equal(link.checks.length, 100);
  assert.equal(link.ci, 'failure');
  await processEvent(build(p.head.sha, 31, 102, 'success', 4));
  assert.equal((await Link.findOne()).ci, 'unknown');
});

test('unscoped partial and completed records are deterministic even when interleaved', () => {
  const initial = { key: 'run:16:build', id: 1, value: 'success', at: 1 };
  const pending = { ...initial, id: 2, value: 'pending', at: 2 };
  const result = { ...pending, value: 'failure', at: 3 };
  assert.equal(ciState(latest([initial, pending, result])), 'failure');
  assert.equal(ciState(latest([result, pending, initial])), 'failure');
});
