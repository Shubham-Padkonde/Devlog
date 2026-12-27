const mongoose = require('mongoose');
const { z } = require('zod');
const Project = require('../models/Project');
const Activity = require('../models/Activity');
const Issue = require('../models/Issue');
const Review = require('../models/Review');
const { projectFor, id, fail } = require('../services/access');
const { continuation, token } = require('../services/continuation');

const pageSize = 20;
const order = { revision: 1, sequence: 1 };
const summary = { _id: 1, project: 1, title: 1, issueId: 1, status: 1, category: 1 };
const completedStatus = [{ category: 'done' }, { category: null, status: 'done' }];
const unfinished = { $nor: completedStatus };
const complete = (issue) => (issue.category ?? issue.status) === 'done';

// Resolve current blockers for this page together. Never follow a pointer to
// another project, including when the viewer belongs to both projects.
async function blockersFor(issues, session) {
  const ids = issues.flatMap((issue) => issue.blockedBy || []);
  const cards = ids.length ? await Issue.find({
    _id: { $in: ids }, project: { $in: issues.map((issue) => issue.project) }, ...unfinished,
  }).select({ ...summary, assignee: 1 }).lean().session(session) : [];
  const byId = new Map(cards.map((card) => [String(card._id), card]));
  return (issue) => complete(issue) ? [] : (issue.blockedBy || [])
    .map((id) => byId.get(String(id)))
    .filter((card) => card?.project.equals(issue.project));
}
const snapshot = (fn) => mongoose.connection.transaction(fn, { readConcern: { level: 'snapshot' } });

// Resolve titles at read time. Never copy issue text or comments into history.
const source = [
  { $lookup: {
    from: 'issues', localField: 'issue', foreignField: '_id', as: 'issue',
    let: { project: '$project' },
    pipeline: [
      { $match: { $expr: { $eq: ['$project', '$$project'] } } },
      { $project: summary },
    ],
  } },
  { $unwind: { path: '$issue', preserveNullAndEmptyArrays: true } },
];

// Reviews sort before assignments. Start with the two indexed, viewer-scoped
// sets and remove duplicates on MongoDB, without shipping every ID to Node.
async function waitingPage(user, revisions, cursor, session) {
  const projects = Object.keys(revisions).sort().map((id) => new mongoose.Types.ObjectId(id));
  const scope = projects.map((p) => [p, revisions[p]]);
  const window = continuation(['waiting', user, scope], cursor);
  if (!projects.length) return { waiting: [] };
  const reviewMatch = { reviewer: user, status: 'open' };
  const fields = { ...summary, assignee: 1, updatedAt: 1, blockedBy: 1 };
  const count = [{ $count: 'value' }];
  function sorted(rank) {
    return [
      { $lookup: {
        from: 'activities', localField: 'issue._id', foreignField: 'issue', as: 'latest',
        let: { project: '$issue.project' },
        pipeline: [
          { $match: { $expr: { $eq: ['$project', '$$project'] } } },
          { $sort: { revision: -1, sequence: -1 } }, { $limit: 1 },
        ],
      } },
      { $set: { latest: { $first: '$latest' } } },
      { $project: {
        rank: { $literal: rank }, at: { $ifNull: ['$latest.at', '$issue.updatedAt', new Date(0)] },
        key: '$issue.issueId', item: { issue: '$issue', latest: '$latest', review: '$review' },
      } },
      ...window.stages,
    ];
  }
  const assignment = { project: { $in: projects }, assignee: user, ...unfinished };
  const pastReviews = window.after?.rank === 1;
  const [reviews] = await Review.aggregate([
    { $match: { ...reviewMatch, project: { $in: projects } } },
    ...(pastReviews ? [] : [
      { $set: { review: '$$ROOT' } },
      { $lookup: {
        from: 'issues', localField: 'issue', foreignField: '_id', as: 'issue',
        let: { project: '$project' },
        pipeline: [
          { $match: { $expr: { $eq: ['$project', '$$project'] } } },
          { $project: fields },
        ],
      } },
      { $unwind: '$issue' },
    ]),
    { $facet: {
      count,
      ...(pastReviews ? {} : {
        // Each reviewer can have only one open round per issue. Count the
        // overlap on the already joined issues, before applying the cursor.
        overlap: [{ $replaceWith: '$issue' }, { $match: assignment }, ...count],
        rows: sorted(0),
      }),
    } },
  ]).session(session);
  const reviewTotal = reviews.count[0]?.value || 0;
  const first = reviews.rows || [];
  let assigned;
  if (first.length > window.size) {
    // The next row is also a review. Counting assignments directly avoids
    // looking up a review for every assigned issue just to compute the total.
    const total = await Issue.countDocuments(assignment).session(session);
    assigned = { total: total - (reviews.overlap[0]?.value || 0), rows: [] };
  } else {
    const [result] = await Issue.aggregate([
      { $match: assignment },
      { $project: fields },
      ...(reviewTotal ? [
        { $lookup: {
          from: 'reviews', localField: '_id', foreignField: 'issue', as: 'pending',
          pipeline: [{ $match: reviewMatch }, { $project: { _id: 1 } }],
        } },
        { $match: { 'pending.0': { $exists: false } } },
        { $unset: 'pending' },
      ] : []),
      { $facet: { count, rows: [{ $project: { issue: '$$ROOT' } }, ...sorted(1)] } },
    ]).session(session);
    assigned = { total: result.count[0]?.value || 0, rows: result.rows };
  }
  const { items, next } = window.page(first.concat(assigned.rows));
  const blockers = await blockersFor(items.map((item) => item.issue), session);
  const waiting = items.map(({ issue: card, ...item }) => {
    const { assignee, blockedBy, ...issue } = card;
    return { ...item, issue, blockers: blockers(card), assigned: !complete(issue) && user.equals(assignee) };
  });
  return { waiting, waitingNext: next, waitingTotal: reviewTotal + assigned.total };
}

