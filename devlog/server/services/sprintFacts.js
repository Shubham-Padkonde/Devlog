const Activity = require('../models/Activity');
const Issue = require('../models/Issue');
const Sprint = require('../models/Sprint');
const Fact = require('../models/SprintFact');

const fields = 'issueId category status points hours assignee blockedSince blockedMs sprint planOrder';
const elapsed = (start, end) => start && end >= start ? end - start : undefined;

// Use only observed transitions. A report can still show a completed card
// whose original creation or first In progress event is unavailable.
async function timings(project, ids, session) {
  const events = await Activity.find({
    project, issue: { $in: ids }, kind: { $in: ['issue.created', 'issue.moved'] },
  }).select('issue kind category status previousCategory at').sort('revision sequence').session(session).lean();
  const dates = new Map();
  for (const event of events) {
    const id = String(event.issue);
    const row = dates.get(id) || {};
    const lane = event.category ?? event.status;
    if (event.kind === 'issue.created') row.created ??= event.at;
    if (lane === 'in-progress') row.started ??= event.at;
    if (lane === 'done' && (event.previousCategory ?? row.category) !== 'done') row.done = event.at;
    row.category = lane;
    dates.set(id, row);
  }
  return dates;
}

async function record(sprint, cards, kind, actor, revision, at, session) {
  if (!cards.length) return;
  const finished = cards.filter(card => (card.category ?? card.status) === 'done').map(c => c._id);
  const times = finished.length ? await timings(sprint.project, finished, session) : new Map();
  const rows = cards.map(card => {
    const dates = times.get(String(card._id));
    return {
      sprint: sprint._id, project: sprint.project, issue: card._id, issueId: card.issueId,
      actor, kind, revision, at, category: card.category ?? card.status,
      points: card.points ?? null, hours: card.hours ?? null, unassigned: !card.assignee,
      blockedMs: (card.blockedMs || 0) + (elapsed(card.blockedSince, at) || 0),
      leadMs: dates && elapsed(dates.created, dates.done),
      cycleMs: dates && elapsed(dates.started, dates.done),
    };
  });
  await Fact.insertMany(rows, { session, ordered: true });
}

async function onMoves(project, events, actor, at, session) {
  const moved = events.filter(event => event.kind === 'issue.moved').map(event => event.issue);
  if (!moved.length) return;
  const sprint = await Sprint.findOne({ project: project._id, state: 'active' }).session(session);
  if (!sprint) return;
  const cards = await Issue.find({ project: project._id, sprint: sprint._id, _id: { $in: moved } })
    .select(fields).session(session).lean();
  await record(sprint, cards, 'move', actor, project.revision, at, session);
}

async function onDelete(project, issue, actor, session) {
  const active = await Sprint.findOne({ _id: issue.sprint, project: project._id, state: 'active' }).session(session);
  if (active) await record(active, [issue], 'delete', actor, project.revision + 1, new Date(), session);
}
module.exports = { record, fields, onMoves, onDelete };
