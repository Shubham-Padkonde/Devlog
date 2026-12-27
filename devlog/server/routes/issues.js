const router = require('express').Router();
const { z } = require('zod');
const Issue = require('../models/Issue');
const Review = require('../models/Review');
const list = require('../services/issueList');
const mongoose = require('mongoose');
const { id, text, fail, projectFor, issueFor } = require('../services/access');
const { nextNumber } = require('../services/db');
const write = require('../services/write');

const status = z.enum(Issue.schema.path('status').enumValues);
const priority = z.enum(Issue.schema.path('priority').enumValues);
const version = z.int().nonnegative();
const fields = {
  title: z.string().trim().min(1).max(200),
  description: text,
  priority,
  assignee: id.nullable(),
  due: z.union([z.iso.date(), z.literal('')]),
  label: z.enum(['', 'Frontend', 'Backend', 'Design', 'Bug', 'Feature', 'DevOps', 'Docs', 'Research']),
};
router.get('/mine', (req, res) => list(req, res, true));
router.get('/', (req, res) => list(req, res, false));

async function detail(user, resource) {
  return mongoose.connection.transaction(
    async (session) => {
      const { issue, project } = await issueFor(user, resource, false, session);
      await issue.populate({
        path: 'assignee reporter comments.user',
        select: 'name avatar',
        ordered: true,
      });
      const reviews = await Review.find({ project: project._id, issue: issue._id })
        .sort({ createdAt: -1, _id: -1 }).lean().session(session);
      return { ...issue.toObject(), projectRevision: project.revision, reviews };
    },
    { readConcern: { level: 'snapshot' } }
  );
}
router.get('/:id', async (req, res) => res.json(await detail(req.user, req.params.id)));

function verifyAssignee(project, input) {
  if (input.assignee && !project.members.includes(input.assignee)) fail(400, 'Select a project member.');
}
async function append(project, column, session) {
  const last = await Issue.findOne({ project, status: column })
    .sort({ order: -1 })
    .select('order')
    .session(session);
  return (last?.order ?? -1) + 1;
}
router.post('/', async (req, res) => {
  const { projectId, ...input } = z
    .strictObject(fields)
    .partial()
    .extend({
      title: fields.title,
      projectId: id,
      status: status.default('backlog'),
    })
    .parse(req.body);
  const resource = await write(req, async (session) => {
    const project = await projectFor(req.user, projectId, false, session);
    verifyAssignee(project, input);
    project.revision++;
    await project.save({ session });
    const issueId = await nextNumber(session);
    const order = await append(projectId, input.status, session);
    const [issue] = await Issue.create(
      [{ ...input, issueId, order, project: projectId, reporter: req.user._id }],
      { session }
    );
    const events = [{
      kind: 'issue.created', issue: issue._id, status: issue.status, subject: issue.assignee,
    }];
    return { project, resource: issue.id, events };
  });
  res.status(201).json(await detail(req.user, resource));
});

async function modify(req, res, handler, deleted = false) {
  const resource = await write(req, async (session) => {
    const { issue, project } = await issueFor(req.user, req.params.id, deleted, session);
    const change = await handler(issue, project, session);
    project.revision++;
    await project.save({ session });
    const events = change ? [{ issue: issue._id, ...change }] : [];
    return { project, resource: issue.id, events, deletedIssue: deleted && issue._id };
  });
  if (deleted) return res.sendStatus(204);
  res.json(await detail(req.user, resource));
}

async function reorder(project, column, issue, index, session) {
  const cards = await Issue.find({ project: project._id, status: column, _id: { $ne: issue._id } })
    .sort({ order: 1, _id: 1 })
    .select('order status')
    .session(session);
  if (index !== null) {
    if (index > cards.length) fail(409, 'Order changed. Please retry.');
    cards.splice(index ?? cards.length, 0, issue);
  }
  const changes = [];
  cards.forEach((card, order) => {
    if (card.order !== order || card.status !== column) {
      changes.push({
        updateOne: {
          filter: { _id: card._id },
          update: {
            $set: { status: column, order },
            $inc: { __v: 1 },
          },
        },
      });
    }
  });
  if (changes.length) await Issue.bulkWrite(changes, { session });
}
router.post('/:id/move', (req, res) =>
  modify(req, res, async (issue, project, session) => {
    const move = z
      .strictObject({ status, toIndex: version.optional(), expectedRevision: version })
      .parse(req.body);
    if (move.expectedRevision !== project.revision)
      fail(409, 'Board changed. Please move the issue again.');
    if (issue.status !== move.status) await reorder(project, issue.status, issue, null, session);
    await reorder(project, move.status, issue, move.toIndex, session);
    if (issue.status !== move.status) return { kind: 'issue.moved', status: move.status };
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
    issue.set(input);
    const changed = issue.isModified();
    const assigned = issue.isModified('assignee');
    issue.increment();
    await issue.save({ session });
    if (assigned) return { kind: 'issue.assigned', subject: issue.assignee };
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
      await reorder(project, issue.status, issue, null, session);
      await issue.deleteOne({ session });
    },
    true
  )
);
router.post('/:id/comments', (req, res) =>
  modify(req, res, async (issue, project, session) => {
    const input = z.strictObject({ text: text.min(1) }).parse(req.body);
    issue.comments.push({ user: req.user._id, text: input.text });
    await issue.save({ session });
    return { kind: 'issue.commented', comment: issue.comments.at(-1)._id };
  })
);
// Review rounds do not modify the issue version. A decision refers to the
// exact issue version in the drawer, even if the original request was older.
function checkVersion(issue, expected) {
  if (expected !== issue.__v) fail(409, 'Issue changed. Check the latest version before reviewing.');
}
router.post('/:id/reviews', (req, res) =>
  modify(req, res.status(201), async (issue, project, session) => {
    const { reviewer, expectedVersion } = z.strictObject({ reviewer: id, expectedVersion: version })
      .parse(req.body);
    checkVersion(issue, expectedVersion);
    if (req.user._id.equals(reviewer) || !project.members.includes(reviewer))
      fail(400, 'Choose another current project member.');
    const [review] = await Review.create([{
      project: project._id, issue: issue._id, requester: req.user._id, reviewer,
      requestedVersion: expectedVersion,
    }], { session });
    return { kind: 'review.requested', subject: reviewer, review: review._id };
  })
);
router.post('/:id/reviews/:reviewId', (req, res) =>
  modify(req, res, async (issue, project, session) => {
    const { action, expectedVersion } = z.strictObject({
      action: z.enum(['approve', 'changes', 'cancel']), expectedVersion: version,
    }).parse(req.body);
    const review = await Review.findOne({
      _id: id.parse(req.params.reviewId), project: project._id, issue: issue._id,
    }).session(session);
    if (!review) fail(404, 'Review unavailable.');
    const cancel = action === 'cancel';
    if (!(cancel ? review.requester : review.reviewer).equals(req.user._id))
      fail(403, 'You cannot perform this review action.');
    if (review.status !== 'open') fail(409, 'This review is already closed.');
    checkVersion(issue, expectedVersion);
    review.status = cancel ? 'cancelled' : action === 'changes' ? 'changes' : 'approved';
    if (!cancel) review.reviewedVersion = expectedVersion;
    await review.save({ session });
    return {
      kind: 'review.' + review.status,
      subject: cancel ? review.reviewer : review.requester,
      review: review._id,
    };
  })
);
module.exports = router;
