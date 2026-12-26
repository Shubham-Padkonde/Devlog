const { createHash } = require('node:crypto');
const mongoose = require('mongoose');
const { z } = require('zod');
const Issue = require('../models/Issue');
const Project = require('../models/Project');
const { id, search, escape, fail, projectFor } = require('./access');

const statuses = Issue.schema.path('status').enumValues;
const priorities = Issue.schema.path('priority').enumValues;
const query = z.strictObject({
  projectId: id.optional(),
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(60),
  sort: z.enum(['manual', 'priority', 'due', 'new']).optional(),
  status: z.enum(statuses).optional(),
  priority: z.enum(priorities).optional(),
  assignee: id.optional(),
  q: search.optional(),
});
const cursor = z.strictObject({
  snapshot: z.string(),
  rank: z.union([z.number(), z.string()]),
  position: z.number(),
  id,
});

// Normalize into (rank, position, _id). Only manual order needs a column position.
function sortFields(sort) {
  switch (sort) {
    case 'priority':
      return { rank: { $indexOfArray: [[...priorities].reverse(), '$priority'] } };
    case 'due':
      return { rank: { $cond: [{ $gt: ['$due', ''] }, '$due', '~'] } };
    case 'new':
      return { rank: { $multiply: [-1, { $toLong: { $ifNull: ['$createdAt', { $toDate: '$_id' }] } }] } };
    default:
      return { rank: { $indexOfArray: [statuses, '$status'] }, position: { $ifNull: ['$order', 0] } };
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
  const { cursor: value, limit, ...params } = query.parse(req.query);
  const sort = params.sort || (mine ? 'new' : 'manual');
  const user = req.user;
  const page = await mongoose.connection.transaction(
    async (session) => {
      const projects = mine
        ? await Project.find({ members: user._id }).sort('_id').select('revision').session(session)
        : [await projectFor(user, params.projectId, false, session)];
      const revisions = Object.fromEntries(projects.map((p) => [p.id, p.revision]));
      // Never stitch together pages from different filters, memberships or board revisions.
      const snapshot = createHash('sha256')
        .update(JSON.stringify([user.id, mine, params, revisions]))
        .digest('base64url');
      const filter = { project: { $in: projects.map((p) => p._id) } };
      if (mine) filter.assignee = user._id;
      else if (params.assignee) filter.assignee = new mongoose.Types.ObjectId(params.assignee);
      for (const key of ['priority', 'status']) if (params[key]) filter[key] = params[key];
      if (params.q) {
        const pattern = new RegExp(escape(params.q), 'i');
        filter.$or = [{ title: pattern }, { issueId: pattern }, { label: pattern }];
      }
      const newest = sort === 'new';
      const [result] = await Issue.aggregate([
        { $match: filter },
        {
          $project: {
            title: 1,
            issueId: 1,
            priority: 1,
            project: 1,
            assignee: 1,
            status: 1,
            order: 1,
            due: 1,
            label: 1,
            createdAt: 1,
            commentCount: { $size: { $ifNull: ['$comments', []] } },
          },
        },
        {
          $facet: {
            counts: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
            items: [
              { $set: { position: 0, ...sortFields(sort) } },
              ...after(value, snapshot, newest),
              { $sort: { rank: 1, position: 1, _id: newest ? -1 : 1 } },
              { $limit: limit + 1 },
            ],
          },
        },
      ]).session(session);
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
