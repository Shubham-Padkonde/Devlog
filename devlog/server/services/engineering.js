const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const Project = require('../models/Project');
const { Delivery, Connection } = require('../models/Engineering');
const head = require('./githubHead');
const { isViewer } = require('./access');

const attempts = 4;
const leaseMs = 60000;

async function verifyDeployment(provider, owner, repo, { data }) {
  const path = 'deployments/' + data.deploymentId;
  const deployment = await provider.get(owner, repo, path);
  const statuses = await provider.get(owner, repo, path + '/statuses?per_page=1');
  const current = Array.isArray(statuses) && statuses[0];
  return deployment?.id === data.deploymentId && deployment.sha === data.sha &&
    deployment.environment === data.environment && current?.id === data.statusId &&
    current.state === 'success' && (current.environment ?? deployment.environment) === data.environment;
}

const fence = job => ({
  project: job.project, repoId: job.repoId, installationId: job.installationId, active: true, generation: job.generation,
});

async function processOne(provider, io, committed) {
  // A crashed consumer leaves an expiring lease. The lease token fences it
  // from committing after another consumer has reclaimed the same delivery.
  const claim = await Delivery.findOneAndUpdate({
    state: { $in: ['pending', 'processing'] }, availableAt: { $lte: new Date() },
  }, {
    $set: { state: 'processing', lease: randomUUID(), availableAt: new Date(Date.now() + leaseMs) },
  }, { sort: { availableAt: 1, _id: 1 }, returnDocument: 'after' }).lean();
  if (!claim) return false;
  // A lease and an attempt are durable even if the provider hangs. Keep
  // signals outside retryable transactions and before socket side effects.
  committed();
  const lock = { _id: claim._id, state: 'processing', lease: claim.lease };
  // Publish only a generic owner alert, never a repository identifier or
  // delivery payload. The lease and generation fence retries and disconnect.
  const finish = async (state, message, seconds = 0) => {
    const update = {
      $set: { state, message, availableAt: new Date(Date.now() + 1000 * seconds) }, $unset: { lease: 1 },
    };
    if (state !== 'failed') {
      const changed = await Delivery.updateOne(lock, update);
      if (changed.modifiedCount) committed();
      return;
    }
    const result = await mongoose.connection.transaction(async session => {
      const changed = await Delivery.updateOne(lock, update, { session });
      if (!changed.modifiedCount) return;
      const conn = await Connection.findOneAndUpdate({ ...fence(claim), 'rules.enabled': true },
        { $inc: { serial: 1 } }, { session, timestamps: false });
      if (!conn || !await Project.exists({
        _id: conn.project, createdBy: conn.owner, members: conn.owner,
      }).session(session)) return {};
      await require('./notify').automation(claim, conn, session);
      return { recipient: conn.owner };
    });
    if (result) committed();
    if (io && result?.recipient) io.to('user:' + result.recipient).emit('inbox');
  };
  if (claim.attempts >= attempts) {
    await finish('failed', 'The previous worker stopped. Retry limit reached.');
    return true;
  }
  const job = await Delivery.findOneAndUpdate(lock, { $inc: { attempts: 1 } }, { returnDocument: 'after' }).lean();
  if (!job) return true;
  committed();
  try {
    const connection = await Connection.findOne(fence(job)).lean();
    if (!connection) {
      await finish('ignored', 'Connection changed.');
      return true;
    }
    const owner = String(connection.owner);
    // Live external calls precede the retryable database transaction, which
    // locks the same connection as link, configuration and disconnect writes.
    const repo = await provider.access(owner, connection);
    if (job.kind === 'deployment_status' && !await verifyDeployment(provider, owner, repo, job)) {
      await finish('ignored', 'Latest deployment status, commit or environment did not match.');
      return true;
    }
    const result = await mongoose.connection.transaction(async session => {
      const row = await Delivery.findOne(lock).session(session);
      if (!row) return;
      const current = await Connection.findOneAndUpdate({ ...fence(job), owner }, { $inc: { serial: 1 } },
        { session, returnDocument: 'after' }).lean();
      const project = current && await Project.findOne({
        _id: job.project, members: current.owner, createdBy: current.owner,
      }).session(session);
      const allowed = !!project && !isViewer(project, owner);
      const conflict = allowed && await head.invalidate(row, session);
      const outcome = !allowed
        ? { state: 'ignored', message: 'Owner or connection changed.' }
        : conflict ? { state: 'ignored', message: 'Conflicting heads. Recheck GitHub. No automation executed.' }
        : await require('./engineeringActions').apply(row, current, project, session);
      row.set({ state: outcome.state, message: outcome.message, lease: undefined });
      if (allowed && outcome.needsOwner) await require('./notify').automation(row, current, session);
      await row.save({ session });
      return { project, moved: outcome.moved, needsOwner: outcome.needsOwner, conflict, serial: current?.serial };
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
    if (!result) return true;
    committed();
    if (result.conflict) {
      // An unsuccessful read leaves the durable unverified state visible.
      // The owner may retry from the reconciliation control.
      try {
        if (await head.confirm(provider, repo, job, owner, result.serial)) committed();
      } catch { /* Never log private provider details or replay this event. */ }
    }
    if (result.project && io) {
      const { project, moved } = result;
      const rooms = project.members.map(id => 'user:' + id);
      if (result.needsOwner) io.to('user:' + owner).emit('inbox');
      if (moved) io.to(rooms).emit('changed', { project: project.id, revision: project.revision });
      io.to(rooms).emit('engineering', { project: project.id });
    }
  } catch (error) {
    // A provider response may contain private project details. Save only
    // fixed explanations, never the provider's message or raw payload.
    const status = error.safe && error.status;
    const temporary = !status || status === 429 || status >= 500;
    const retry = temporary && job.attempts < attempts;
    const message = status === 429 ? 'GitHub rate limit reached.'
      : status === 403 || status === 401 ? 'Repository access lost. Reauthorize GitHub.'
      : status === 404 ? 'GitHub resource unavailable.'
      : status === 400 ? 'Event exceeds safe processing limits.'
      : status === 503 ? 'GitHub unavailable.' : 'Could not commit the delivery.';
    const seconds = Math.max(2 ** job.attempts, Math.ceil(error.retryAfter || 0));
    await finish(retry ? 'pending' : 'failed',
      message + (retry ? ' Retrying automatically.' : temporary ? ' Retry limit reached.' : ''), retry ? seconds : 0);
  }
  return true;
}

function worker({ provider, io, server, enabled = true }) {
  let timer, current, closed = false;
  const committed = () => server?.emit('engineeringCommitted');
  const run = () => processOne(provider, io, committed);
  function kick(wait = 0) {
    if (!enabled || closed || current || !provider.configured) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      current = run().catch(() => false).then(more => {
        current = null;
        kick(more ? 10 : 5000);
      });
    }, wait);
    timer.unref();
  }
  if (server?.listening || !server) kick();
  else server.once('listening', () => kick());
  return {
    run, kick,
    async close() {
      closed = true;
      clearTimeout(timer);
      await current;
    },
  };
}

module.exports = { ...require('./engineeringEvents'), worker };
