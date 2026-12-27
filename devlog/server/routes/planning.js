const mongoose = require('mongoose');
const { Router } = require('express');
const { z } = require('zod');
const { projectFor, id, name, isViewer, fail, escape, search } = require('../services/access');
const { findSprint, hasCarryover, plan, transition, scope, rank, stale, tail } = require('../services/planning');
const write = require('../services/write');
const { sumHundredths, fromHundredths } = require('../services/estimates');
const Sprint = require('../models/Sprint');
const Fact = require('../models/SprintFact');
const Issue = require('../models/Issue');

const router = Router({ mergeParams: true });
const version = z.int().nonnegative();
const estimate = max => z.number().min(0).max(max).refine(v => Math.round(v * 100) / 100 === v).nullable();
const metadata = {
  name, description: z.string().trim().max(2000).default(''), goal: z.string().trim().min(1).max(300),
  startDate: z.iso.date(), endDate: z.iso.date(), capacity: estimate(1000000).default(null),
};
const action = (verb, shape) => z.strictObject({ action: z.literal(verb), expectedRevision: version, ...shape });
const form = z.discriminatedUnion('action', [
  action('toggle', { enabled: z.boolean() }),
  action('create', metadata),
  action('edit', { sprint: id, ...metadata }),
  action('start', { sprint: id }),
  action('cancel', { sprint: id }),
  action('close', { sprint: id, destination: id.nullable().optional() }),
  action('plan', {
    items: z.array(z.strictObject({ id, expectedVersion: version })).min(1).max(50)
      .refine(rows => new Set(rows.map(i => i.id)).size === rows.length),
    change: z.strictObject({
      sprint: id.nullable().optional(), points: estimate(1000).optional(), hours: estimate(10000).optional(),
      before: id.optional(), after: id.optional(),
    }).refine(c => Object.keys(c).length && !(c.before && c.after)),
  }),
]);

async function writable(req, input, session) {
  const p = await projectFor(req.user, req.params.id, input.action !== 'plan', session);
  if (isViewer(p, req.user)) fail(403, 'Viewers cannot plan work.');
  return p;
}

router.post('/', async (req, res) => {
  const input = form.parse(req.body);
  const { action, expectedRevision, sprint: sprintId, ...details } = input;
  if (action === 'plan' && (input.change.before || input.change.after) && input.items.length !== 1)
    fail(400, 'Reorder one issue at a time.');
  if (input.startDate) {
    const days = (Date.parse(input.endDate) - Date.parse(input.startDate)) / 86400000 + 1;
    if (!(days >= 1 && days <= 90)) fail(400, 'Choose a sprint duration of 1 to 90 days.');
  }
  const resource = await write(req, async session => {
    const p = await writable(req, input, session);
    let sprint = sprintId && await findSprint(p._id, sprintId, session);
    if (sprint?.state === 'closed') {
      if (action === 'close' && (String(sprint.destination ?? null) === String(input.destination) ||
          !await hasCarryover(p._id, sprint._id, session)))
        return { project: p, resource: sprint.id };
      fail(409, 'A closed sprint cannot be changed.');
    }
    if (expectedRevision !== p.revision) stale();
    if (action !== 'toggle' && !p.planning) fail(409, 'Enable planning first.');
    p.revision++;
    // Lock the shared revision before reading scope or choosing adjacent ranks.
    if (action === 'toggle') {
      if (!input.enabled && await Sprint.exists({ project: p._id, state: 'active' }).session(session))
        fail(409, 'Complete the active sprint before turning off planning.');
      p.planning = input.enabled;
    }
    await p.save({ session });
    if (action === 'toggle' && p.planning) {
      // Append issues created while planning was off behind the saved priority.
      const offset = Math.max(0, await tail(p._id, null, session));
      await Issue.updateMany({ project: p._id, planOrder: null }, [{ $set: {
        planOrder: { $add: [offset, { $multiply: [1024, { $convert: {
          input: { $arrayElemAt: [{ $split: ['$issueId', '-'] }, 1] }, to: 'double', onError: 0, onNull: 0,
        } }] }] },
      } }], { session, timestamps: false, updatePipeline: true });
    } else if (action === 'create' || action === 'edit') {
      sprint ??= new Sprint({ project: p._id });
      sprint.set(details);
      await sprint.save({ session });
    } else if (action === 'plan') await plan(p, input, req.user._id, session);
    else if (sprint) await transition(p, sprint, input, req.user._id, session);
    return { project: p, resource: sprint?.id ?? p.id };
  });
  await writable(req, input);
  res.json({ id: resource });
});

function read(path, handler) {
  router.get(path, async (req, res) => {
    const data = await mongoose.connection.transaction(async session => {
      const p = await projectFor(req.user, req.params.id, false, session);
      return { project: p._id, projectRevision: p.revision, ...await handler(p, req.query, session) };
    }, { readConcern: { level: 'snapshot' } });
    res.json(data);
  });
}

