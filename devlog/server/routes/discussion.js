const router = require('express').Router();
const mongoose = require('mongoose');
const { z } = require('zod');
const { id, issueFor, fail } = require('../services/access');
const { detail } = require('../services/discussion');
const { continuation, token } = require('../services/continuation');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Comment = require('../models/Comment');

const snapshot = (fn) => mongoose.connection.transaction(fn, { readConcern: { level: 'snapshot' } });

router.get('/:id/comments', async (req, res) => {
  const query = z.strictObject({ before: id.optional(), focus: id.optional() }).parse(req.query);
  if (query.before && query.focus) fail(400, 'Choose one comment position.');
  res.json(await snapshot(async (session) => {
    const { issue, project } = await issueFor(req.user, req.params.id, false, session);
    return { project: project._id, projectRevision: project.revision, ...await detail(issue, session, query) };
  }));
});

router.get('/mentions', async (req, res) => {
  const { cursor } = z.strictObject({ cursor: token }).parse(req.query);
  const user = req.user._id;
  res.json(await snapshot(async (session) => {
    const projects = await Project.find({ members: user })
      .select('revision mutedMentions').sort('_id').session(session);
    const muted = projects.filter((p) => p.mutedMentions?.includes(user)).map((p) => p.id);
    const revisions = Object.fromEntries(projects.map((p) => [p.id, p.revision]));
    const active = projects.filter((p) => !p.mutedMentions?.includes(user)).map((p) => p._id);
    const window = continuation(['mentions', user, revisions, muted], cursor, { newestId: true });
    const filter = { project: { $in: active }, mentions: user };
    if (window.after) {
      const { at, key } = window.after;
      filter.$or = [{ createdAt: { $lt: at } }, { createdAt: at, _id: { $lt: key } }];
    }
    const rows = await Comment.find(filter).select('project issue user createdAt')
      .sort({ createdAt: -1, _id: -1 }).limit(window.size + 1).lean().session(session);
    const issues = await Issue.find({ project: { $in: active }, _id: { $in: rows.map((r) => r.issue) } })
      .select('project issueId title').lean().session(session);
    const byId = new Map(issues.map((issue) => [String(issue._id), issue]));
    const items = rows.map(({ _id, project, issue: issueId, user, createdAt }) => {
      const issue = byId.get(String(issueId));
      if (!issue?.project.equals(project)) throw Error('Invalid mention source');
      return { rank: 0, at: createdAt, key: _id, item: { _id, issue, user, createdAt } };
    });
    return { revisions, muted, ...window.page(items) };
  }));
});

// A personal filter is independent of project activity and read receipts.
router.put('/mentions/:project', async (req, res) => {
  const { muted } = z.strictObject({ muted: z.boolean() }).parse(req.body);
  const user = req.user._id;
  const result = await Project.updateOne(
    { _id: id.parse(req.params.project), members: user },
    { [muted ? '$addToSet' : '$pull']: { mutedMentions: user } },
    { timestamps: false, writeConcern: { w: 'majority' } }
  );
  if (!result.matchedCount) fail(404, 'Project unavailable');
  req.io.to('user:' + user).emit('seen');
  res.sendStatus(204);
});

module.exports = router;
