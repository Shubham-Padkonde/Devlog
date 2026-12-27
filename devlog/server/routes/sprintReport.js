const mongoose = require('mongoose');
const Issue = require('../models/Issue');
const Sprint = require('../models/Sprint');
const SprintFact = require('../models/SprintFact');
const { id, fail, projectFor } = require('../services/access');
const { sprintMetrics } = require('../services/sprintMetrics');

async function velocity(project, through, session) {
  const closed = await Sprint.find({ project, state: 'closed', closedAt: { $lte: through } })
    .select('name closedAt').sort({ closedAt: -1, _id: -1 }).limit(12).session(session).lean();
  if (!closed.length) return [];
  const results = await SprintFact.aggregate([
    { $match: { project, sprint: { $in: closed.map(s => s._id) }, kind: 'finish', category: 'done' } },
    { $group: {
      _id: '$sprint', completed: { $sum: 1 }, points: { $sum: '$points' },
      unestimated: { $sum: { $cond: [{ $isNumber: '$points' }, 0, 1] } },
    } },
  ]).session(session);
  const values = new Map(results.map(row => [String(row._id), row]));
  return closed.reverse().map(({ _id, name, closedAt }) => {
    const { completed = 0, points = 0, unestimated = 0 } = values.get(String(_id)) || {};
    return { sprint: _id, name, closedAt, completed, points, unestimated };
  });
}

module.exports = async function report(req, res) {
  const result = await mongoose.connection.transaction(async (session) => {
    const project = await projectFor(req.user, req.params.id, false, session);
    const filter = { project: project._id, sprint: id.parse(req.params.sprint) };
    const sprint = await Sprint.findOne({
      _id: filter.sprint, project: filter.project, state: { $in: ['active', 'closed'] },
    }).select('name goal state startDate endDate startedAt closedAt destination').session(session).lean();
    if (!sprint) fail(404, 'No report is available for this sprint.');
    const facts = await SprintFact.find(filter)
      .select('issue issueId kind revision at category points hours blockedMs leadMs cycleMs -_id')
      .sort({ revision: 1, issue: 1 }).session(session).lean();
    if (!facts.some(f => f.kind === 'commit')) fail(409, 'Sprint history is incomplete.');
    const distinct = [...new Set(facts.map(f => String(f.issue)))];
    const issues = await Issue.find({ project: project._id, _id: { $in: distinct } })
      .select(sprint.state === 'closed' ? 'title' : 'title blockedMs blockedSince').session(session).lean();
    const metrics = sprintMetrics(sprint, facts, issues);
    return {
      project: project._id, projectRevision: project.revision, sprint, ...metrics,
      velocity: await velocity(project._id, metrics.observedAt, session),
    };
  }, { readConcern: { level: 'snapshot' } });
  res.json(result);
};
