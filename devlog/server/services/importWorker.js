const mongoose = require('mongoose');
const Job = require('../models/ImportJob');
const Row = require('../models/ImportRow');
const Issue = require('../models/Issue');
const Project = require('../models/Project');
const Comment = require('../models/Comment');
const User = require('../models/User');
const { withOpenLane } = require('./importWorkflow');
const { transaction, discard } = require('./importLedger');
const { canImport, pending, reserve } = require('./importPlan');

const batchSize = 100;
const runnable = ['queued', 'processing'];

// All accepted rows already own an ObjectId. This second pass can therefore
// resolve forward references without ever linking outside this import.
async function prepare(job, session) {
  const rows = await Row.find({ job: job._id, number: { $gt: job.processed } })
    .sort('number').limit(batchSize).session(session).lean();
  if (!rows.length) throw Error('Incomplete source ledger');
  const valid = rows.filter(r => r.outcome === 'ready');
  const targets = new Set(valid.flatMap(({ data }) => [data.parent, ...data.blockedBy]).filter(Boolean));
  const related = targets.size ? await Row.find({
    job: job._id, key: { $in: [...targets] }, sourceId: { $exists: true },
  }).select('key issue data.category prepared.card.category').session(session).lean() : [];
  const byKey = new Map(related.map(row => [row.key, row]));
  if (byKey.size !== targets.size) throw Error('Incomplete reference mapping');
  const updates = valid.map(({ _id, key, issue, number, data }) => {
    const deps = data.blockedBy.map(target => byKey.get(target));
    const blocked = data.category !== 'done' &&
      deps.some(target => (target.data?.category ?? target.prepared.card.category) !== 'done');
    const card = {
      _id: issue, originalKey: (data.originalKey ?? key) || undefined, title: data.title, description: data.description,
      type: data.type, priority: data.priority, labels: data.labels, label: data.labels[0] || '',
      due: data.due, status: data.status, category: data.category, project: job.project,
      reporter: job.owner, reporterMapped: data.reporter === 'me',
      assignee: data.assignee === 'me' ? job.owner : null,
      sourceAssigneeId: data.sourceAssigneeId, sourceReporterId: data.sourceReporterId,
      sourceAssignee: data.sourceAssignee, sourceReporter: data.sourceReporter,
      sourceCreated: data.created, sourceUpdated: data.updated, sourceResolved: data.resolved,
      ...(data.points != null && { points: data.points }),
      ...(data.hours != null && { hours: data.hours }),
      ...(data.planOrder != null && { planOrder: data.planOrder }),
      order: number, contentVersion: 0, __v: 0, parent: data.parent ? byKey.get(data.parent).issue : null,
      blockedBy: deps.map(target => target.issue), blockedMs: 0, comments: [], commentCount: data.comments.length,
    };
    const prepared = { card, comments: data.comments, blocked };
    return { updateOne: { filter: { _id }, update: { $set: { prepared }, $unset: { data: '' } } } };
  });
  if (updates.length) await Row.collection.bulkWrite(updates, { session });
  job.processed += rows.length;
  job.state = 'processing';
  await job.save({ session });
}

