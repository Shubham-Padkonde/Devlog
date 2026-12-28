const mongoose = require('mongoose');
const { createHmac } = require('node:crypto');
const { z } = require('zod');
const { projectFor, fail, id } = require('./access');
const Issue = require('../models/Issue');
const list = require('./issueList');
const { columns, statusKey } = require('./workflow');

const key = z.tuple([z.union([z.number(), z.string()]), id]);
module.exports = async function board(req, res) {
  const { cursor, lane, limit, ...params } = list.query
    .extend({
      projectId: id,
      lane: statusKey.optional(),
      limit: z.coerce.number().int().min(1).max(60).default(20),
    })
    .parse(req.method === 'POST' ? req.body : req.query);
  if (Boolean(cursor) !== Boolean(lane)) fail(400, 'Supply the column and its page cursor.');
  const result = await mongoose.connection.transaction(
    async (session) => {
      const project = await projectFor(req.user, params.projectId, false, session);
      const ids = columns(project).map((c) => c.id);
      const filter = await list.buildFilter(params, [project], req.user, session, false);
      const counts = {};
      let occupancy;
      const nextByLane = {};
      const items = [];
      const sort = params.sort || 'manual';
      const manual = sort === 'manual';
      const dir = sort === 'new' ? -1 : 1;
      const field = manual ? 'order' : 'rank';
      if (lane && !ids.includes(lane)) fail(409, 'Refresh the board to see its current columns.');
      if (!lane) {
        const totals = await Issue.aggregate([
          { $match: filter },
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ]).session(session);
        for (const row of totals) counts[row._id] = row.count;
        if (columns(project).some((c) => c.wip) && Object.keys(filter).length > 1) {
          const all = await Issue.aggregate([
            { $match: { project: project._id } },
            { $group: { _id: '$status', count: { $sum: 1 } } },
          ]).session(session);
          occupancy = Object.fromEntries(all.map((row) => [row._id, row.count]));
        }
      }
      for (const status of lane ? [lane] : ids) {
        if (!lane && !counts[status]) continue;
        const sign = (text) =>
          createHmac('sha256', process.env.JWT_SECRET)
            .update(JSON.stringify(['lane-v1', req.user.id, params, sort, project.revision, status, text]))
            .digest('base64url');
        const pipeline = [{ $match: { $and: [filter, { status }] } }];
        if (!manual) pipeline.push({ $set: list.sortFields(sort, ids) });
        if (cursor) {
          const [text, mac, extra] = cursor.split('.');
          if (!mac || extra !== undefined) fail(400, 'Invalid page cursor.');
          if (mac !== sign(text)) fail(409, 'Board changed. Refresh the column.');
          const [rank, bound] = key.parse(JSON.parse(Buffer.from(text, 'base64url')));
          pipeline.push({
            $match: {
              $or: [
                { [field]: { $gt: rank } },
                { [field]: rank, _id: { [dir === 1 ? '$gt' : '$lt']: new mongoose.Types.ObjectId(bound) } },
              ],
            },
          });
        }
        pipeline.push(
          { $sort: { [field]: 1, _id: dir } },
          { $limit: limit + 1 },
          { $project: { ...list.projection, [field]: 1 } }
        );
        const rows = await Issue.aggregate(pipeline).session(session);
        if (rows.length > limit) {
          rows.pop();
          const last = rows.at(-1);
          const text = Buffer.from(JSON.stringify([last[field], last._id])).toString('base64url');
          nextByLane[status] = text + '.' + sign(text);
        }
        for (const row of rows) {
          delete row.rank;
          items.push(row);
        }
      }
      await Issue.populate(items, {
        path: 'assignee',
        select: 'name avatar',
        options: { session, lean: true },
      });
      return {
        items,
        counts,
        occupancy,
        nextByLane,
        revision: project.revision,
        revisions: { [project.id]: project.revision },
      };
    },
    { readConcern: { level: 'snapshot' } }
  );
  res.json(result);
};
