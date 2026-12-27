const mongoose = require('mongoose');
const { z } = require('zod');
const router = require('express').Router();
const { id } = require('../services/access');
const { continuation, token } = require('../services/continuation');
const Project = require('../models/Project');
const User = require('../models/User');
const Notification = require('../models/Notification');
const Issue = require('../models/Issue');

const read = fn => mongoose.connection.transaction(fn, { readConcern: { level: 'snapshot' } });
const indexed = items => new Map(items.map(item => [String(item._id), item]));
const notify = req => req.io.to('user:' + req.user._id).emit('inbox');

// A pending invitation grants access to that one invitation, never its board.
// Do not rely on a running TTL monitor for expiry or an old socket membership.
async function scope(recipient, session, at) {
  const projects = await Project.distinct('_id', { members: recipient }).session(session);
  const pending = await Project.find({
    invitations: { $elemMatch: { recipient, expiresAt: { $gt: at } } },
  }, { invitations: { $elemMatch: { recipient, expiresAt: { $gt: at } } } }).session(session).lean();
  const visible = { project: { $in: projects } };
  const invitations = pending.map(p => p.invitations[0]._id);
  return { recipient, at: { $lte: at }, ...(invitations.length
    ? { $or: [visible, { invitation: { $in: invitations } }] } : visible) };
}

const count = (filter, session) => Notification.countDocuments({ ...filter, readAt: null }).session(session);
router.get('/count', async (req, res) => {
  const unread = await read(async session => count(await scope(req.user._id, session, new Date()), session));
  res.json({ unread });
});

router.get('/', async (req, res) => {
  const { cursor, unread } = z.strictObject({ cursor: token, unread: z.enum(['true','false']).optional() }).parse(req.query);
  const onlyUnread = unread === 'true';
  const user = req.user._id;
  const window = continuation(['inbox', user, onlyUnread], cursor, { newestId: true });
  const page = await read(async session => {
    const filter = await scope(user, session, new Date());
    const query = { ...filter, ...(onlyUnread && { readAt: null }) };
    const after = window.after;
    if (after) query.$and = [{ $or: [
      { at: { $lt: after.at } }, { at: after.at, _id: { $lt: after.key } },
    ] }];
    const rows = await Notification.find(query).sort({ at: -1, _id: -1 })
      .limit(window.size + 1).session(session).lean();
    const { items, next } = window.page(rows.map(item => ({ rank: 0, key: item._id, at: item.at, item })));
    // Join just this page, in the same snapshot as the membership check.
    const projects = indexed(await Project.find({ _id: { $in: items.map(r => r.project) } })
      .select('name').session(session).lean());
    const issues = indexed(await Issue.find({ _id: { $in: items.map(r => r.issue).filter(Boolean) } })
      .select('issueId title project').session(session).lean());
    const people = indexed(await User.find({ _id: { $in: items.map(r => r.actor).filter(Boolean) } })
      .select('name').session(session).lean());
    const account = await User.findById(user).select('_id +inboxPreferences').session(session).lean();
    return {
      next, unread: await count(filter, session), preferences: Notification.optionsFor(account),
      items: items.flatMap(({ _id, kind, at, readAt, project, issue, actor, invitation, comment, due }) => {
        const card = issues.get(String(issue));
        if (issue && !card?.project.equals(project)) return [];
        return [{ _id, kind, at, readAt, project, projectName: projects.get(String(project)).name,
          actor: people.get(String(actor))?.name, invitation, comment, due,
          issue: card && { _id: issue, issueId: card.issueId, title: card.title } }];
      }),
    };
  });
  res.json(page);
});

const selection = z.union([
  z.strictObject({ ids: z.array(id).min(1).max(100), read: z.boolean() }),
  z.strictObject({ all: z.literal(true) }),
]);
router.post('/read', async (req, res) => {
  const input = selection.parse(req.body);
  const now = new Date();
  const mark = input.all || input.read;
  await read(async session => {
    const filter = await scope(req.user._id, session, now);
    if (input.ids) filter._id = { $in: input.ids };
    filter.readAt = mark ? null : { $ne: null };
    await Notification.updateMany(filter, { $set: { readAt: mark ? now : null } }, { session });
  });
  notify(req);
  res.sendStatus(204);
});

const options = Object.keys(Notification.optionsFor());
const preferences = z.strictObject(Object.fromEntries(options.map(key => [key, z.boolean().optional()])))
  .refine(value => Object.keys(value).length > 0);
router.put('/preferences', async (req, res) => {
  const body = z.strictObject({ preferences }).parse(req.body);
  const fields = Object.fromEntries(Object.entries(body.preferences).map(([key, value]) => ['inboxPreferences.' + key, value]));
  await User.updateOne({ _id: req.user._id }, { $set: fields }, { timestamps: false });
  notify(req);
  res.sendStatus(204);
});

module.exports = router;
