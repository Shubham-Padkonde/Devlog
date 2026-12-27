const router = require('express').Router();
const mongoose = require('mongoose');
const { z } = require('zod');
const { id, search, escape, projectFor, fail, isViewer } = require('../services/access');
const { filters, workflow } = require('../services/issueList');
const write = require('../services/write');
const Project = require('../models/Project');
const User = require('../models/User');
const Issue = require('../models/Issue');
const SavedView = require('../models/SavedView');
const read = (fn) => mongoose.connection.transaction(fn, { readConcern: { level: 'snapshot' } });

router.post('/search', async (req, res) => {
  const { q, recent } = z.strictObject({
    q: search, recent: z.array(id).max(8).default([]),
  }).parse(req.body);
  const data = await read(async (session) => {
    const projects = await Project.find({ members: req.user._id }).select('name members revision')
      .session(session).lean();
    const filter = { project: { $in: projects.map((p) => p._id) } };
    const fields = 'issueId originalKey title project';
    // The native DL namespace can overlap with imported keys. Check the two
    // indexes separately, always keeping the native issue at the top.
    const key = /^DL-([0-9]{1,16})$/i.exec(q);
    if (key) {
      const issueId = 'DL-' + key[1].padStart(3, '0');
      const issue = await Issue.findOne({ ...filter, issueId }).hint({ issueId: 1 })
        .select(fields).session(session).lean();
      if (issue) {
        const aliases = await Issue.find({
          ...filter,
          originalKey: { $in: [q.toUpperCase(), issueId] },
          _id: { $ne: issue._id },
        }).hint({ project: 1, originalKey: 1 }).select(fields).limit(11).session(session).lean();
        return { projects: [], issues: [issue, ...aliases] };
      }
    }
    const pattern = new RegExp(escape(q), 'i');
    const matching = projects.filter((p) => pattern.test(p.name));
    if (q) {
      const assignees = await User.find({
        _id: { $in: projects.flatMap((p) => p.members) }, name: pattern,
      }).select('_id').session(session).lean();
      filter.$or = [
        { issueId: pattern }, { originalKey: pattern }, { title: pattern }, { label: pattern }, { labels: pattern },
        { project: { $in: matching.map((p) => p._id) } }, { assignee: { $in: assignees.map((u) => u._id) } },
      ];
    } else if (recent.length) {
      filter._id = { $in: recent };
    }
    const issues = await Issue.find(filter).sort({ updatedAt: -1, _id: -1 }).limit(12)
      .select(fields).session(session).lean();
    if (!q && recent.length) issues.sort((a, b) => recent.indexOf(String(a._id)) - recent.indexOf(String(b._id)));
    return { projects: q ? matching.slice(0, 5).map((p) => p._id) : [], issues };
  });
  res.json(data);
});

const base = '/projects/:id/views';
const visible = (project, owner) => ({ project: project._id, $or: [{ owner }, { shared: true }] });
router.get(base, async (req, res) => {
  const data = await read(async (session) => {
    const project = await projectFor(req.user, req.params.id, false, session);
    const views = await SavedView.find(visible(project, req.user._id)).sort('name _id').session(session).lean();
    return {
      project: project._id, projectRevision: project.revision,
      views: views.map(({ pinnedBy, ...v }) => ({ ...v, pinned: pinnedBy.some((u) => u.equals(req.user._id)) })),
    };
  });
  res.json(data);
});

// Serialize private changes against membership removal and project deletion.
// Only shared changes should invalidate another member's board cursor.
async function mutate(req, res, perform) {
  const resource = await write(req, async (session) => {
    const project = await projectFor(req.user, req.params.id, false, session);
    const view = await perform(project, session);
    if (view.shared && req.method !== 'PUT') {
      project.revision++;
      await project.save({ session });
    } else {
      await Project.updateOne({ _id: project._id }, { $inc: { __v: 1 } }, { session, timestamps: false });
    }
    return { project, resource: view.id };
  });
  if (req.method === 'DELETE') return res.sendStatus(204);
  const project = await projectFor(req.user, req.params.id);
  if (!await SavedView.exists({ ...visible(project, req.user._id), _id: resource })) fail(404, 'View unavailable.');
  res.status(req.method === 'POST' ? 201 : 200).json({ _id: resource });
}

router.post(base, (req, res) => mutate(req, res, async (project, session) => {
  const input = z.strictObject({
    name: z.string().trim().min(1).max(60), mode: z.enum(['board', 'list']),
    shared: z.boolean().default(false), query: filters,
  }).parse(req.body);
  if (input.shared && isViewer(project, req.user)) fail(403, 'Viewers can save personal views.');
  if (input.query.status && !workflow(project).includes(input.query.status)) fail(400, 'Unknown status.');
  for (const person of [input.query.assignee, input.query.reviewer]) {
    if (person && !['me', 'none'].includes(person) && !project.members.includes(person)) {
      fail(400, 'Choose a current project member.');
    }
  }
  const [view] = await SavedView.create([{ ...input, owner: req.user._id, project: project._id }], { session });
  return view;
}));

router.put(base + '/:viewId/pin', (req, res) => mutate(req, res, async (project, session) => {
  const { pinned } = z.strictObject({ pinned: z.boolean() }).parse(req.body);
  const view = await SavedView.findOneAndUpdate({
    ...visible(project, req.user._id), _id: id.parse(req.params.viewId),
  }, { [pinned ? '$addToSet' : '$pull']: { pinnedBy: req.user._id } }, { session, timestamps: false });
  if (!view) fail(404, 'View unavailable.');
  return view;
}));

router.delete(base + '/:viewId', (req, res) => mutate(req, res, async (project, session) => {
  const view = await SavedView.findOne({ ...visible(project, req.user._id), _id: id.parse(req.params.viewId) })
    .session(session);
  if (!view) fail(404, 'View unavailable.');
  if (view.shared && isViewer(project, req.user)) fail(403, 'Viewers cannot delete shared views.');
  if (!view.owner.equals(req.user._id) && !project.createdBy.equals(req.user._id)) {
    fail(403, 'Only the view creator or project owner can delete this view.');
  }
  await view.deleteOne({ session });
  return view;
}));

module.exports = router;
