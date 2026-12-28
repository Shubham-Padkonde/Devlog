const router = require('express').Router();
const { z } = require('zod');
const Project = require('../models/Project');
const User = require('../models/User');
const Review = require('../models/Review');
const Issue = require('../models/Issue');
const { projectFor, id, name, text, fail } = require('../services/access');
const write = require('../services/write');

router.use(require('./invitations'));
router.put('/:id/workflow', require('./workflow'));
router.post('/sample', require('./sample'));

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
  // New projects have no issues to rank. Subsequent changes still use
  // the planning endpoint and its revision and active-sprint checks.
  const input = schema.extend({ planning: z.boolean().optional() }).parse(req.body);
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
  if (p.sample) fail(403, 'Sample projects are private.');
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
  let recipients;
  await write(req, async (session) => {
    const project = await projectFor(req.user, req.params.id, true, session, true);
    recipients = project.invitations?.map((i) => 'user:' + i.recipient);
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
  if (recipients?.length) req.io.to(recipients).emit('invitations');
  res.sendStatus(204);
});
// An older client must never interpret a pending invitation as active access.
router.post('/:id/members', async (req) => {
  await projectFor(req.user, req.params.id, true);
  fail(410, 'Refresh DevLog to request project access through an invitation.');
});
// Losing write access also releases work the person can no longer complete.
async function releaseWork(p, member, session) {
  const project = p._id;
  await require('../models/Release').updateMany(
    { project, owner: member }, { $set: { owner: p.createdBy } }, { session }
  );
  const assigned = await Issue.find({ project, assignee: member }).select('_id').session(session);
  const open = { project, status: 'open', $or: [{ requester: member }, { reviewer: member }] };
  const reviews = await Review.find(open).select('issue reviewer').session(session);
  await Review.updateMany(open, { $set: { status: 'cancelled' } }, { session });
  await Issue.updateMany(
    { project, assignee: member },
    [{ $set: { assignee: null, ...Issue.versionFields(true) } }],
    { session, updatePipeline: true }
  );
  return [
    ...assigned.map((item) => ({ kind: 'issue.assigned', issue: item._id })),
    ...reviews.map((r) => ({
      kind: 'review.cancelled', issue: r.issue, review: r._id, subject: r.reviewer,
    })),
  ];
}

function managedMember(project, userId) {
  const member = id.parse(userId);
  if (project.createdBy.equals(member)) fail(409, 'The owner must retain full access.');
  if (!project.members.includes(member)) fail(404, 'Member unavailable.');
  return member;
}

router.put('/:id/members/:userId', (req, res) =>
  change(req, res, async (p, session) => {
    const member = managedMember(p, req.params.userId);
    const { role, expectedRevision } = z.strictObject({
      role: z.enum(['viewer', 'member']), expectedRevision: z.int().nonnegative(),
    }).parse(req.body);
    if (p.revision !== expectedRevision) fail(409, 'The project changed. Review access again.');
    const viewer = role === 'viewer';
    if (p.viewers.includes(member) === viewer) fail(409, 'That role is already active.');
    const events = [{ kind: 'member.role', subject: member, role }];
    if (viewer) {
      p.viewers.push(member);
      events.push(...await releaseWork(p, member, session));
    } else p.viewers.pull(member);
    return { events };
  })
);

router.delete('/:id/members/:userId', (req, res) =>
  change(req, res, async (p, session) => {
    const member = managedMember(p, req.params.userId);
    const { expectedRevision } = z.strictObject({
      expectedRevision: z.int().nonnegative().optional(),
    }).parse(req.body ?? {});
    if (expectedRevision != null && p.revision !== expectedRevision)
      fail(409, 'The project changed. Review access again.');
    p.members.pull(member);
    p.viewers.pull(member);
    await Project.updateOne({ _id: p._id },
      { $unset: { ['seenBy.' + member]: '' }, $pull: { mutedMentions: member } },
      { session, timestamps: false });
    return {
      removed: member,
      events: [{ kind: 'member.removed', subject: member }, ...await releaseWork(p, member, session)],
    };
  })
);
module.exports = router;
