const { createHash } = require('node:crypto');
const Project = require('../models/Project');
const Issue = require('../models/Issue');

module.exports = async function dashboard(req, res) {
  // Check membership on every read. Board, issue and team writes bump revision.
  const projects = await Project.find({ members: req.user._id })
    .sort({ createdAt: -1 })
    .populate('members', 'name email avatar')
    .lean();
  const key = createHash('sha256')
    .update(JSON.stringify(projects.map((p) => [p._id, p.revision])))
    .digest('hex');
  const rows = await req.cache('dl:summary:' + req.user.id + ':' + key, () =>
    Issue.aggregate([
      { $match: { project: { $in: projects.map((p) => p._id) } } },
      {
        $group: {
          _id: { project: '$project', status: '$status' },
          count: { $sum: 1 },
          mine: { $sum: { $cond: [{ $eq: ['$assignee', req.user._id] }, 1, 0] } },
        },
      },
    ]).exec()
  );
  const byId = new Map(projects.map((p) => [String(p._id), Object.assign(p, { counts: {} })]));
  let mine = 0;
  for (const row of rows) {
    byId.get(String(row._id.project)).counts[row._id.status] = row.count;
    mine += row.mine;
  }
  res.json({ projects, mine });
};
