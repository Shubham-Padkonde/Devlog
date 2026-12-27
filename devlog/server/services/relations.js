const { z } = require('zod');
const Issue = require('../models/Issue');
const { id, fail } = require('./access');

const completed = (card) => (card.category || card.status) === 'done';
const fields = 'issueId title assignee status category';
async function related(issue, session) {
  const ids = [...issue.blockedBy];
  if (issue.parent) ids.push(issue.parent);
  const cards = await Issue.find({
    project: issue.project,
    $or: [{ _id: { $in: ids } }, { parent: issue._id }, { blockedBy: issue._id }],
  })
    .select(fields + ' parent blockedBy')
    .sort('issueId')
    .session(session)
    .populate('assignee', 'name avatar')
    .lean();
  const result = { parent: null, children: [], blockedBy: [], blocks: [] };
  for (const { parent, blockedBy, ...card } of cards) {
    if (issue.parent?.equals(card._id)) result.parent = card;
    if (parent?.equals(issue._id)) result.children.push(card);
    if (issue.blockedBy.includes(card._id)) result.blockedBy.push(card);
    if (blockedBy?.some((b) => b.equals(issue._id))) result.blocks.push(card);
  }
  return result;
}

function touch(issue) {
  issue.contentVersion = Issue.contentVersionOf(issue) + 1;
  issue.increment();
}

async function updateClock(issue, session) {
  const active =
    !completed(issue) &&
    issue.blockedBy.length &&
    (await Issue.exists({
      project: issue.project,
      _id: { $in: issue.blockedBy },
      status: { $ne: 'done' },
      category: { $ne: 'done' },
    }).session(session));
  if (!!active === !!issue.blockedSince) return false;
  const now = new Date();
  if (active) issue.blockedSince = now;
  else {
    issue.blockedMs = (issue.blockedMs || 0) + Math.max(0, now - issue.blockedSince);
    issue.blockedSince = null;
  }
  return true;
}

// Propagate only actual transitions. A second unresolved dependency keeps the
// same running interval. Sorting by issue ID gives a deterministic event order.
async function refreshDependents(issue, session, events) {
  const affected = await Issue.find({ project: issue.project, blockedBy: issue._id })
    .sort('_id')
    .session(session);
  for (const row of affected) {
    if (!(await updateClock(row, session))) continue;
    touch(row);
    await row.save({ session });
    events.push({ kind: row.blockedSince ? 'issue.blocked' : 'issue.unblocked', issue: row._id });
  }
}

async function ensureAcyclic(from, to, field, session) {
  const seen = new Set();
  let pending = [to._id];
  while (pending.length) {
    if (pending.some((x) => x.equals(from._id))) fail(409, 'This link would create a cycle.');
    for (const key of pending) seen.add(String(key));
    const rows = await Issue.find({ project: from.project, _id: { $in: pending } })
      .select(field)
      .lean()
      .session(session);
    pending = rows
      .flatMap((row) => (field === 'parent' ? (row.parent ? [row.parent] : []) : row.blockedBy || []))
      .filter((key) => !seen.has(String(key)));
  }
}

async function link(issue, session, body) {
  const { kind, target, remove, expectedVersion } = z
    .strictObject({
      kind: z.enum(['parent', 'child', 'blockedBy', 'blocks']),
      target: id,
      remove: z.boolean().default(false),
      expectedVersion: z.int().nonnegative(),
    })
    .parse(body);
  if (issue.__v !== expectedVersion) fail(409, 'The issue changed. Check its links again.');
  if (issue.id === target) fail(400, 'An issue cannot link to itself.');
  const other = await Issue.findOne({ _id: target, project: issue.project }).session(session);
  if (!other) fail(404, 'Issue unavailable.');
  const [from, to] = ['child', 'blocks'].includes(kind) ? [other, issue] : [issue, other];
  const field = ['parent', 'child'].includes(kind) ? 'parent' : 'blockedBy';
  const exists = field === 'parent' ? from.parent?.equals(to._id) : from.blockedBy.includes(to._id);
  if (Boolean(exists) !== remove)
    fail(409, remove ? 'Link no longer exists.' : 'These issues are already linked.');
  if (!remove) await ensureAcyclic(from, to, field, session);
  if (field === 'parent') {
    if (!remove && from.parent) fail(409, 'Remove the current parent first.');
    from.parent = remove ? null : to._id;
  } else if (remove) from.blockedBy.pull(to._id);
  else from.blockedBy.push(to._id);
  const clockChanged = await updateClock(from, session);
  const events = [];
  for (const card of [from, to]) {
    touch(card);
    await card.save({ session });
    events.push({ kind: remove ? 'issue.unlinked' : 'issue.linked', issue: card._id });
  }
  if (clockChanged)
    events.push({ kind: from.blockedSince ? 'issue.blocked' : 'issue.unblocked', issue: from._id });
  return events;
}

async function unlinkDeleted(issue, session) {
  const events = [];
  const affected = await Issue.find({
    project: issue.project,
    $or: [
      { parent: issue._id },
      { blockedBy: issue._id },
      { _id: { $in: [issue.parent, ...issue.blockedBy].filter(Boolean) } },
    ],
  }).session(session);
  for (const row of affected) {
    if (row.parent?.equals(issue._id)) row.parent = null;
    row.blockedBy.pull(issue._id);
    const changed = await updateClock(row, session);
    events.push({ issue: row._id, kind: changed ? 'issue.unblocked' : 'issue.unlinked' });
    touch(row);
    await row.save({ session });
  }
  return events;
}
module.exports = { related, link, updateClock, touch, refreshDependents, unlinkDeleted, completed };
