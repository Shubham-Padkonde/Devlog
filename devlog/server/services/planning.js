const Issue = require('../models/Issue');
const Sprint = require('../models/Sprint');
const Fact = require('../models/SprintFact');
const { fail } = require('./access');
const { record, fields } = require('./sprintFacts');

const rank = { planOrder: 1, _id: 1 };
const reverse = { planOrder: -1, _id: -1 };
const open = { category: { $ne: 'done' }, status: { $ne: 'done' } };
const scope = (project, sprint) => ({ project, sprint, ...(!sprint && open) });
const done = issue => (issue.category ?? issue.status) === 'done';
const stale = () => fail(409, 'Planning changed. Refresh and try again.');

async function findSprint(project, id, session) {
  const sprint = await Sprint.findOne({ project, _id: id }).session(session);
  if (!sprint) fail(404, 'Sprint unavailable.');
  return sprint;
}

async function tail(project, sprint, session) {
  const last = await Issue.findOne({ project, sprint }).sort(reverse).select('planOrder').session(session).lean();
  return last?.planOrder ?? 0;
}

// Backlog order is independent of Kanban rank. A normal insertion touches
// one row. Only redistribute nearby ranks if the midpoint rounds to an end.
async function anchored(project, sprint, issue, change, session) {
  const query = scope(project, sprint);
  const anchor = await Issue.findOne({ ...query, _id: change.before || change.after })
    .select('planOrder').session(session).lean();
  if (!anchor || issue._id.equals(anchor._id)) stale();
  const readSide = (direction, limit) => {
    const op = direction === 1 ? '$gt' : '$lt';
    return Issue.find({ ...query, _id: { $ne: issue._id }, $or: [
      { planOrder: { [op]: anchor.planOrder } },
      { planOrder: anchor.planOrder, _id: { [op]: anchor._id } },
    ] }).sort(direction === 1 ? rank : reverse).limit(limit).select('planOrder').session(session).lean();
  };
  const [neighbor] = await readSide(change.before ? -1 : 1, 1);
  if (!neighbor) return anchor.planOrder + (change.before ? -1024 : 1024);
  const mid = (anchor.planOrder + neighbor.planOrder) / 2;
  if (mid !== neighbor.planOrder && mid !== anchor.planOrder) return mid;
  const left = await readSide(-1, 33);
  const right = await readSide(1, 33);
  const low = left.length === 33 ? left.pop().planOrder : (left.at(-1) ?? anchor).planOrder - 1024;
  const high = right.length === 33 ? right.pop().planOrder : (right.at(-1) ?? anchor).planOrder + 1024;
  const rows = [...left.reverse(), ...(change.before ? [null, anchor] : [anchor, null]), ...right];
  let previous = low;
  let position;
  const updates = [];
  for (const [i, row] of rows.entries()) {
    const order = low + (i + 1) * (high - low) / (rows.length + 1);
    if (!(previous < order && order < high)) stale();
    previous = order;
    if (row) updates.push({ updateOne: { filter: { _id: row._id }, update: { $set: { planOrder: order } } } });
    else position = order;
  }
  await Issue.bulkWrite(updates, { session, timestamps: false });
  return position;
}

async function ensureRoom(project, sprint, count, session) {
  if (!sprint) return;
  if (sprint.state === 'closed') fail(409, 'A closed sprint cannot be changed.');
  const total = await Issue.countDocuments({ project, sprint: sprint._id }).session(session);
  if (total + count > 1000) fail(409, 'A sprint can hold up to 1,000 issues.');
}

function updateCard(issue, changes) {
  return { updateOne: {
    filter: { _id: issue._id },
    update: [{ $set: { ...changes, ...Issue.versionFields(false) } }],
  } };
}

