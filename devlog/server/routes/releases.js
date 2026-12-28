const router = require('express').Router({ mergeParams: true });
const mongoose = require('mongoose');
const { z } = require('zod');
const Issue = require('../models/Issue');
const Release = require('../models/Release');
const ImportRow = require('../models/ImportRow');
const Activity = require('../models/Activity');
const { id, name, search, escape, projectFor, fail, isViewer } = require('../services/access');
const write = require('../services/write');

const revision = z.int().nonnegative();
const fields = {
  name,
  description: z.string().trim().max(2000).default(''),
  targetDate: z.iso.date(),
  owner: id,
  expectedRevision: revision,
};
const input = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), ...fields }),
  z.strictObject({ action: z.literal('edit'), release: id, ...fields }),
  z.strictObject({
    action: z.literal('assign'), release: id.nullable(), expectedRevision: revision,
    items: z.array(z.strictObject({ id, expectedVersion: revision })).min(1).max(50),
  }),
]);

async function findRelease(project, key, session) {
  const release = await Release.findOne({ _id: id.parse(key), project: project._id }).session(session);
  if (!release) fail(404, 'Release unavailable.');
  return release;
}

function checkRevision(project, expected) {
  if (expected != null && expected !== project.revision)
    fail(409, 'The project changed. Review the latest release before saving.');
}

async function assign(project, release, items, session) {
  const versions = new Map(items.map(item => [item.id, item.expectedVersion]));
  if (versions.size !== items.length) fail(400, 'Choose each issue once.');
  const cards = await Issue.find({ project: project._id, _id: { $in: [...versions.keys()] } })
    .select('release __v').session(session).lean();
  if (cards.length !== items.length) fail(404, 'Issue unavailable.');
  if (cards.some(card => card.__v !== versions.get(String(card._id))))
    fail(409, 'An issue changed. Refresh and check the selection.');
  const changed = cards.filter(card => String(card.release ?? '') !== String(release?._id ?? ''));
  if (!changed.length) return;
  await Issue.updateMany(
    { project: project._id, _id: { $in: changed.map(card => card._id) } },
    [{ $set: { release: release?._id ?? null, ...Issue.versionFields(false) } }],
    { session, updatePipeline: true }
  );
}

router.post('/', async (req, res) => {
  const { action, release: key, expectedRevision, ...data } = input.parse(req.body);
  const authorize = async session => {
    const project = await projectFor(req.user, req.params.id, action !== 'assign', session);
    if (isViewer(project, req.user)) fail(403, 'Viewers cannot change releases.');
    return project;
  };
  const resource = await write(req, async session => {
    const project = await authorize(session);
    checkRevision(project, expectedRevision);
    let release = key && await findRelease(project, key, session);
    if (action === 'assign') {
      await assign(project, release, data.items, session);
    } else {
      if (!project.members.includes(data.owner) || isViewer(project, data.owner))
        fail(400, 'Choose a release owner with project write access.');
      if (!release) release = new Release({ project: project._id });
      release.set(data);
      await release.save({ session });
    }
    project.revision++;
    await project.save({ session });
    return { project, resource: release?.id ?? project.id };
  });
  await authorize(); // Recheck access on receipt replay as well as a successful write.
  res.json({ id: resource });
});

function snapshot(handler) {
  return async (req, res) => {
    const data = await mongoose.connection.transaction(async session => {
      const project = await projectFor(req.user, req.params.id, false, session);
      return {
        project: project.id, projectRevision: project.revision,
        ...await handler(req, project, session),
      };
    }, { readConcern: { level: 'snapshot' } });
    res.json(data);
  };
}