const summary = {
  _id: '$sprint', total: { $sum: 1 },
  done: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$category', '$status'] }, 'done'] }, 1, 0] } },
  points: sumHundredths('$points'), hours: sumHundredths('$hours'),
  unestimated: { $sum: { $cond: [{ $isNumber: '$points' }, 0, 1] } },
};

read('/', async (p, query, session) => {
  const project = p._id;
  const sprints = await Sprint.find({ project }).sort({ createdAt: -1, _id: -1 }).session(session).lean();
  const scopeIds = sprints.filter(s => s.state !== 'closed').map(s => s._id);
  const live = scopeIds.length ? await Issue.aggregate([
    { $match: { project, sprint: { $in: scopeIds } } },
    { $group: { ...summary, unassigned: { $sum: { $cond: ['$assignee', 0, 1] } } } },
  ]).session(session) : [];
  const closed = sprints.length > scopeIds.length ? await Fact.aggregate([
    { $match: { project, kind: 'finish' } },
    { $group: { ...summary, unassigned: { $sum: { $cond: ['$unassigned', 1, 0] } } } },
  ]).session(session) : [];
  const totals = new Map([...live, ...closed].map(({ _id, points, hours, ...values }) => [
    String(_id), { ...values, points: fromHundredths(points), hours: fromHundredths(hours) },
  ]));
  const order = { active: 0, planned: 1, closed: 2 };
  return {
    enabled: !!p.planning, backlogTotal: await Issue.countDocuments(scope(project, null)).session(session),
    sprints: sprints.sort((a,b) => order[a.state] - order[b.state]).map(s => {
      const counts = totals.get(String(s._id)) ?? { total: 0, done: 0, points: 0, hours: 0, unassigned: 0, unestimated: 0 };
      // Hide legacy placeholder destinations so an unrelated plan can be cancelled.
      if (s.state === 'closed' && counts.total === counts.done) s.destination = null;
      return { ...s, ...counts };
    }),
  };
});

const list = z.strictObject({
  sprint: z.union([id, z.literal('backlog')]).default('backlog'), q: search.optional(),
  revision: z.coerce.number().int().nonnegative().optional(), group: z.literal('epic').optional(),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
});
const visible = { issueId: 1, title: 1, type: 1, category: 1, status: 1, priority: 1,
  __v: 1, sprint: 1, release: 1, assignee: 1, points: 1, hours: 1, parent: 1, planOrder: 1 };

read('/items', async (p, query, session) => {
  const { sprint, q, revision, page, group } = list.parse(query);
  if (!p.planning || (revision !== undefined && revision !== p.revision)) stale();
  const project = p._id;
  const target = sprint === 'backlog' ? null : await findSprint(project, sprint, session);
  if (target?.state === 'closed') fail(409, 'Open the sprint report to view closed work.');
  const match = scope(project, target?._id ?? null);
  if (q) match.$or = ['issueId', 'originalKey', 'title'].map(key => ({ [key]: new RegExp(escape(q), 'i') }));
  let total;
  const paginate = [{ $skip: 50 * (page - 1) }, { $limit: 50 }];
  let selection = match;
  if (!group) {
    // Keep the count and ordered IDs in the same index walk. Loading the
    // complete records before skipping made deep pages expensive.
    const [pageData] = await Issue.aggregate([
      { $match: match }, { $sort: rank }, { $project: { _id: 1 } },
      { $facet: { ids: paginate, totals: [{ $count: 'n' }] } },
    ]).session(session);
    total = pageData.totals[0]?.n ?? 0;
    selection = { project, _id: { $in: pageData.ids.map(row => row._id) } };
  } else total = await Issue.countDocuments(match).session(session);
  const pipeline = [{ $match: selection }, { $sort: rank }, { $project: visible }];
  // Only walk the current page unless the user explicitly requests global grouping.
  pipeline.push(
    { $graphLookup: { from: 'issues', startWith: '$parent', connectFromField: 'parent', connectToField: '_id',
      as: 'parents', restrictSearchWithMatch: { project }, depthField: 'depth' } },
    { $set: { epic: { $cond: [{ $eq: ['$type', 'Epic'] }, '$$ROOT', { $first: { $filter: {
      input: { $sortArray: { input: '$parents', sortBy: { depth: 1 } } }, cond: { $eq: ['$$this.type', 'Epic'] },
    } } }] } } },
    { $project: { ...visible, 'epic._id': 1, 'epic.issueId': 1, 'epic.title': 1 } },
  );
  pipeline.push({ $set: { category: { $ifNull: ['$category', '$status'] } } });
  if (group) pipeline.push({ $sort: { 'epic.issueId': 1, ...rank } }, ...paginate);
  const items = await Issue.aggregate(pipeline).session(session);
  return { total, page, items };
});

module.exports = router;
