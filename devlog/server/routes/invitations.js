const router = require('express').Router();
const { z } = require('zod');
const Project = require('../models/Project');
const User = require('../models/User');
const { id, fail, projectFor } = require('../services/access');
const write = require('../services/write');

const lifetime = 7 * 86400000;
const active = (p) => (p.invitations || []).filter((i) => i.expiresAt > new Date());
const ask = z.strictObject({ userId: id, role: z.enum(['member', 'viewer']).default('member') });

// The invitation ID identifies one round. Only the signed-in recipient can
// accept it. Never authorize by a supplied email or an invitation URL.
router.get('/invitations', async (req, res) => {
  const recipient = req.user._id;
  const projects = await Project.find({
    invitations: { $elemMatch: { recipient, expiresAt: { $gt: new Date() } } },
  }).select('name createdBy +invitations').populate('createdBy', 'name').lean();
  res.json(projects.flatMap((p) => active(p)
    .filter((i) => i.recipient.equals(recipient))
    .map(({ _id, role, expiresAt }) => ({
      _id, role, expiresAt, projectName: p.name, invitedBy: p.createdBy.name,
    }))));
});

router.get('/:id/invitations', async (req, res) => {
  const project = await projectFor(req.user, req.params.id, true, null, true);
  await project.populate('invitations.recipient', 'name avatar');
  res.json(active(project));
});

router.post('/:id/invitations', async (req, res) => {
  const { userId, role } = ask.parse(req.body);
  const invitationId = await write(req, async (session) => {
    const project = await projectFor(req.user, req.params.id, true, session, true);
    if (project.sample) fail(403, 'Sample projects are private.');
    if (project.members.includes(userId)) fail(409, 'Already on this project.');
    if (!(await User.exists({ _id: userId }).session(session))) fail(404, 'Account unavailable.');
    const kept = active(project);
    if (kept.length !== (project.invitations?.length || 0)) await require('../models/Notification').deleteMany({
      project: project._id, kind: 'invitation', invitation: { $nin: kept.map(i => i._id) },
    }, { session });
    project.invitations = kept;
    if (project.invitations.some((i) => i.recipient.equals(userId)))
      fail(409, 'An invitation is already pending.');
    if (project.invitations.length >= 100) fail(409, 'Resolve pending invitations before inviting more people.');
    const createdAt = new Date();
    project.invitations.push({
      recipient: userId, role, createdAt, expiresAt: new Date(+createdAt + lifetime),
    });
    project.revision++;
    await project.save({ session });
    await require('../services/notify').invitation(project, project.invitations.at(-1), session);
    return { project, resource: project.invitations.at(-1).id };
  });
  const project = await projectFor(req.user, req.params.id, true, null, true);
  const invitation = active(project).find((i) => i.id === invitationId);
  if (!invitation) fail(409, 'This invitation is no longer pending.');
  req.io.to('user:' + userId).emit('invitations');
  res.status(201).json(invitation);
});

router.delete('/:id/invitations/:invitationId', async (req, res) => {
  const key = id.parse(req.params.invitationId);
  let recipient;
  await write(req, async (session) => {
    const project = await projectFor(req.user, req.params.id, true, session, true);
    const invitation = project.invitations?.id(key);
    if (!invitation) fail(404, 'Invitation unavailable.');
    recipient = invitation.recipient;
    await require('../models/Notification').deleteOne({ project: project._id, invitation: key, recipient }, { session });
    project.invitations.pull(key);
    project.revision++;
    await project.save({ session });
    return { project, resource: key };
  });
  if (recipient) req.io.to('user:' + recipient).emit('invitations');
  res.sendStatus(204);
});

router.post('/invitations/:invitationId/respond', async (req, res) => {
  const key = id.parse(req.params.invitationId);
  const { action } = z.strictObject({ action: z.enum(['accept', 'decline']) }).parse(req.body);
  const recipient = req.user._id;
  const resource = await write(req, async (session) => {
    // The owner and recipient change the same project in a transaction. A
    // competing revoke/accept retries against the new state and cannot win twice.
    const project = await Project.findOne({
      invitations: { $elemMatch: { _id: key, recipient } },
    }).select('+invitations').session(session);
    if (!project || project.sample) fail(404, 'Invitation unavailable.');
    const invitation = project.invitations.id(key);
    if (invitation.expiresAt <= new Date()) fail(410, 'Invitation expired. Request a new one.');
    if (project.members.includes(recipient)) fail(409, 'Already on this project.');
    const events = [];
    await require('../models/Notification').deleteOne({ project: project._id, invitation: key, recipient }, { session });
    project.invitations.pull(key);
    project.revision++;
    if (action === 'accept') {
      project.members.push(recipient);
      if (invitation.role === 'viewer') project.viewers.push(recipient);
      // Returning members start at this admission, without earlier unread work.
      await Project.updateOne({ _id: project._id },
        { $set: { ['seenBy.' + recipient]: { revision: project.revision, sequence: 0 } } },
        { session, timestamps: false });
      events.push({ kind: 'member.added', subject: recipient, role: invitation.role });
    }
    await project.save({ session });
    return { project, resource: project.id, events };
  });
  req.io.to('user:' + recipient).emit('invitations');
  if (action === 'decline') return res.sendStatus(204);
  const project = await projectFor(req.user, resource);
  res.json(await project.populate('members', 'name avatar'));
});

module.exports = router;
