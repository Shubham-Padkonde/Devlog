const { z } = require('zod');
const Issue = require('../models/Issue');
const { projectFor, fail, id, isViewer } = require('../services/access');
const { column, statusKey, labelsOf } = require('../services/workflow');
const { append } = require('../services/ranks');
const { touch } = require('../services/relations');
const { transition } = require('../services/transition');
const write = require('../services/write');

const schema = z.strictObject({
  projectId: id,
  items: z
    .array(
      z.strictObject({
        id,
        expectedVersion: z.int().nonnegative(),
        previousAssignee: id.nullable().optional(),
      })
    )
    .min(1)
    .max(50),
  change: z.union([
    z.strictObject({ status: statusKey }),
    z.strictObject({ restoreAssignees: z.literal(true) }),
    z.strictObject({ removeLabel: z.string().min(1).max(30) }),
    z.strictObject({ assignee: id.nullable() }),
    z.strictObject({ label: z.string().min(1).max(30) }),
  ]),
});
module.exports = async function bulk(req, res) {
  const { projectId, items, change } = schema.parse(req.body);
  if (new Set(items.map((i) => i.id)).size !== items.length) fail(400, 'Select each issue once.');
  async function authorized(session) {
    const project = await projectFor(req.user, projectId, false, session);
    if (isViewer(project, req.user)) fail(403, 'Viewers have read-only access.');
    return project;
  }
  const receipt = await write(req, async (session) => {
    const project = await authorized(session);
    if (change.assignee && (!project.members.includes(change.assignee) || isViewer(project, change.assignee)))
      fail(400, 'Select an owner or member.');
    const label = change.label || change.removeLabel;
    if (label && !labelsOf(project).includes(label)) fail(400, 'Select a project label.');
    const lane = change.status && column(project, change.status);
    const events = [];
    const updated = [];
    const failed = [];
    const original = await Issue.find({ project: projectId, _id: { $in: items.map((i) => i.id) } })
      .select('__v')
      .lean()
      .session(session);
    const versions = new Map(original.map((row) => [String(row._id), row.__v]));
    for (const item of items) {
      const card = await Issue.findOne({ _id: item.id, project: projectId }).session(session);
      if (!card || versions.get(item.id) !== item.expectedVersion) {
        failed.push({
          id: item.id,
          message: card ? 'Issue changed. Select the latest version and retry.' : 'Issue unavailable.',
        });
        continue;
      }
      if (lane) {
        if (card.status !== lane.id)
          events.push(...(await transition(card, lane, await append(projectId, lane.id, session), session)));
      } else {
        const priorAssignee = card.assignee;
        if (label) {
          const labels = card.labels?.length ? [...card.labels] : card.label ? [card.label] : [];
          if (change.removeLabel && labels.includes(label)) {
            const remaining = labels.filter((l) => l !== label);
            card.set({ labels: remaining, label: remaining[0] || '' });
          } else if (change.label && !labels.includes(label)) {
            card.set({ labels: [...labels, label], label: labels[0] || label });
          }
        } else {
          const assignee = change.restoreAssignees ? item.previousAssignee : change.assignee;
          if (
            assignee === undefined ||
            (assignee && (!project.members.includes(assignee) || isViewer(project, assignee)))
          ) {
            failed.push({ id: item.id, message: 'The previous assignee is unavailable.' });
            continue;
          }
          card.assignee = assignee;
        }
        if (card.isModified()) {
          touch(card);
          await card.save({ session });
          events.push({
            issue: card._id,
            ...(label ? { kind: 'issue.edited' } : { kind: 'issue.assigned', subject: card.assignee, priorAssignee }),
          });
        }
      }
      updated.push(item.id);
    }
    if (events.length) {
      project.revision++;
      await project.save({ session });
    }
    // Keep only the caller's IDs and generic outcomes for retry-safe partial results.
    return { project, events, resource: JSON.stringify({ updated, failed }) };
  });
  await authorized(null);
  res.json(JSON.parse(receipt));
};
