const mongoose = require('mongoose');
const { createHash } = require('node:crypto');
const { fail, projectFor } = require('./access');
const { canImport, pending, reserve, estimate, verifyTicket, invalidate } = require('./importPlan');
const Row = require('../models/ImportRow');
const Job = require('../models/ImportJob');
const Issue = require('../models/Issue');
const Comment = require('../models/Comment');
const Review = require('../models/Review');
const Activity = require('../models/Activity');

const transaction = (fn) => mongoose.connection.transaction(fn, {
  readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' },
});
const receiptFields = 'number key sourceId issue issueId outcome reasons unresolved -_id';
const summaryFields = 'owner project site projectKey name total processed totals state message updatedAt createdAt';
function summary(job) {
  const { _id, project, site, projectKey, name, total, processed, totals, state, message, updatedAt, createdAt } = job;
  return { _id, project, site, projectKey, name, total, processed, totals, state, message, updatedAt, createdAt };
}
function count(rows) {
  const totals = {
    imported: 0, ready: 0, unchanged: 0, conflict: 0, rejected: 0, excluded: 0,
    unresolved: 0, removed: 0, preserved: 0, deleted: 0,
  };
  for (const row of rows) {
    totals[row.outcome]++;
    if (row.unresolved) totals.unresolved++;
  }
  return totals;
}
function signature(row) {
  return createHash('sha256').update(JSON.stringify([row.key, row.sourceId, row.data])).digest('hex');
}
const scope = (user, upload) => ({
  owner: user._id, site: upload.site, projectKey: upload.plan.projectKey, active: true,
});

async function owned(user, id, session) {
  const job = await Job.findOne({ _id: id, owner: user._id }).session(session);
  if (!job) fail(404, 'Import unavailable.');
  if (['completed', 'rolledBack'].includes(job.state)) await projectFor(user, String(job.project), true, session);
  return job;
}

async function receipt(user, id) {
  return transaction(async (session) => {
    const job = await owned(user, id, session);
    const result = summary(job);
    if (['completed', 'rolledBack'].includes(job.state)) {
      result.rows = await Row.find({ job: id }).sort('number').select(receiptFields).session(session).lean();
      result.totals = count(result.rows);
    }
    return result;
  });
}

// A repeat compares source identities and normalized values. It never updates
// the first destination. Deleted or changed cards are explicit conflicts.
async function compare(job, user, upload, session) {
  if (pending.includes(job.state)) {
    if (job.digest !== upload.digest) fail(409, 'A different import is pending for this source.');
    return summary(job);
  }
  await projectFor(user, String(job.project), true, session);
  const previous = await Row.find({ job: job._id, sourceId: { $exists: true } })
    .select('number key sourceId hash issue issueId outcome').sort('number').session(session).lean();
  const byId = new Map(previous.map(r => [r.sourceId, r]));
  const untouched = new Set((await Issue.distinct('_id', { project: job.project, __v: 0 }).session(session)).map(String));
  const rows = upload.plan.rows.map(({ data, ...row }) => {
    if (row.outcome !== 'ready') return row;
    const old = byId.get(row.sourceId);
    const exists = old && !['deleted', 'removed'].includes(old.outcome);
    const unchanged = exists && old.hash === signature({ ...row, data }) && untouched.has(String(old.issue));
    const reason = !old ? 'New identity in an existing source. Review separately.'
      : !exists ? 'Previously removed. No automatic recreation.'
      : old.hash !== signature({ ...row, data }) ? 'Source or mapping changed. Local work preserved.'
      : 'The destination was edited. Local work preserved.';
    return {
      ...row, issue: exists ? old.issue : undefined, issueId: old?.issueId,
      outcome: unchanged ? 'unchanged' : 'conflict',
      reasons: unchanged ? row.reasons : [...row.reasons, reason],
    };
  });
  const seen = new Set(rows.map(row => row.sourceId).filter(Boolean));
  const missing = previous.filter(row => !seen.has(row.sourceId)).map(row => ({
    number: row.number, key: row.key, sourceId: row.sourceId, issueId: row.issueId,
    issue: ['deleted', 'removed'].includes(row.outcome) ? undefined : row.issue,
    outcome: 'missing', reasons: ['No matching validated identity in this upload. Check filters and exceptions.'],
  }));
  return { ...summary(job), state: 'compared', total: rows.length, processed: rows.length, rows,
    missing, totals: { ...count(rows), missing: missing.length } };
}

