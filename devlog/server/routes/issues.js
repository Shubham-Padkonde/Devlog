const router = require('express').Router();
const { z } = require('zod');
const Issue = require('../models/Issue');
const Project = require('../models/Project');
const { id, text, search, escape, fail, projectFor, issueFor } = require('../services/access');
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
const query = z.strictObject({
  projectId: id.optional(),
  cursor: id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(60),
  status: status.optional(),
  priority: priority.optional(),
  assignee: id.optional(),
  q: search.optional(),
});
async function list(req, res, mine) {
  const params = query.parse(req.query);
  const filter = {};
  let revision;
  if (mine) {
    filter.assignee = req.user._id;
    filter.project = { $in: await Project.find({ members: req.user._id }).distinct('_id') };
  } else {
    const project = await projectFor(req.user, params.projectId);
    filter.project = project._id;
    revision = project.revision;
    if (params.assignee) filter.assignee = params.assignee;
  }
  for (const key of ['priority', 'status']) if (params[key]) filter[key] = params[key];
  if (params.cursor) filter._id = { $lt: params.cursor };
  if (params.q) {
    const pattern = new RegExp(escape(params.q), 'i');
    filter.$or = [{ title: pattern }, { issueId: pattern }, { label: pattern }];
  }
  const page = await Issue.find(filter)
    .sort({ _id: -1 })
    .limit(params.limit + 1)
    .select('-description -comments.text -comments.user')
    .populate('assignee', 'name avatar')
    .lean();
  const more = page.length > params.limit;
  if (more) page.pop();
  const items = page.map(({ comments, ...rest }) => ({ ...rest, commentCount: comments?.length || 0 }));
  res.json({ items, revision, next: more ? items.at(-1)._id : null });
}
router.get('/mine', (req, res) => list(req, res, true));
router.get('/', (req, res) => list(req, res, false));

async function detail(user, resource) {
  const { issue } = await issueFor(user, resource);
  return issue.populate('assignee reporter comments.user', 'name avatar');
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
    return { project, resource: issue.id };
  });
  res.status(201).json(await detail(req.user, resource));
});

async function modify(req, res, handler, deleted = false) {
  const resource = await write(req, async (session) => {
    const { issue, project } = await issueFor(req.user, req.params.id, deleted, session);
    await handler(issue, project, session);
    project.revision++;
    await project.save({ session });
    return { project, resource: issue.id };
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
    issue.increment();
    await issue.save({ session });
  })
);
router.delete('/:id', (req, res) =>
  modify(
    req,
    res,
    async (issue, project, session) => {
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
  })
);
module.exports = router;
