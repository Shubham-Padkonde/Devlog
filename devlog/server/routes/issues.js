const router = require('express').Router();
const { z } = require('zod');
const Issue = require('../models/Issue');
const Review = require('../models/Review');
const discussion = require('../services/discussion');
router.use(require('./discussion'));
const list = require('../services/issueList');
const { continuation, token } = require('../services/continuation');
const mongoose = require('mongoose');
const { id, text, fail, isViewer, projectFor, issueFor } = require('../services/access');
const { nextNumber } = require('../services/db');
const write = require('../services/write');

const { column, columns, statusKey: status, normalizeLabels } = require('../services/workflow');
const { append, rankFor } = require('../services/ranks');
const relations = require('../services/relations');
const { transition } = require('../services/transition');
const board = require('../services/lanes');
router.get('/board', board);
router.post('/query/board', board);
router.post('/bulk', require('./bulk'));
const priority = z.enum(Issue.schema.path('priority').enumValues);
const version = z.int().nonnegative();
const fields = {
  title: z.string().trim().min(1).max(200),
  description: text,
  priority,
  assignee: id.nullable(),
  due: z.union([z.iso.date(), z.literal('')]),
  label: z.string().max(30),
  labels: z.array(z.string().trim().min(1).max(30)).max(40),
  type: z.enum(['Task', 'Bug', 'Story', 'Epic']),
};
router.post('/query', (req, res) => list(req, res, false));
router.post('/query/mine', (req, res) => list(req, res, true));
router.get('/mine', (req, res) => list(req, res, true));
router.get('/', (req, res) => list(req, res, false));

async function reviewPage(user, project, issue, cursor, session) {
  const window = continuation(['issue-reviews', user._id, project._id, project.revision, issue._id], cursor, {
    newestId: true,
  });
  const [result] = await Review.aggregate([
    { $match: { project: project._id, issue: issue._id } },
    {
      $facet: {
        count: [{ $count: 'value' }],
        // Only identifiers are needed to exclude already requested members,
        // including open requests beyond the first page. At most one per member.
        open: [{ $match: { status: 'open' } }, { $project: { _id: 0, reviewer: 1 } }],
        rows: [
          {
            $project: {
              item: '$$ROOT',
              key: '$_id',
              at: '$createdAt',
              rank: {
                $switch: {
                  branches: [
                    { case: { $ne: ['$status', 'open'] }, then: 3 },
                    { case: { $eq: ['$reviewer', user._id] }, then: 0 },
                    { case: { $eq: ['$requester', user._id] }, then: 1 },
                  ],
                  default: 2,
                },
              },
            },
          },
          ...window.stages,
        ],
      },
    },
  ]).session(session);
  const { items, next } = window.page(result.rows);
  return {
    reviews: items,
    reviewNext: next,
    reviewTotal: result.count[0]?.value || 0,
    openReviewers: result.open.map((r) => r.reviewer),
  };
}

async function detail(user, resource, cursor) {
  return mongoose.connection.transaction(
    async (session) => {
      const { issue, project } = await issueFor(user, resource, false, session);
      const page = await reviewPage(user, project, issue, cursor, session);
      if (cursor) return { project: project._id, projectRevision: project.revision, ...page };
      await issue.populate({
        path: 'assignee reporter',
        select: 'name avatar',
        ordered: true,
      });
      return {
        ...issue.toObject(),
        ...(await discussion.detail(issue, session)),
        relations: await relations.related(issue, session),
        projectRevision: project.revision,
        ...page,
      };
    },
    { readConcern: { level: 'snapshot' } }
  );
}
router.get('/:id', async (req, res) => {
  const { reviewCursor } = z.strictObject({ reviewCursor: token }).parse(req.query);
  res.json(await detail(req.user, req.params.id, reviewCursor));
});

function verifyAssignee(project, input) {
  if (input.assignee && (!project.members.includes(input.assignee) || isViewer(project, input.assignee)))
    fail(400, 'Select a project member.');
}
router.post('/', async (req, res) => {
  const { projectId, ...input } = z
    .strictObject(fields)
    .partial()
    .extend({
      title: fields.title,
      projectId: id,
      status: status.optional(),
    })
    .parse(req.body);
  const resource = await write(req, async (session) => {
    const project = await projectFor(req.user, projectId, false, session);
    if (isViewer(project, req.user)) fail(403, 'Viewers have read-only access.');
    verifyAssignee(project, input);
    normalizeLabels(project, input);
    const lanes = columns(project);
    input.status ??= (lanes.find(c => c.category === 'backlog') || lanes.find(c => c.category !== 'done'))?.id;
    if (!input.status) fail(409, 'Ask the project owner to add an open column in Workflow.');
    input.category = column(project, input.status).category;
    project.revision++;
    await project.save({ session });
    const issueId = await nextNumber(session);
    if (project.planning) {
      input.planOrder = (await require('../services/planning').tail(project._id, null, session)) + 1024;
    }
    const order = await append(projectId, input.status, session);
    const [issue] = await Issue.create(
      [{ ...input, issueId, order, contentVersion: 0, project: projectId, reporter: req.user._id }],
      { session }
    );
    const events = [
      {
        kind: 'issue.created',
        issue: issue._id,
        status: issue.status,
        category: issue.category,
        subject: issue.assignee,
      },
    ];
    return { project, resource: issue.id, events };
  });
  res.status(201).json(await detail(req.user, resource));
});

