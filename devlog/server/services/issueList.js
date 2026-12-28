const { createHash } = require('node:crypto');
const mongoose = require('mongoose');
const { z } = require('zod');
const Issue = require('../models/Issue');
const Project = require('../models/Project');
const Review = require('../models/Review');
const { id, search, escape, fail, projectFor } = require('./access');

const { statusKey, categories: defaults, columns } = require('./workflow');
const priorities = ['low', 'medium', 'high', 'critical'];
const person = z.union([id, z.literal('me')]);
const filters = z.strictObject({
  sort: z.enum(['manual', 'priority', 'due', 'new']).optional(),
  status: statusKey.optional(),
  priority: z.enum(priorities).optional(),
  assignee: z.union([person, z.literal('none')]).optional(),
  reviewer: person.optional(),
  label: z.string().trim().min(1).max(30).optional(),
  type: z.enum(['Task', 'Bug', 'Story', 'Epic']).optional(),
  due: z.iso.date().optional(),
  blocked: z.enum(['yes', 'no', 'week']).optional(),
  q: search.optional(),
});
const query = filters.extend({
  projectId: id.optional(),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(60),
});

const projection = {
  title: 1, issueId: 1, originalKey: 1, priority: 1, project: 1, assignee: 1, status: 1,
  order: 1, due: 1, label: 1, labels: 1, createdAt: 1, __v: 1, blockedSince: 1, parent: 1,
  type: { $ifNull: ['$type', 'Task'] }, category: { $ifNull: ['$category', '$status'] },
  commentCount: { $ifNull: ['$commentCount', { $size: { $ifNull: ['$comments', []] } }] },
};
function workflow(project) {
  return columns(project).map((lane) => lane.id);
}

async function buildFilter(params, projects, user, session, mine = false) {
  const filter = { project: { $in: projects.map((p) => p._id) } };
  const resolve = (value) => value === 'me' ? user._id : new mongoose.Types.ObjectId(value);
  if (mine) filter.assignee = user._id;
  else if (params.assignee) filter.assignee = params.assignee === 'none' ? null : resolve(params.assignee);
  for (const key of ['priority', 'due']) if (params[key]) filter[key] = params[key];
  if (params.status) {
    // Across projects, the same reporting category can have many differently
    // named columns. Preserve exact project and legacy custom-column links.
    if (mine && defaults.includes(params.status)) {
      filter.$expr = { $eq: [projection.category, params.status] };
    } else {
      if (!defaults.includes(params.status)) {
        const matching = projects.filter((p) => workflow(p).includes(params.status));
        if (!matching.length) fail(400, 'Unknown status.');
        if (matching.length > 1) fail(400, 'Ambiguous column. Choose a status category instead.');
      }
      filter.status = params.status;
    }
  }

  const conditions = [];
  if (params.type) conditions.push(params.type === 'Task'
    ? { type: { $in: ['Task', null] } } : { type: params.type });
  if (params.label) conditions.push({ $or: [
    { labels: params.label },
    { 'labels.0': { $exists: false }, label: params.label },
  ] });
  if (params.blocked) {
    const monday = new Date();
    monday.setUTCHours(0, 0, 0, 0);
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
    filter.blockedSince = params.blocked === 'week' ? { $gte: monday }
      : params.blocked === 'yes' ? { $ne: null } : null;
  }
  if (params.reviewer) {
    const matches = await Review.distinct('issue', {
      project: filter.project, reviewer: resolve(params.reviewer), status: 'open',
    }).session(session);
    conditions.push({ _id: { $in: matches } });
  }
  if (params.q) {
    const pattern = new RegExp(escape(params.q), 'i');
    conditions.push({ $or: [
      { title: pattern }, { issueId: pattern }, { originalKey: pattern }, { label: pattern }, { labels: pattern },
    ] });
  }
  if (conditions.length) filter.$and = conditions;
  return filter;
}

const cursor = z.strictObject({
  snapshot: z.string(),
  rank: z.union([z.number(), z.string()]),
  position: z.number(),
  id,
});

