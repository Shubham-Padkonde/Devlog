const { Types } = require('mongoose');
const { z } = require('zod');
const { fail, projectFor } = require('../services/access');
const { categories, columns, labelsOf, statusKey } = require('../services/workflow');
const { append } = require('../services/ranks');
const { transition } = require('../services/transition');
const Issue = require('../models/Issue');
const SavedView = require('../models/SavedView');
const write = require('../services/write');

const input = z.strictObject({
  workflow: z
    .array(
      z.strictObject({
        id: statusKey.optional(),
        name: z.string().trim().min(1).max(40),
        category: z.enum(categories),
        wip: z.int().min(1).max(10000).nullish(),
      })
    )
    .min(1)
    .max(12),
  labels: z.array(z.string().trim().min(1).max(30)).min(1).max(40).optional(),
  expectedRevision: z.int().nonnegative(),
  mappings: z.record(statusKey, statusKey).default({}),
});

const unique = (names) => new Set(names.map((n) => n.toLowerCase())).size === names.length;
module.exports = async function workflow(req, res) {
  const { workflow, labels, expectedRevision, mappings } = input.parse(req.body);
  const resource = await write(req, async (session) => {
    const project = await projectFor(req.user, req.params.id, true, session);
    if (project.revision !== expectedRevision) fail(409, 'The project changed. Reopen workflow settings.');
    const prior = columns(project);
    const active = workflow.map((lane) => {
      if (lane.id && !prior.some((c) => c.id === lane.id && c.category === lane.category))
        fail(400, 'Existing column identities and reporting categories must be preserved.');
      return { ...lane, id: lane.id || 's-' + new Types.ObjectId() };
    });
    if (!unique(active.map((c) => c.id)) || !unique(active.map((c) => c.name)))
      fail(400, 'Each column needs a unique ID and name.');
    if (labels && (!unique(labels) || labelsOf(project).some((l) => !labels.includes(l))))
      fail(400, 'Keep existing labels and add distinct names.');
    const removed = prior.filter((row) => !active.some((c) => c.id === row.id));
    for (const [source, destination] of Object.entries(mappings)) {
      if (!removed.some((c) => c.id === source) || !active.some((c) => c.id === destination))
        fail(400, 'Map an archived column to an active column.');
    }
    const events = [{ kind: 'project.edited' }];
    for (const row of removed) {
      const lane = active.find((c) => c.id === mappings[row.id]);
      const scope = { project: project._id, status: row.id };
      if (!lane && (await Issue.exists(scope).session(session)))
        fail(409, 'Choose a destination before removing an occupied column.');
      if (lane) {
        let rank = await append(project.id, lane.id, session);
        // Freeze source IDs in order, then read each current issue. A previous
        // transition may already have changed its dependency clock.
        const source = await Issue.find(scope)
          .select('_id')
          .sort({ order: 1, _id: 1 })
          .lean()
          .session(session);
        for (const id of source) {
          const card = await Issue.findById(id._id).session(session);
          events.push(...(await transition(card, lane, rank++, session)));
        }
        await SavedView.updateMany(
          { project: project._id, 'query.status': row.id },
          { $set: { 'query.status': lane.id } },
          { session }
        );
      } else if (await SavedView.exists({ project: project._id, 'query.status': row.id }).session(session)) {
        fail(409, 'Choose a destination for views using this column.');
      }
    }
    project.workflow = active;
    if (labels) project.labels = labels;
    project.revision++;
    await project.save({ session });
    return { project, resource: project.id, events };
  });
  const result = await projectFor(req.user, resource, true);
  res.json(await result.populate('members', 'name avatar'));
};