async function today(req, res) {
  const { cursor } = z.strictObject({ cursor: token }).parse(req.query);
  const user = req.user._id;
  const result = await snapshot(async (session) => {
    // Each project's oldest unread page is bounded independently. One busy
    // team cannot push another team's requests off the page.
    const pages = await Project.aggregate([
      { $match: { members: user } },
      ...(cursor ? [] : [
      { $sort: { updatedAt: -1, _id: 1 } },
      { $lookup: {
        from: 'activities', localField: '_id', foreignField: 'project', as: 'events',
        let: { seen: { $ifNull: ['$seenBy.' + user, { revision: -1, sequence: -1 }] } },
        pipeline: [
          { $match: { actor: { $ne: user }, $expr: { $or: [
            { $gt: ['$revision', '$$seen.revision'] },
            { $and: [
              { $eq: ['$revision', '$$seen.revision'] },
              { $gt: ['$sequence', '$$seen.sequence'] },
            ] },
          ] } } },
          { $sort: order }, { $limit: pageSize + 1 }, ...source,
        ],
      } },
      ]),
      { $project: { revision: 1, historyStartedAt: 1, events: 1 } },
    ]).session(session);
    const revisions = Object.fromEntries(pages.map((p) => [p._id, p.revision]));
    const waiting = await waitingPage(user, revisions, cursor, session);
    if (cursor) return { revisions, ...waiting };
    const updates = pages.filter((page) => page.events.length).map(({ _id, historyStartedAt, events }) => ({
      project: _id, historyStartedAt, events: events.slice(0, pageSize), more: events.length > pageSize,
    }));
    return { revisions, ...waiting, updates };
  });
  res.json(result);
}

