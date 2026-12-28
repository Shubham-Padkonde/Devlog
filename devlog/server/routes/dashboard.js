const mongoose = require('mongoose');
const { createHash } = require('node:crypto');
const Project = require('../models/Project');
const Issue = require('../models/Issue');

module.exports = async function dashboard(req, res) {
  const snapshot = await mongoose.connection.transaction(
    async (session) => {
      // Check membership on every read. Board, issue and team writes bump revision.
      const projects = await Project.find({ members: req.user._id })
        .session(session)
        .sort({ createdAt: -1, _id: -1 })
        .populate('members', 'name avatar')
        .lean();
      const key = createHash('sha256')
        .update(JSON.stringify(projects.map((p) => [p._id, p.revision])))
        .digest('hex');
      const rows = await req.cache('dl:summary:' + req.user.id + ':' + key, () =>
        Issue.aggregate([
          { $match: { project: { $in: projects.map((p) => p._id) } } },
          {
            $group: {
              _id: { project: '$project', status: { $ifNull: ['$category', '$status'] } },
              count: { $sum: 1 },
              mine: { $sum: { $cond: [{ $eq: ['$assignee', req.user._id] }, 1, 0] } },
            },
          },
        ])
          .session(session)
          .exec()
      );
      const byId = new Map(projects.map((p) => [String(p._id), Object.assign(p, { counts: {} })]));
      let mine = 0;
      for (const row of rows) {
        byId.get(String(row._id.project)).counts[row._id.status] = row.count;
        mine += row.mine;
      }
      return { projects, mine };
    },
    { readConcern: { level: 'snapshot' } }
  );
  res.json(snapshot);
};
