const mongoose = require('mongoose');
const { createHash } = require('node:crypto');
const { z } = require('zod');
const { Receipt } = require('./db');
const Activity = require('../models/Activity');
const Notification = require('../models/Notification');
const Review = require('../models/Review');
const Comment = require('../models/Comment');
const ImportJob = require('../models/ImportJob');
const ImportRow = require('../models/ImportRow');
const SavedView = require('../models/SavedView');
const Project = require('../models/Project');
const { fail } = require('./access');

// History and the receipt are part of the same commit as the domain change.
// Removing content is the only operation that erases corresponding history.
async function history({ project, events = [], deletedProject, deletedIssue }, actor, session) {
  if (deletedProject || deletedIssue) {
    const filter = { project: project._id };
    if (deletedIssue) filter.issue = deletedIssue;
    const { Link, Delivery, Connection } = require('../models/Engineering');
    // Workers take this same write lock even when the event only creates
    // links and never moves a card. A delete cannot race in a dangling link.
    if (deletedIssue) await Connection.updateOne({ project: project._id, active: true },
      { $inc: { serial: 1 } }, { session, timestamps: false });
    await Link.deleteMany(filter, { session });
    if (deletedProject) {
      await Connection.deleteMany(filter, { session });
      await Delivery.deleteMany(filter, { session });
    }
    // Completed engineering executions retain the old issue key, just like sprint facts.
    await Notification.deleteMany(filter, { session });
    await Activity.deleteMany(filter, { session });
    await Review.deleteMany(filter, { session });
    await Comment.deleteMany(filter, { session });
    if (deletedIssue) {
      await ImportRow.updateOne(filter, { $set: { outcome: 'deleted' } }, { session });
    }
    if (deletedProject) {
      const source = await ImportJob.findOne(filter).select('owner site projectKey').session(session).lean();
      if (source) await require('./importPlan').invalidate(source, session);
      for (const model of ['Sprint', 'SprintFact', 'Release']) {
        await mongoose.model(model).deleteMany(filter, { session });
      }
      await ImportRow.deleteMany(filter, { session });
      await ImportJob.deleteMany(filter, { session });
      await SavedView.deleteMany(filter, { session });
      return;
    }
  }
  if (!events.length) return;
  const at = new Date();
  if (!project.historyStartedAt) {
    await Project.updateOne({ _id: project._id }, { $set: { historyStartedAt: at } },
      { session, timestamps: false });
  }
  const records = await Activity.insertMany(events.map((event, sequence) => ({
    ...event, project: project._id, revision: project.revision, sequence, actor, at,
  })), { session });
  await require('./notify').activities(project, records, events, session);
  if (project.planning) await require('./sprintFacts').onMoves(project, events, actor, at, session);
}

// Store only an ID. A replay must still pass the current access policy.
async function write(req, perform) {
  const key = req.get('Idempotency-Key');
  const receiptId = key && String(req.user._id) + ':' + z.uuid().parse(key);
  const hash = createHash('sha256')
    .update(JSON.stringify([req.method, req.originalUrl, req.body]))
    .digest('hex');
  async function replay(session) {
    const saved = await Receipt.findById(receiptId).session(session);
    if (saved && saved.hash !== hash) fail(409, 'This request key was already used.');
    return saved?.resource;
  }

  let notice;
  let result;
  try {
    result = await mongoose.connection.transaction(
      async (session) => {
        notice = null;
        if (receiptId) {
          const existing = await replay(session);
          if (existing) return existing;
        }
        const mutation = await perform(session);
        const { resource, project, removed, deletedProject } = mutation;
        if (removed) {
          const scope = { project: project._id };
          await Notification.deleteMany({ ...scope, recipient: removed }, { session });
          await SavedView.deleteMany({ ...scope, owner: removed, shared: false }, { session });
          await SavedView.updateMany(scope, { $pull: { pinnedBy: removed } }, { session });
        }
        await history(mutation, req.user._id, session);
        if (receiptId) await Receipt.create([{ _id: receiptId, hash, resource }], { session });
        notice = { project, removed, deletedProject };
        return String(resource);
      },
      { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } }
    );
  } catch (e) {
    if (receiptId && e.code === 11000) {
      const saved = await replay(null);
      if (saved) return saved;
    }
    throw e;
  }
  if (notice) {
    const { project, removed, deletedProject } = notice;
    // Personal rooms avoid stale subscriptions after access is revoked.
    const rooms = project.members.map((m) => 'user:' + m);
    if (deletedProject) req.io.to(rooms).emit('revoked', project.id, project.revision + 1);
    else req.io.to(rooms).emit('changed', { project: project.id, revision: project.revision });
    if (removed) req.io.to('user:' + removed).emit('revoked', project.id, project.revision);
  }
  return result;
}
module.exports = write;
module.exports.history = history;