async function seen(req, res) {
  const { eventId } = z.strictObject({ eventId: id }).parse(req.body);
  const user = req.user._id;
  await mongoose.connection.transaction(async (session) => {
    const project = await Project.findOne({ _id: id.parse(req.params.id), members: user })
      .select('+seenBy').session(session);
    if (!project) fail(404, 'Project unavailable');
    const scope = { project: project._id, actor: { $ne: user } };
    const event = await Activity.findOne({ ...scope, _id: eventId })
      .select('revision sequence').session(session);
    if (!event) fail(404, 'Update unavailable. Refresh Today.');
    const previous = project.seenBy?.get(String(user));
    if (previous) {
      if (event.revision < previous.revision ||
          (event.revision === previous.revision && event.sequence <= previous.sequence)) return;
      scope.$or = [
        { revision: { $gt: previous.revision } },
        { revision: previous.revision, sequence: { $gt: previous.sequence } },
      ];
    }
    // A newer ID from a waiting card must never skip unseen pages. Retrying
    // the transaction after a competing save re-reads the cursor and access.
    const page = await Activity.find(scope).select('_id').sort(order).limit(pageSize).session(session);
    if (!page.some((row) => row._id.equals(event._id))) fail(409, 'Read earlier updates first.');
    await Project.updateOne({ _id: project._id, members: user }, {
      $set: { ['seenBy.' + user]: { revision: event.revision, sequence: event.sequence } },
    }, { session, timestamps: false });
  }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
  req.io.to('user:' + user).emit('seen');
  res.sendStatus(204);
}

// New moves record the source category before the workflow can be remapped.
// The original four-lane schema omitted category and only logged status changes.
// A legacy custom destination needs the prior transition, even outside the window.
// Without that evidence omit ambiguous moves instead of inventing a completion.
async function completedInWindow(project, from, to, session) {
  const at = { $gte: from, $lte: to };
  const entered = await Activity.distinct('issue', {
    project, at, $and: [
      { $or: completedStatus },
      { $or: [
        { kind: 'issue.created' },
        { kind: 'issue.moved', previousCategory: { $in: ['backlog', 'in-progress', 'review'] } },
        { kind: 'issue.moved', previousCategory: null, category: null, status: 'done' },
      ] },
    ],
  }).session(session);
  const older = await Activity.aggregate([
    { $match: { project, at, kind: 'issue.moved', category: 'done', previousCategory: null } },
    { $lookup: {
      from: 'activities', localField: 'issue', foreignField: 'issue', as: 'prior',
      let: { rev: '$revision', seq: '$sequence' },
      pipeline: [
        { $match: { project, kind: { $in: ['issue.created', 'issue.moved'] }, $expr: { $or: [
          { $lt: ['$revision', '$$rev'] },
          { $and: [{ $eq: ['$revision', '$$rev'] }, { $lt: ['$sequence', '$$seq'] }] },
        ] } } },
        { $sort: { revision: -1, sequence: -1 } }, { $limit: 1 },
        { $project: { lane: { $ifNull: ['$category', '$status'] } } },
      ],
    } },
    { $match: { 'prior.lane': { $in: ['backlog', 'in-progress', 'review'] } } },
    { $group: { _id: '$issue' } },
  ]).session(session);
  return entered.concat(older.map(row => row._id));
}

async function handoff(req, res) {
  const { hours } = z.strictObject({ hours: z.enum(['24', '168']).default('24') }).parse(req.query);
  const result = await snapshot(async (session) => {
    const project = await projectFor(req.user, req.params.id, false, session);
    const to = new Date();
    const from = new Date(to.getTime() - Number(hours) * 3600000);
    const done = await completedInWindow(project._id, from, to, session);
    const completed = await Issue.find({ project: project._id, _id: { $in: done }, $or: completedStatus })
      .select(summary).sort('issueId').lean().session(session);
    const blocked = await Issue.find({
      project: project._id, 'blockedBy.0': { $exists: true }, ...unfinished,
    }).select({ ...summary, blockedBy: 1 }).sort('issueId').lean().session(session);
    const sources = await blockersFor(blocked, session);
    const blockers = blocked.flatMap(({ blockedBy, ...issue }) =>
      sources({ ...issue, blockedBy }).map((blocker) => ({ issue, blocker })));
    const reviews = await Review.aggregate([
      { $match: { project: project._id, status: 'open' } },
      { $sort: { createdAt: 1, _id: 1 } }, ...source,
    ]).session(session);
    return {
      project: project._id, projectRevision: project.revision, historyStartedAt: project.historyStartedAt,
      from, to, completed, reviews, blockers,
    };
  });
  res.json(result);
}

module.exports = { today, seen, handoff };