async function enqueue(user, upload, warning) {
  const { plan: { rows, fields, locked, projectKey, ...mapping }, digest, name } = upload;
  const source = scope(user, upload);
  async function create(session) {
    if (!await canImport(user._id, session)) fail(403, 'Only project owners can import.');
    const prior = await Job.findOne(source).session(session);
    const destination = await verifyTicket(user, upload, source, session);
    if (destination && String(prior?._id) !== destination)
      fail(409, 'The original destination changed. Preview again.');
    if (prior) return compare(prior, user, upload, session);
    const reservedBytes = estimate(upload.plan);
    const insufficient = await reserve({ reservedBytes, total: rows.length }, session);
    if (insufficient) fail(409, insufficient);
    if (warning) fail(409, warning);
    const totals = count(rows);
    if (!totals.ready || !projectKey) fail(400, 'Resolve validation errors before confirming.');
    const [job] = await Job.create([{
      ...source, name, project: new mongoose.Types.ObjectId(), state: 'queued', sessionVersion: user.sessionVersion,
      mapping, reservedBytes, total: rows.length, totals, digest, expiresAt: new Date(Date.now() + 86400000),
    }], { session });
    for (let i = 0; i < rows.length; i += 200) {
      const part = rows.slice(i, i + 200).map(row => {
        const { number, key, outcome, reasons, unresolved } = row;
        const item = { job: job._id, project: job.project, site: job.site, projectKey, number, key, outcome, reasons, unresolved };
        if (row.data?.originalKey !== undefined) item.originalKey = row.data.originalKey;
        if (outcome === 'ready') Object.assign(item, {
          issue: new mongoose.Types.ObjectId(), sourceId: row.sourceId, hash: signature(row), data: row.data,
        });
        return item;
      });
      await Row.collection.insertMany(part, { session });
    }
    return summary(job);
  }
  try {
    return await transaction(create);
  } catch (error) {
    if (error.code !== 11000) throw error;
    // Concurrent confirmation lost the unique source reservation.
    return transaction(async (session) => {
      const prior = await Job.findOne(source).session(session);
      if (!prior) throw error;
      await verifyTicket(user, upload, source, session);
      return compare(prior, user, upload, session);
    });
  }
}

async function discard(job, session) {
  await Row.deleteMany({ job: job._id }, { session });
  await invalidate(job, session);
  job.set({ state: 'cancelled', reservedBytes: undefined, active: false, mapping: undefined, expiresAt: undefined, message: undefined });
  await job.save({ session });
}

// Preserve the whole connected component of a changed card. Removing one of
// its dependencies would itself be a destructive edit to someone else's work.
async function rollback(user, job, session) {
  if (job.state === 'rolledBack') return summary(job);
  if (job.state !== 'completed') fail(409, 'Only a completed import can be rolled back.');
  const project = await projectFor(user, String(job.project), true, session);
  const filter = { project: project._id };
  const rows = await Row.find({ job: job._id }).select('issue outcome unresolved').session(session).lean();
  const originals = new Set(rows.filter(row => row.outcome === 'imported').map(row => String(row.issue)));
  const cards = await Issue.find(filter).select('parent blockedBy __v').session(session).lean();
  const keep = new Set((await Review.distinct('issue', filter).session(session)).map(String));
  for (const id of await Activity.distinct('issue', filter).session(session)) keep.add(String(id));
  const { Link, Delivery, Connection } = require('../models/Engineering');
  await Connection.updateOne({ ...filter, active: true }, { $inc: { serial: 1 } }, { session, timestamps: false });
  for (const id of await Link.distinct('issue', filter).session(session)) keep.add(String(id));
  for (const id of await Delivery.distinct('results.issue', filter).session(session)) keep.add(String(id));
  const adjacent = new Map(cards.map(card => [String(card._id), []]));
  for (const card of cards) {
    const id = String(card._id);
    if (card.__v !== 0 || !originals.has(id)) keep.add(id);
    for (const target of [card.parent, ...(card.blockedBy || [])].filter(Boolean).map(String)) {
      adjacent.get(id).push(target);
      adjacent.get(target)?.push(id);
    }
  }
  for (const id of keep) for (const other of adjacent.get(id) || []) keep.add(other);
  const remove = [], preserve = [];
  for (const row of rows) {
    if (row.outcome !== 'imported') continue;
    const saved = keep.has(String(row.issue));
    (saved ? preserve : remove).push(row.issue);
    row.outcome = saved ? 'preserved' : 'removed';
  }
  if (remove.length) {
    const target = { ...filter, issue: { $in: remove } };
    await Comment.deleteMany(target, { session });
    await require('../models/Notification').deleteMany(target, { session });
    const result = await Issue.deleteMany({ ...filter, _id: { $in: remove }, __v: 0 }, { session });
    if (result.deletedCount !== remove.length) fail(409, 'Work changed. Review the import and retry.');
    await Row.updateMany({ job: job._id, issue: { $in: remove } }, { $set: { outcome: 'removed' } }, { session });
  }
  if (preserve.length) await Row.updateMany({ job: job._id, issue: { $in: preserve } }, {
    $set: { outcome: 'preserved' }, $push: { reasons: 'Edited, reviewed or linked to subsequent work.' },
  }, { session });
  project.revision++;
  await project.save({ session });
  job.set({ state: 'rolledBack', totals: count(rows) });
  await job.save({ session });
  return { result: summary(job), notice: { project: project.id, revision: project.revision, members: project.members } };
}

module.exports = { summaryFields, summary, count, transaction, scope, owned, receipt, enqueue, discard, rollback };