// Staging is durable and resumable. Only this final transaction claims DL
// numbers and makes a private board and its entire discussion visible. It is
// bounded by the file/row limits. A crash aborts all writes in this step.
async function publish(job, session) {
  // Older staged jobs can predate the open-column preview safeguard.
  const { workflow, workflowWarning } = withOpenLane(job.projectKey, job.mapping.workflow);
  const warning = workflowWarning ? 'Cancel and preview this job again. ' + workflowWarning : await reserve(job, session);
  if (warning) {
    job.set({ state: 'paused', message: warning });
    await job.save({ session });
    return;
  }
  const { labels } = job.mapping;
  const now = new Date();
  const total = job.totals.ready;
  const sequence = await mongoose.model('Sequence').findOneAndUpdate(
    { _id: 'DL' }, { $inc: { counter: total } }, { returnDocument: 'after', session }
  );
  let next = sequence.counter - total;
  await Project.create([{
    _id: job.project, name: job.name, createdBy: job.owner, members: [job.owner],
    workflow, ...(labels.length && { labels }), revision: 1,
  }], { session });
  let after = 0;
  while (after < job.total) {
    const rows = await Row.find({ job: job._id, number: { $gt: after } })
      .sort('number').limit(batchSize).session(session).lean();
    if (!rows.length) throw Error('Missing receipt rows');
    const issues = [], comments = [], updates = [];
    for (const row of rows) {
      if (row.number !== ++after) throw Error('Missing source row');
      if (row.outcome !== 'ready') continue;
      const { card, blocked, comments: notes } = row.prepared;
      const issueId = 'DL-' + String(++next).padStart(3, '0');
      issues.push({ ...card, issueId, createdAt: now, updatedAt: now, ...(blocked && { blockedSince: now }) });
      for (const [position, note] of notes.entries()) {
        comments.push({
          project: job.project, issue: row.issue, position, text: note.text, user: job.owner,
          imported: true, sourceAuthor: note.author, ...(note.date && { createdAt: new Date(note.date) }),
        });
      }
      updates.push({ updateOne: {
        filter: { _id: row._id },
        update: { $set: { outcome: 'imported', issueId }, $unset: { prepared: '' } },
      } });
    }
    if (issues.length) await Issue.collection.insertMany(issues, { session });
    for (let i = 0; i < comments.length; i += 500) {
      await Comment.collection.insertMany(comments.slice(i, i + 500), { session });
    }
    if (updates.length) await Row.collection.bulkWrite(updates, { session });
  }
  if (next !== sequence.counter) throw Error('Row reconciliation failed');
  // Historical facts are provenance only. No create/complete events, notices,
  // invitations, or mentions are synthesized from source material.
  job.set({
    totals: { ...job.totals, ready: 0, imported: total }, expiresAt: undefined,
    state: 'completed', sessionVersion: undefined, reservedBytes: undefined,
  });
  await job.save({ session });
  return { project: String(job.project), owner: String(job.owner) };
}

async function runBatch(jobId) {
  return transaction(async (session) => {
    // Updating the same job in each transaction serializes concurrent workers,
    // pause/cancel requests and final publication across web replicas.
    const job = await Job.findById(jobId).session(session);
    if (!job || !pending.includes(job.state)) return false;
    if (job.expiresAt <= new Date()) return discard(job, session);
    if (!runnable.includes(job.state)) return false;
    const user = await User.findById(job.owner).session(session);
    if (!user || user.sessionVersion !== job.sessionVersion || !await canImport(job.owner, session)) {
      job.set({ state: 'paused', message: 'Access changed. Sign in and review before resuming.' });
      await job.save({ session });
      return;
    }
    if (job.processed < job.total) return prepare(job, session);
    return publish(job, session);
  });
}

function worker(server, io, enabled) {
  let timer, current, closed = false;
  async function poll() {
    const job = await Job.findOne({ $or: [
      { state: { $in: runnable } },
      { state: { $in: pending }, expiresAt: { $lte: new Date() } },
    ] }).sort({ updatedAt: 1 }).select('_id state processed updatedAt').lean();
    if (!job) return false;
    let result;
    try {
      result = await runBatch(job._id);
      if (result === false) return true; // Another worker or the owner already handled it.
    } catch {
      // The batch rolled back. Only a successful, separately fenced failure
      // update needs a checkpoint, never the rejected transaction itself.
      const changed = await Job.updateOne({
        _id: job._id, state: { $in: runnable }, processed: job.processed, updatedAt: job.updatedAt,
      }, { $set: { state: 'failed', message: 'Batch stopped without publishing. Check storage and resume.' } });
      if (!changed.modifiedCount) return true;
    }
    server.emit('importCommitted');
    if (result?.project) {
      io.to('user:' + result.owner).emit('changed', { project: result.project, revision: 1 });
    }
    return true;
  }
  function wake(delay = 0) {
    if (!enabled || closed || current) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      current = poll().catch(() => false).then(more => {
        current = null;
        wake(more ? 10 : 5000);
      });
    }, delay);
    timer.unref();
  }
  server.once('listening', () => wake());
  return {
    wake, async close() {
      closed = true;
      clearTimeout(timer);
      await current;
    },
  };
}
module.exports = { runBatch, worker };