const done = { $eq: [{ $ifNull: ['$category', '$status'] }, 'done'] };
router.get('/', snapshot(async (req, project, session) => {
  const releases = await Release.find({ project: project._id }).sort('targetDate _id').session(session).lean();
  const counts = await Issue.aggregate([
    { $match: { project: project._id, release: { $in: releases.map(row => row._id) } } },
    { $group: {
      _id: '$release', total: { $sum: 1 }, done: { $sum: { $cond: [done, 1, 0] } },
      // The relationship writer maintains this interval even for blockers outside the release.
      blocked: { $sum: { $cond: ['$blockedSince', 1, 0] } },
    } },
  ]).session(session);
  const byRelease = new Map(counts.map(row => [String(row._id), row]));
  const today = new Date().toISOString().slice(0, 10);
  return { releases: releases.map(release => {
    const { total = 0, done = 0, blocked = 0 } = byRelease.get(String(release._id)) || {};
    const overdue = release.targetDate < today && (!total || done < total);
    return { ...release, total, done, blocked, overdue };
  }) };
}));

const page = z.coerce.number().int().min(1).max(1000000).default(1);
const pageSize = 50;
const pageRevision = z.coerce.number().int().nonnegative().optional();
const query = z.strictObject({
  page, revision: pageRevision, q: search.optional(),
  mode: z.enum(['scope', 'available', 'blocked']).default('scope'),
});
const open = { $expr: { $not: [done] } };

router.get('/:release/items', snapshot(async (req, project, session) => {
  const { page, revision, mode, q } = query.parse(req.query);
  checkRevision(project, revision);
  const release = await findRelease(project, req.params.release, session);
  const filter = { project: project._id, release: mode === 'available' ? null : release._id };
  if (mode === 'blocked') filter.blockedSince = { $ne: null };
  if (q) {
    const pattern = new RegExp(escape(q), 'i');
    filter.$or = ['title', 'issueId', 'originalKey'].map(key => ({ [key]: pattern }));
  }
  const total = await Issue.countDocuments(filter).session(session);
  const cards = await Issue.find(filter)
    .select('project issueId title type category status assignee blockedBy blockedSince __v')
    .sort('_id').skip((page - 1) * pageSize).limit(pageSize).session(session).lean();
  const ids = cards.flatMap(card => card.blockedSince ? card.blockedBy : []);
  const blockers = ids.length ? await Issue.find({ project: project._id, _id: { $in: ids }, ...open })
    .select('project issueId title assignee').session(session).lean() : [];
  const byId = new Map(blockers.map(row => [String(row._id), row]));
  return { total, page, pageSize, items: cards.map(({ blockedBy, blockedSince, ...card }) => ({
    ...card, blockers: blockedSince ? blockedBy.map(id => byId.get(String(id))).filter(Boolean) : [],
  })) };
}));

// A historical import in Done can contribute to readiness but never becomes a
// new release note until a real local transition into Done has been observed.
// Filter before paging, so a page of excluded historical rows cannot hide notes.
router.get('/:release/notes', snapshot(async (req, project, session) => {
  const { page: number, revision } = z.strictObject({ page, revision: pageRevision }).parse(req.query);
  checkRevision(project, revision);
  const release = await findRelease(project, req.params.release, session);
  // The import ledger has at most 10,000 rows per destination. Two set
  // queries avoid thousands of per-card lookups on a fully imported board.
  const imported = await ImportRow.distinct('issue', {
    project: project._id, sourceId: { $exists: true }, outcome: { $in: ['imported', 'preserved'] },
  }).session(session);
  const filter = { project: project._id, release: release._id, $expr: done };
  if (imported.length) {
    const completed = await Activity.distinct('issue', {
      project: project._id, issue: { $in: imported }, kind: 'issue.moved', category: 'done',
      previousCategory: { $in: ['backlog', 'in-progress', 'review'] },
    }).session(session);
    const local = new Set(completed.map(String));
    filter._id = { $nin: imported.filter(id => !local.has(String(id))) };
  }
  const [notes] = await Issue.aggregate([
    { $match: filter },
    { $sort: { _id: 1 } },
    { $facet: {
      count: [{ $count: 'total' }],
      items: [{ $skip: (number - 1) * pageSize }, { $limit: pageSize },
        { $project: { project: 1, issueId: 1, title: 1, type: 1 } }],
    } },
  ]).session(session);
  return { total: notes.count[0]?.total || 0, items: notes.items, page: number, pageSize };
}));

module.exports = router;