// Normalize into (rank, position, _id). Only manual order needs a column position.
function sortFields(sort, statuses = defaults, group = '$status') {
  switch (sort) {
    case 'priority':
      return { rank: { $indexOfArray: [[...priorities].reverse(), '$priority'] } };
    case 'due':
      return { rank: { $cond: [{ $gt: ['$due', ''] }, '$due', '~'] } };
    case 'new':
      return { rank: { $multiply: [-1, { $toLong: { $ifNull: ['$createdAt', { $toDate: '$_id' }] } }] } };
    default:
      return { rank: { $indexOfArray: [statuses, group] }, position: { $ifNull: ['$order', 0] } };
  }
}

function after(value, snapshot, newest) {
  if (!value) return [];
  let bound;
  try {
    bound = cursor.parse(JSON.parse(Buffer.from(value, 'base64url').toString()));
  } catch {
    fail(400, 'Invalid page cursor.');
  }
  if (bound.snapshot !== snapshot) fail(409, 'Results changed. Refresh the list.');
  const { rank, position, id } = bound;
  return [
    {
      $match: {
        $or: [
          { rank: { $gt: rank } },
          { rank, position: { $gt: position } },
          { rank, position, _id: { [newest ? '$lt' : '$gt']: new mongoose.Types.ObjectId(id) } },
        ],
      },
    },
  ];
}

module.exports = async function list(req, res, mine) {
  const { cursor: value, limit, ...params } = query.parse(req.method === 'POST' ? req.body : req.query);
  const sort = params.sort || (mine ? 'new' : 'manual');
  const user = req.user;
  const page = await mongoose.connection.transaction(
    async (session) => {
      const projects = mine
        ? await Project.find({ members: user._id }).sort('_id').select('revision workflow').session(session)
        : [await projectFor(user, params.projectId, false, session)];
      const revisions = Object.fromEntries(projects.map((p) => [p.id, p.revision]));
      // Never stitch together pages from different filters, memberships or board revisions.
      const snapshot = createHash('sha256')
        .update(JSON.stringify([user.id, mine, params, revisions]))
        .digest('base64url');
      const filter = await buildFilter(params, projects, user, session, mine);
      const newest = sort === 'new';
      const group = mine ? '$category' : '$status';
      const rank = sortFields(sort, mine ? defaults : workflow(projects[0]), group);
      const results = Issue.aggregate([
        { $match: filter },
        { $project: projection },
        {
          $facet: {
            counts: [{ $group: { _id: group, count: { $sum: 1 } } }],
            items: [
              { $set: { position: 0, ...rank } },
              ...after(value, snapshot, newest),
              { $sort: { rank: 1, position: 1, _id: newest ? -1 : 1 } },
              { $limit: limit + 1 },
            ],
          },
        },
      ]).session(session);
      // Unanchored substrings must inspect the project. Avoid trials of every
      // project index for a rare match, including the multikey dependency index.
      // Let MongoDB plan normally when a more selective index can help.
      if (params.q && !mine && !params.status && !params.reviewer && !params.assignee && !params.blocked) {
        results.hint({ project: 1, _id: -1 });
      }
      const [result] = await results;
      const { items } = result;
      const counts = Object.fromEntries(result.counts.map((c) => [c._id, c.count]));
      let next = null;
      if (items.length > limit) {
        items.pop();
        const { rank, position, _id } = items.at(-1);
        next = Buffer.from(JSON.stringify({ snapshot, rank, position, id: _id })).toString('base64url');
      }
      for (const item of items) {
        delete item.rank;
        delete item.position;
      }
      await Issue.populate(items, {
        path: 'assignee',
        select: 'name avatar',
        options: { session, lean: true },
      });
      return { items, counts, revisions, revision: mine ? undefined : projects[0].revision, next };
    },
    { readConcern: { level: 'snapshot' } }
  );
  res.json(page);
};

Object.assign(module.exports, { filters, query, buildFilter, projection, sortFields, workflow });
