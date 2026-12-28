const mongoose = require('mongoose');
const { z } = require('zod');
const Issue = require('../models/Issue');
const Sprint = require('../models/Sprint');
const SprintFact = require('../models/SprintFact');
const { id, fail, projectFor, search } = require('../services/access');
const { replay } = require('../services/sprintMetrics');
const { sumHundredths, fromHundredths } = require('../services/estimates');

const revision = z.coerce.number().int().nonnegative();
const category = ['backlog', 'in-progress', 'review', 'done'];
const query = z.union([
  z.strictObject({ issue: id, revision, after: revision.default(0) }),
  z.strictObject({
    page: z.coerce.number().int().min(1).max(1000000).default(1),
    revision: revision.optional(), at: revision.optional(), q: search.default(''),
    field: z.enum(['all', 'committed', 'added', 'removed', 'scope', 'remaining', 'completed', 'carryover',
      'leadMs', 'cycleMs', 'blockedMs', 'completedPoints', 'throughput', ...category]).default('all'),
  }).refine(q => (q.page === 1 && q.at == null) || q.revision != null)
    .refine(q => q.at == null || ['remaining', 'completed', 'scope', ...category].includes(q.field)),
]);

async function velocity(project, through, session) {
  const closed = await Sprint.find({ project, state: 'closed', closedAt: { $lte: through } })
    .select('name closedAt startDate endDate').sort({ closedAt: -1, _id: -1 }).limit(12).session(session).lean();
  if (!closed.length) return [];
  const results = await SprintFact.aggregate([
    { $match: { project, sprint: { $in: closed.map(s => s._id) }, kind: 'finish', category: 'done' } },
    { $group: {
      _id: '$sprint', completed: { $sum: 1 }, points: sumHundredths('$points'),
      unestimated: { $sum: { $cond: [{ $isNumber: '$points' }, 0, 1] } },
    } },
  ]).session(session);
  const values = new Map(results.map(row => [String(row._id), row]));
  return closed.reverse().map(({ _id, name, closedAt, startDate, endDate }) => {
    const { completed = 0, points = 0, unestimated = 0 } = values.get(String(_id)) || {};
    return { sprint: _id, name, closedAt, startDate, endDate, completed, points: fromHundredths(points), unestimated };
  });
}

// Revision is unique per issue per sprint. Read one extra row to tell if a
// next page exists without scanning or counting the whole issue history.
async function history(filter, { issue, after }, session) {
  const events = await SprintFact.find({ ...filter, issue, revision: { $gt: after } })
    .select('kind revision at category points hours -_id')
    .sort('revision').limit(26).session(session).lean();
  if (!events.length) fail(404, 'No sprint history is available here.');
  const history = events.slice(0, 25);
  return { issue, history, next: events.length > 25 ? history.at(-1).revision : null };
}

function matches(row, field, at) {
  if (field === 'all') return true;
  if (category.includes(field) || at != null) {
    const lane = at != null ? row.sample?.category : row.inScope && row.category;
    if (field === 'scope') return !!lane;
    if (field === 'remaining') return lane && lane !== 'done';
    return lane === (field === 'completed' ? 'done' : field);
  }
  if (field === 'scope') return row.inScope;
  if (field === 'remaining') return row.inScope && !row.completed;
  if (field === 'blockedMs') return row.blockedMs > 0;
  if (field === 'leadMs' || field === 'cycleMs') return row.completed && row[field] != null;
  if (field === 'throughput' || field === 'completedPoints') return row.completed;
  return !!row[field];
}

async function summarize(sprint, project, options, session) {
  const { at, q, field, page } = options;
  const state = replay(sprint, at);
  // Use the revision index and a bounded driver cursor, not an array of all
  // raw changes. The current board only supplies titles and live block clocks.
  const facts = SprintFact.collection.find({ project, sprint: sprint._id }, {
    session, sort: { revision: 1, issue: 1 }, batchSize: 2000,
    projection: { _id: 0, project: 0, sprint: 0, actor: 0, unassigned: 0 },
  });
  for await (const fact of facts) state.write(fact);
  const ids = [...state.items.keys()];
  const issues = [];
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = await Issue.find({ project, _id: { $in: ids.slice(i, i + 1000) } })
      .select(sprint.state === 'closed' ? 'title' : 'title blockedMs blockedSince').session(session).lean();
    issues.push(...chunk);
  }
  const metrics = state.finish(issues);
  if (!metrics.totals.committed) fail(409, 'Sprint history is incomplete.');
  if (at != null && at > metrics.series.at(-1).revision) fail(409, 'Refresh and select an available observation.');
  const term = q.toLowerCase();
  const list = metrics.rows.filter(row => matches(row, field, at) &&
    (!term || (row.issueId + ' ' + (row.title || '')).toLowerCase().includes(term)));
  const pageSize = 20;
  return {
    ...metrics, rows: list.slice((page - 1) * pageSize, page * pageSize), total: list.length, page, pageSize,
    velocity: await velocity(project, metrics.observedAt, session),
  };
}

module.exports = async function report(req, res) {
  const result = await mongoose.connection.transaction(async (session) => {
    const project = await projectFor(req.user, req.params.id, false, session);
    const options = query.parse(req.query);
    const filter = { project: project._id, sprint: id.parse(req.params.sprint) };
    const sprint = await Sprint.findOne({
      _id: filter.sprint, project: filter.project, state: { $in: ['active', 'closed'] },
    }).select('name goal state startDate endDate startedAt closedAt destination').session(session).lean();
    if (!sprint) fail(404, 'No report is available for this sprint.');
    if (options.revision != null && options.revision !== project.revision)
      fail(409, 'Sprint data changed. Refresh before continuing.');
    const details = options.issue ? await history(filter, options, session)
      : { sprint, ...await summarize(sprint, project._id, options, session) };
    return { project: project._id, projectRevision: project.revision, ...details };
  }, { readConcern: { level: 'snapshot' } });
  res.json(result);
};
