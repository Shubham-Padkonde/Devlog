const router = require('express').Router();
const { z } = require('zod');
const Project = require('../models/Project');
const User = require('../models/User');
const Review = require('../models/Review');
const Issue = require('../models/Issue');
const { projectFor, id, name, text, fail } = require('../services/access');
const write = require('../services/write');

const fields = 'name avatar';
const schema = z.strictObject({
  name,
  description: text.optional(),
  icon: z.enum(['layers', 'box', 'phone', 'pen', 'globe', 'bolt']).optional(),
});
function populate(project) {
  return project.populate('members', fields);
}

router.get('/', async (req, res) => {
  res.json(await populate(Project.find({ members: req.user._id }).sort({ createdAt: -1 })));
});
router.get('/:id', async (req, res) => {
  res.json(await populate(await projectFor(req.user, req.params.id)));
});
router.post('/', async (req, res) => {
  const input = schema.parse(req.body);
  const resource = await write(req, async (session) => {
    const [project] = await Project.create(
      [{ ...input, createdBy: req.user._id, members: [req.user._id] }],
      { session }
    );
    return { project, resource: project.id, events: [{ kind: 'project.created' }] };
  });
  res.status(201).json(await populate(await projectFor(req.user, resource)));
});

router.post('/:id/candidates', async (req, res) => {
  const p = await projectFor(req.user, req.params.id, true);
  const { email } = z
    .strictObject({ email: z.string().trim().toLowerCase().max(254).email() })
    .parse(req.body);
  const match = await User.findOne({ email, _id: { $nin: p.members } }).select(fields);
  res.json(match ? [match] : []);
});

async function change(req, res, handler) {
  const resource = await write(req, async (session) => {
    const project = await projectFor(req.user, req.params.id, true, session);
    const { removed, events } = await handler(project, session);
    project.revision++;
    await project.save({ session });
    return { project, resource: project.id, removed, events };
  });
  res.json(await populate(await projectFor(req.user, resource, true)));
}
router.put('/:id', (req, res) =>
  change(req, res, (p) => {
    const { expectedRevision, ...patch } = schema
      .partial()
      .extend({ expectedRevision: z.int().nonnegative() })
      .parse(req.body);
    if (expectedRevision !== p.revision)
      fail(409, 'Project changed. Review the latest version before saving.');
    p.set(patch);
    return { events: p.isModified() ? [{ kind: 'project.edited' }] : [] };
  })
);
router.delete('/:id', async (req, res) => {
  await write(req, async (session) => {
    const project = await projectFor(req.user, req.params.id, true, session);
    const { expectedRevision } = z
      .strictObject({ expectedRevision: z.int().nonnegative() })
      .parse(req.body);
    if (expectedRevision !== project.revision)
      fail(409, 'Project changed. Review the latest version before deleting.');

    // All project writes touch this document, so a concurrent change invalidates the confirmation.
    await project.deleteOne({ session });
    await Issue.deleteMany({ project: project._id }, { session });
    return { project, resource: project.id, deletedProject: true };
  });
  res.sendStatus(204);
});
router.post('/:id/members', (req, res) =>
  change(req, res, async (p, session) => {
    const { userId } = z.strictObject({ userId: id }).parse(req.body);
    if (p.members.includes(userId)) fail(409, 'Already on this project.');
    if (!(await User.exists({ _id: userId }).session(session))) fail(404, 'User unavailable.');
    p.members.push(userId);
    // A new or returning member starts at admission, without backlog from before access.
    await Project.updateOne({ _id: p._id },
      { $set: { ['seenBy.' + userId]: { revision: p.revision + 1, sequence: 0 } } },
      { session, timestamps: false });
    return { events: [{ kind: 'member.added', subject: userId }] };
  })
);
router.delete('/:id/members/:userId', (req, res) =>
  change(req, res, async (p, session) => {
    const member = id.parse(req.params.userId);
    if (p.createdBy.equals(member)) fail(409, 'The owner must remain a member.');
    if (!p.members.includes(member)) fail(404, 'Member unavailable.');
    p.members.pull(member);
    await Project.updateOne({ _id: p._id }, { $unset: { ['seenBy.' + member]: '' } },
      { session, timestamps: false });
    const assigned = await Issue.find({ project: p._id, assignee: member }).select('_id').session(session);
    const open = { project: p._id, status: 'open', $or: [{ requester: member }, { reviewer: member }] };
    const reviews = await Review.find(open).select('issue reviewer').session(session);
    await Review.updateMany(open, { $set: { status: 'cancelled' } }, { session });
    await Issue.updateMany(
      { project: p._id, assignee: member },
      [{ $set: { assignee: null, ...Issue.versionFields(true) } }],
      { session, updatePipeline: true }
    );
    return {
      removed: member,
      events: [
        { kind: 'member.removed', subject: member },
        ...assigned.map((item) => ({ kind: 'issue.assigned', issue: item._id })),
        ...reviews.map((r) => ({
          kind: 'review.cancelled', issue: r.issue, review: r._id, subject: r.reviewer,
        })),
      ],
    };
  })
);
module.exports = router;
