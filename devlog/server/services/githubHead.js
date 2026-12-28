// PR timestamps have second-level precision. Two different commits with the
// same clock value cannot be ordered by webhook arrival or delivery GUID.
const mongoose = require('mongoose');
const { Link, Connection } = require('../models/Engineering');
const Project = require('../models/Project');

function scope(job) {
  const second = Math.floor(+new Date(job.data.updatedAt) / 1000) * 1000;
  return {
    project: job.project, repoId: job.repoId, number: job.data.number, hidden: { $ne: true },
    updatedAt: { $gte: new Date(second), $lt: new Date(second + 1000) },
  };
}

async function invalidate(job, session) {
  if (!['pull_request', 'pull_request_review'].includes(job.kind)) return false;
  const filter = scope(job);
  const conflict = await Link.exists({ ...filter, $or: [
    { sha: { $ne: job.data.sha } }, { headPending: true },
  ] }).session(session);
  if (!conflict) return false;
  // Do this at admission as well as in the worker. Even if access expires
  // or a worker stops, the old head cannot advertise successful checks.
  await Link.updateMany(filter, {
    $set: { headPending: true, ci: 'unknown', review: 'pending', ciPartial: true,
      checks: [], reviews: [], warning: false, deployed: false },
    $unset: { environment: 1, reviewAt: 1, ciAt: 1, deployedAt: 1, syncedSha: 1, syncGeneration: 1 },
  }, { session });
  return true;
}

// Only pull metadata can change in this path. Do not manufacture a second
// "opened" event, make a delayed board edit or treat a merge as a deployment.
async function confirm(provider, repo, job, owner, serial) {
  const { loadPull, snapshotUpdate } = require('./githubSync');
  const snapshot = await loadPull(provider, owner, repo, job.data.number);
  const filter = scope(job);
  const floor = filter.updatedAt.$gte;
  if (snapshot.updatedAt < floor ||
      (job.data.action === 'synchronize' && snapshot.updatedAt < filter.updatedAt.$lt && snapshot.sha !== job.data.sha))
    return;
  const current = await provider.access(owner, repo);
  if (current.fullName !== repo.fullName) return;
  // Report the independent commit to the worker only after MongoDB
  // acknowledges it. Expired access and stale fences leave no new evidence.
  return mongoose.connection.transaction(async session => {
    if (!await Project.exists({
      _id: job.project, createdBy: owner, members: owner, viewers: { $ne: owner },
    }).session(session)) return false;
    const conn = await Connection.findOneAndUpdate({
      project: job.project, repoId: job.repoId, generation: job.generation, installationId: job.installationId,
      owner, active: true, serial,
    }, { $inc: { serial: 1 } }, { session, timestamps: false });
    if (!conn) return false;
    await Link.updateMany({ ...filter, headPending: true }, snapshotUpdate(snapshot, job.generation), { session });
    return true;
  });
}

module.exports = { invalidate, confirm };