async function plan(p, { items, change }, actor, session) {
  const project = p._id;
  const cards = await Issue.find({ project, _id: { $in: items.map(item => item.id) } })
    .select(fields + ' __v').session(session).lean();
  if (cards.length !== items.length) stale();
  const byId = new Map(cards.map(c => [String(c._id), c]));
  const ordered = items.map(item => {
    const card = byId.get(item.id);
    if (!card || item.expectedVersion !== card.__v) stale();
    return card;
  });
  const active = await Sprint.findOne({ project, state: 'active' }).session(session);
  const target = change.sprint ? await findSprint(project, change.sprint, session) : null;
  const incoming = card => change.sprint !== undefined && String(card.sprint ?? null) !== String(change.sprint);
  await ensureRoom(project, target, cards.filter(incoming).length, session);
  const facts = { remove: [], add: [], estimate: [] };
  const updates = [];
  let last;
  for (const card of ordered) {
    const edits = {};
    const fromActive = active && active._id.equals(card.sprint);
    const destination = change.sprint === undefined ? card.sprint ?? null : target?._id ?? null;
    for (const key of ['points', 'hours']) {
      if (change[key] !== undefined && change[key] !== (card[key] ?? null)) edits[key] = change[key];
    }
    if (incoming(card)) {
      if (destination && done(card)) fail(409, 'Reopen completed issues before adding them to a sprint.');
      edits.sprint = destination;
      if (fromActive) facts.remove.push(card);
      if (active && active._id.equals(destination)) facts.add.push({ ...card, ...edits });
    } else if (fromActive && Object.keys(edits).length) facts.estimate.push({ ...card, ...edits });
    if (change.before || change.after) {
      edits.planOrder = await anchored(project, destination, card, change, session);
    } else if (incoming(card)) {
      last ??= await tail(project, destination, session);
      edits.planOrder = last += 1024;
    }
    if (Object.keys(edits).length) updates.push(updateCard(card, edits));
  }
  if (updates.length) await Issue.bulkWrite(updates, { session });
  const at = new Date();
  for (const [kind, rows] of Object.entries(facts)) {
    if (rows.length) await record(active, rows, kind, actor, p.revision, at, session);
  }
}

// Only finish snapshots tell us whether a destination mattered at close.
// Current issue statuses and even the issues themselves may have changed.
function hasCarryover(project, sprint, session) {
  return Fact.exists({ project, sprint, kind: 'finish', category: { $ne: 'done' } }).session(session);
}

async function transition(p, sprint, input, actor, session) {
  const starting = input.action === 'start';
  const cancel = input.action === 'cancel';
  const project = p._id;
  if (sprint.state !== (starting || cancel ? 'planned' : 'active')) stale();
  const cards = await Issue.find({ project, sprint: sprint._id })
    .select(fields).sort(rank).session(session).lean();
  const at = new Date();
  if (cancel) {
    // Earlier clients required a target even for empty closeouts. Clear only
    // those unused references atomically so the archive has no dangling links.
    const sources = { project, state: 'closed', destination: sprint._id };
    const previous = await Sprint.find(sources).select('_id').session(session).lean();
    if (previous.length) {
      if (await hasCarryover(project, { $in: previous.map(s => s._id) }, session))
        fail(409, 'This sprint is linked to a previous closeout. Keep it for the report.');
      await Sprint.updateMany(sources, { $set: { destination: null } }, { session, timestamps: false });
    }
    let last = await tail(project, null, session);
    if (cards.length) await Issue.bulkWrite(cards.map(card =>
      updateCard(card, { sprint: null, planOrder: last += 1024 })
    ), { session });
    await sprint.deleteOne({ session });
    return;
  }
  if (starting) {
    if (await Sprint.exists({ project, state: 'active' }).session(session))
      fail(409, 'Complete the active sprint first.');
    if (!cards.length || cards.some(done)) fail(409, 'Start with at least one open issue and no completed issues.');
    sprint.set({ state: 'active', startedAt: at });
    await record(sprint, cards, 'commit', actor, p.revision, at, session);
  } else {
    const unfinished = cards.filter(card => !done(card)).length;
    if (unfinished && input.destination === undefined)
      fail(400, 'Choose a planned sprint or the backlog for unfinished work.');
    const target = unfinished && input.destination ? await findSprint(project, input.destination, session) : null;
    if (target && target.state !== 'planned') fail(409, 'Choose a planned sprint or the backlog.');
    await ensureRoom(project, target, unfinished, session);
    sprint.set({ state: 'closed', closedAt: at, destination: target?._id ?? null });
    await record(sprint, cards, 'finish', actor, p.revision, at, session);
    let backlog = await tail(project, null, session);
    let planned = target && await tail(project, target._id, session);
    if (cards.length) await Issue.bulkWrite(cards.map(card => {
      const forward = target && !done(card);
      return updateCard(card, {
        sprint: forward ? target._id : null,
        planOrder: forward ? (planned += 1024) : (backlog += 1024),
      });
    }), { session });
  }
  await sprint.save({ session });
}

module.exports = { findSprint, hasCarryover, plan, transition, scope, rank, stale, tail };
