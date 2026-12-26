const mongoose = require('mongoose');
const { createHash } = require('node:crypto');
const { z } = require('zod');
const { Receipt } = require('./db');
const { fail } = require('./access');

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
        const { resource, project, removed, deletedProject } = await perform(session);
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
