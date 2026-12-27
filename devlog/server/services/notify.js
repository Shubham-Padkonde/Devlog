const Notification = require('../models/Notification');
const User = require('../models/User');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Comment = require('../models/Comment');

async function deliver(rows, session) {
  if (!rows.length) return;
  const recipients = [...new Set(rows.map(row => String(row.recipient)))];
  const people = await User.find({ _id: { $in: recipients } }).select('_id +inboxPreferences').session(session).lean();
  const prefs = new Map(people.map(person => [String(person._id), Notification.optionsFor(person)]));
  const allowed = rows.filter(n => prefs.get(String(n.recipient))?.[Notification.categories[n.kind]]);
  if (allowed.length) await Notification.insertMany(allowed, { session });
}

// Schedule the alert in the issue transaction. No timer, external queue or
// polling job can miss a deadline during a restart. Reads apply the UTC cutoff.
async function deadlines(project, cards, session) {
  if (!cards.length) return;
  const scope = { project, kind: 'due', issue: { $in: cards.map(c => c._id) } };
  const old = await Notification.find(scope).select('recipient issue due').session(session).lean();
  const pending = new Map(old.map(row => [String(row.issue), row]));
  const next = [], discard = [];
  for (const card of cards) {
    const previous = pending.get(String(card._id));
    const recipient = card.assignee;
    const open = (card.category ?? card.status) !== 'done';
    const date = Date.parse(card.due + 'T00:00:00Z');
    if (open && recipient && card.due && Number.isFinite(date)) {
      if (previous?.due === card.due && previous.recipient.equals(recipient)) continue;
      next.push({ project, issue: card._id, recipient, source: 'due:' + card._id,
        due: card.due, kind: 'due', at: new Date(Math.max(Date.now(), date - 86400000)) });
    }
    if (previous) discard.push(previous._id);
  }
  if (discard.length) await Notification.deleteMany({ _id: { $in: discard } }, { session });
  await deliver(next, session);
}

async function batch(project, events, sources, session) {
  const cards = await Issue.find({ project: project._id, _id: { $in: events.map(e => e.issue) } })
    .select('assignee reporter due category status').session(session).lean();
  const byId = new Map(cards.map(card => [String(card._id), card]));
  const comments = events.filter(e => e.comment).map(e => e.comment);
  const mentions = new Map();
  let muted = [];
  if (comments.length) {
    const records = await Comment.find({ project: project._id, _id: { $in: comments } })
      .select('mentions').session(session).lean();
    for (const row of records) mentions.set(String(row._id), (row.mentions || []).map(String));
    if (records.length) muted = (await Project.findById(project._id)
      .select('mutedMentions').session(session).lean()).mutedMentions?.map(String) || [];
  }
  const members = new Set(project.members.map(String));
  const rows = [];
  const schedule = new Set();
  for (let i = 0; i < events.length; i++) {
    const { _id, kind, issue, comment, subject, actor, at } = events[i];
    const card = byId.get(String(issue));
    if (!card) continue;
    const addressed = new Set([String(actor)]);
    function add(recipient, type) {
      if (!recipient || !members.has(String(recipient)) || addressed.has(String(recipient))) return;
      addressed.add(String(recipient));
      rows.push({ project: project._id, source: 'event:' + _id, kind: type, actor, at, recipient, issue, comment });
    }
    if (['issue.created', 'issue.assigned', 'issue.edited', 'issue.moved'].includes(kind))
      schedule.add(card);
    if (kind === 'issue.created' || kind === 'issue.assigned') {
      add(subject, 'assigned');
      add(sources[i].priorAssignee, 'unassigned');
    } else if (kind.startsWith('review.')) add(subject, kind);
    else if (kind === 'issue.commented') {
      // A mention wins over a general comment. Muting it must not deliver
      // a second copy under another category.
      for (const id of mentions.get(String(comment)) || []) {
        if (muted.includes(id)) addressed.add(id);
        else add(id, 'mention');
      }
      add(card.assignee, 'comment');
      add(card.reporter, 'comment');
    } else if (['issue.blocked', 'issue.unblocked'].includes(kind)) {
      const type = kind.slice(6);
      add(card.assignee, type);
      add(card.reporter, type);
    }
  }
  await deliver(rows, session);
  await deadlines(project._id, [...schedule], session);
}

async function activities(project, records, events, session) {
  if (project.sample) return;
  for (let start = 0; start < records.length; start += 250) {
    const rows = records.slice(start, start + 250);
    if (rows.some(r => r.issue)) await batch(project, rows, events.slice(start, start + 250), session);
  }
}

async function invitation(project, invite, session) {
  await deliver([{ project: project._id, source: 'invite:' + invite._id, invitation: invite._id,
    actor: project.createdBy, recipient: invite.recipient, at: invite.createdAt,
    kind: 'invitation', expiresAt: invite.expiresAt }], session);
}

async function automation(job, connection, session) {
  await deliver([{ project: connection.project, source: 'automation:' + job._id,
    recipient: connection.owner, at: new Date(), kind: 'automation' }], session);
}

module.exports = { activities, invitation, automation, deadlines };