async function modify(req, res, handler, deleted = false) {
  const resource = await write(req, async (session) => {
    const { issue, project } = await issueFor(req.user, req.params.id, deleted, session);
    if (isViewer(project, req.user)) fail(403, 'Viewers have read-only access.');
    const change = await handler(issue, project, session);
    project.revision++;
    await project.save({ session });
    const events = Array.isArray(change) ? change : change ? [{ issue: issue._id, ...change }] : [];
    return { project, resource: issue.id, events, deletedIssue: deleted && issue._id };
  });
  if (deleted) return res.sendStatus(204);
  res.json(await detail(req.user, resource));
}

router.post('/:id/links', (req, res) =>
  modify(req, res, (issue, project, session) => relations.link(issue, session, req.body))
);
router.post('/:id/move', (req, res) =>
  modify(req, res, async (issue, project, session) => {
    const move = z
      .strictObject({
        status,
        toIndex: version.optional(),
        expectedRevision: version,
        previous: id.nullable().optional(),
        next: id.nullable().optional(),
      })
      .parse(req.body);
    if (move.expectedRevision !== project.revision) fail(409, 'Board changed. Please move the issue again.');
    if (move.toIndex !== undefined && (move.previous !== undefined || move.next !== undefined))
      fail(400, 'Choose a single way to position this issue.');
    const lane = column(project, move.status);
    const rank = await rankFor(issue, move, session);
    return transition(issue, lane, rank, session);
  })
);
router.put('/:id', (req, res) =>
  modify(req, res, async (issue, project, session) => {
    const { expectedVersion, ...input } = z
      .strictObject(fields)
      .partial()
      .extend({ expectedVersion: version })
      .parse(req.body);
    if (expectedVersion !== issue.__v) fail(409, 'Issue changed. Review the latest version before saving.');
    verifyAssignee(project, input);
    normalizeLabels(project, input);
    const priorAssignee = issue.assignee;
    issue.set(input);
    const changed = issue.isModified();
    const assigned = issue.isModified('assignee');
    issue.contentVersion = Issue.contentVersionOf(issue) + (changed ? 1 : 0);
    issue.increment();
    await issue.save({ session });
    if (assigned) return { kind: 'issue.assigned', subject: issue.assignee, priorAssignee };
    if (changed) return { kind: 'issue.edited' };
  })
);
router.delete('/:id', (req, res) =>
  modify(
    req,
    res,
    async (issue, project, session) => {
      const { expectedVersion } = z.strictObject({ expectedVersion: version }).parse(req.body);
      if (expectedVersion !== issue.__v)
        fail(409, 'Issue changed. Review the latest version and confirm deletion again.');
      if (issue.sprint) {
        await require('../services/sprintFacts').onDelete(project, issue, req.user._id, session);
      }
      const changes = await relations.unlinkDeleted(issue, session);
      await issue.deleteOne({ session });
      return changes;
    },
    true
  )
);
router.post('/:id/comments', (req, res) =>
  modify(req, res, (issue, project, session) =>
    discussion.comment(issue, project, session, req.user, req.body)
  )
);
// Check the actual write token from the drawer, even for an order-only edit.
// The recorded decision refers to the content version shown to the reviewer.
function checkVersion(issue, expected) {
  if (expected !== issue.__v) fail(409, 'Issue changed. Check the latest version before reviewing.');
}
router.post('/:id/reviews', (req, res) =>
  modify(req, res.status(201), async (issue, project, session) => {
    const { reviewer, expectedVersion } = z
      .strictObject({ reviewer: id, expectedVersion: version })
      .parse(req.body);
    checkVersion(issue, expectedVersion);
    if (req.user._id.equals(reviewer) || !project.members.includes(reviewer) || isViewer(project, reviewer))
      fail(400, 'Choose another current project member.');
    const [review] = await Review.create(
      [
        {
          project: project._id,
          issue: issue._id,
          requester: req.user._id,
          reviewer,
          requestedVersion: Issue.contentVersionOf(issue),
        },
      ],
      { session }
    );
    return { kind: 'review.requested', subject: reviewer, review: review._id };
  })
);
router.post('/:id/reviews/:reviewId', (req, res) =>
  modify(req, res, async (issue, project, session) => {
    const { action, expectedVersion } = z
      .strictObject({
        action: z.enum(['approve', 'changes', 'cancel']),
        expectedVersion: version,
      })
      .parse(req.body);
    const review = await Review.findOne({
      _id: id.parse(req.params.reviewId),
      project: project._id,
      issue: issue._id,
    }).session(session);
    if (!review) fail(404, 'Review unavailable.');
    const cancel = action === 'cancel';
    if (!(cancel ? review.requester : review.reviewer).equals(req.user._id))
      fail(403, 'You cannot perform this review action.');
    if (review.status !== 'open') fail(409, 'This review is already closed.');
    checkVersion(issue, expectedVersion);
    review.status = cancel ? 'cancelled' : action === 'changes' ? 'changes' : 'approved';
    if (!cancel) review.reviewedVersion = Issue.contentVersionOf(issue);
    await review.save({ session });
    return {
      kind: 'review.' + review.status,
      subject: cancel ? review.reviewer : review.requester,
      review: review._id,
    };
  })
);
module.exports = router;
