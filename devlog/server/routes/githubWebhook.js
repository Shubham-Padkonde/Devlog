// The webhook is the only GitHub write that does not use the DevLog session.
// Authenticate the exact wire bytes *before* interpreting any provider data.
const { createHash } = require('node:crypto');
const mongoose = require('mongoose');
const { z } = require('zod');
const Project = require('../models/Project');
const { Connection, Delivery } = require('../models/Engineering');
const { fail } = require('../services/access');
const positive = z.number().int().positive();

async function stop(connection, session) {
  connection.active = false;
  for (const rule of connection.rules) rule.enabled = false;
  await connection.save({ session });
  await require('../models/Notification').deleteMany({ project: connection.project, kind: 'automation' }, { session });
  await Delivery.updateMany({
    project: connection.project, generation: connection.generation, state: { $in: ['pending', 'processing'] },
  }, {
    $set: { state: 'ignored', message: 'Repository disconnected.' }, $unset: { lease: 1, data: 1 },
  }, { session });
}

function notify(io, project) {
  io.to(project.members.map(id => 'user:' + id)).emit('engineering', { project: String(project._id) });
}

async function revoke(io, kind, payload, installationId, receipt, hash) {
  const query = { active: true, installationId };
  if (kind === 'installation_repositories' && payload.action === 'removed') {
    query.repoId = { $in: z.array(z.object({ id: positive })).parse(payload.repositories_removed).map(r => r.id) };
  } else if (kind !== 'installation' || !['deleted','suspend'].includes(payload.action)) return;
  for await (const conn of Connection.find(query).select('_id generation project repoId').lean().cursor()) {
    // One installation event may affect multiple projects. Scope each receipt
    // to its repository and keep it through disconnect and reauthorization.
    const delivery = receipt + '/' + conn.repoId;
    const digest = createHash('sha256').update(hash + '/' + conn.repoId).digest('hex');
    const project = await mongoose.connection.transaction(async session => {
      const active = await Connection.findOne({ ...query, _id: conn._id, generation: conn.generation }).session(session);
      if (!active || await Delivery.exists({ $or: [{ delivery }, { digest }] }).session(session)) return;
      const changed = Date.parse(payload.installation?.updated_at);
      if (kind === 'installation' && Number.isFinite(changed) &&
          Math.floor(changed / 1000) < Math.floor(+active.connectedAt / 1000)) return;
      await stop(active, session);
      await Delivery.create([{
        project: conn.project, repoId: conn.repoId, generation: conn.generation, installationId,
        delivery, digest, kind, at: new Date(), state: 'done', message: 'GitHub removed repository access.',
      }], { session });
      return Project.findById(active.project).select('members').session(session);
    });
    if (project) notify(io, project);
  }
}

function webhook(provider, worker, io) {
  return async (req, res) => {
    if (!provider.configured) return res.sendStatus(404);
    if (!Buffer.isBuffer(req.body) || !provider.verify(req)) return res.sendStatus(401);
    const delivery = z.uuid().parse(req.get('X-GitHub-Delivery'));
    const kind = z.string().regex(/^[a-z_]{1,64}$/).parse(req.get('X-GitHub-Event'));
    let payload;
    try { payload = JSON.parse(req.body.toString('utf8')); }
    catch { fail(400, 'Invalid event data.'); }
    if (kind === 'ping') return res.sendStatus(204);
    const installationId = positive.parse(payload?.installation?.id);
    const digest = createHash('sha256').update(req.body).digest('hex');
    if (['installation', 'installation_repositories'].includes(kind)) {
      await revoke(io, kind, payload, installationId, delivery, digest);
      return res.sendStatus(204);
    }
    const repoId = positive.parse(payload.repository?.id);
    const scope = { installationId, repoId, active: true };
    const target = await Connection.findOne(scope).lean();
    if (!target) return res.sendStatus(202);
    const event = require('../services/engineering').normalize(kind, payload);
    if (!event) return res.sendStatus(202);
    if (event.at > Date.now() + 60000) fail(400, 'Unexpected event date.');
    // The signed body hash also detects replays with a different transport ID.
    // Serialize with disconnect so a queued job cannot outlive its project.
    try {
      const changed = await mongoose.connection.transaction(async session => {
        if (await Delivery.exists({ $or: [{ delivery }, { digest }] }).session(session)) return;
        const { project, generation } = target;
        const match = await Connection.updateOne({ ...scope, project, generation },
          { $inc: { serial: 1 } }, { session, timestamps: false });
        if (!match.matchedCount) return;
        const [job] = await Delivery.create([{
          project, generation, delivery, digest, repoId, installationId, ...event,
        }], { session });
        return require('../services/githubHead').invalidate(job, session);
      });
      if (changed) {
        const p = await Project.findById(target.project).select('members');
        if (p) notify(io, p);
      }
    } catch (err) {
      if (err.code !== 11000) throw err;
    }
    worker.kick();
    res.sendStatus(202);
  };
}
module.exports = { webhook, stop, notify };
