const { createHash, createHmac, timingSafeEqual } = require('node:crypto');
const mongoose = require('mongoose');
const { z } = require('zod');
const { name, fail } = require('./access');
const Project = require('../models/Project');
const Job = require('../models/ImportJob');

// A fresh board is private to its creator. Owning a sample is never an
// authority to read, export or write in a different project.
async function canImport(owner, session) {
  const scope = { members: owner, sample: { $ne: true } };
  return !!(await Project.exists({ ...scope, createdBy: owner }).session(session)) ||
    !(await Project.exists(scope).session(session));
}

const hostname = z.string().trim().toLowerCase().max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/);
const list = z.array(z.unknown()).max(10000).optional();
const settings = z.strictObject({
  name, site: hostname, columns: list, statuses: list, people: list, types: list, priorities: list,
  token: z.string().max(120).optional(),
});

// UTF-8 JSON settings, LF, then binary CSV. No temp file, multipart expansion
// or base64 conversion. The parser reads chunks with its own byte and row caps.
async function upload(req) {
  if (!req.is('application/vnd.devlog.csv')) fail(415, 'Choose a UTF-8 CSV file.');
  const stream = req[Symbol.asyncIterator]();
  const prefix = [];
  let bytes = 0;
  let first;
  for (;;) {
    const { value, done } = await stream.next();
    if (done) fail(400, 'Missing CSV data.');
    const newline = value.indexOf(10);
    const part = newline < 0 ? value : value.subarray(0, newline);
    bytes += part.length;
    if (bytes > 256 * 1024) fail(413, 'Mapping settings exceed 256 KiB.');
    prefix.push(part);
    if (newline >= 0) {
      first = value.subarray(newline + 1);
      break;
    }
  }
  let input;
  try {
    input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(prefix)));
  } catch {
    fail(400, 'Invalid CSV mapping settings.');
  }
  const { name: title, site, token, ...mapping } = settings.parse(input);
  const hash = createHash('sha256');
  async function* file() {
    if (first.length) {
      hash.update(first);
      yield first;
    }
    for await (const chunk of stream) {
      hash.update(chunk);
      yield chunk;
    }
  }
  const { parseJira } = require('./jira');
  const plan = await parseJira(file(), mapping);
  const digest = hash.update(JSON.stringify([site, title, mapping, plan])).digest('hex');
  return { name: title, site, token, plan, digest };
}

// The marker contains no Jira data or project reference. Expire it with the
// ordinary 24-hour receipt TTL, well after a 30-minute ticket's lifetime.
function markerId({ owner, site, projectKey }) {
  const key = JSON.stringify([String(owner), site, projectKey]);
  return 'jira:' + createHash('sha256').update(key).digest('hex');
}
async function generation(source, session) {
  const marker = await mongoose.model('Receipt').findById(markerId(source)).session(session).lean();
  return marker?.hash || '';
}
async function invalidate(source, session) {
  await mongoose.model('Receipt').updateOne({ _id: markerId(source) }, {
    $set: { hash: new mongoose.Types.ObjectId().toString(), created: new Date() },
  }, { upsert: true, session });
}
function sign(user, digest, expires, destination, epoch) {
  return createHmac('sha256', process.env.JWT_SECRET)
    .update(JSON.stringify(['jira-preview-v2', user.id, user.sessionVersion, digest, expires, destination, epoch]))
    .digest('base64url');
}
async function ticket(user, digest, prior, source) {
  const expires = Date.now() + 30 * 60000;
  const destination = prior ? String(prior._id) : '';
  const epoch = await generation(source);
  return [expires, destination, sign(user, digest, expires, destination, epoch)].join('.');
}
async function verifyTicket(user, { token, digest }, source, session) {
  const [time, destination] = (token || '').split('.');
  const expires = Number(time);
  const epoch = await generation(source, session);
  const expected = Buffer.from([expires, destination, sign(user, digest, expires, destination, epoch)].join('.'));
  const supplied = Buffer.from(token || '');
  if (!Number.isSafeInteger(expires) || expires < Date.now() || expected.length !== supplied.length ||
      !timingSafeEqual(expected, supplied)) fail(409, 'The destination, file, mapping or session changed. Preview again.');
  return destination;
}

const pending = ['queued', 'processing', 'paused', 'failed'];
const estimate = plan => Buffer.byteLength(JSON.stringify(plan)) * 2 + plan.rows.length * 1600;
function budgetFor(size, count, env) {
  const configured = Number(env.DEVLOG_IMPORT_CAPACITY_BYTES);
  const verified = Date.parse(env.DEVLOG_IMPORT_VERIFIED_AT);
  if (Number.isSafeInteger(configured) && configured > 0 &&
      verified <= Date.now() && Date.now() - verified <= 30 * 86400000) return configured;
  if (!env.DEVLOG_IMPORT_CAPACITY_BYTES) {
    if (env.NODE_ENV === 'test') return Infinity;
    if (env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1', '::1'].includes(mongoose.connection.host) &&
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(env.CLIENT_URL) &&
        count <= 100 && size <= 1024 * 1024) return Infinity;
  }
  return env.DEVLOG_BACKUP_KEY ? 8 * 1024 * 1024 : 0;
}

// All workers write the same sequence document *before* reading reservations.
// Concurrent attempts get a MongoDB write conflict and retry with a new snapshot.
// dbStats itself cannot run inside a transaction. Charge only the unmaterialized
// part of each reservation in addition to the bytes already stored in MongoDB.
async function reserve(job, session, env = process.env) {
  const size = job.reservedBytes;
  const db = mongoose.connection.db;
  if (session) await db.collection('sequences').updateOne({ _id: 'DL' }, { $inc: { importRevision: 1 } }, { session });
  const budget = budgetFor(size, job.total, env);
  if (budget === Infinity) return '';
  if (!budget) return 'Confirm a tested backup capacity before importing. Preview is still available.';
  const jobs = await Job.find({ state: { $in: pending } }).select('reservedBytes total').session(session).lean();
  const bytes = await mongoose.model('ImportRow').aggregate([
    { $match: { job: { $in: jobs.map(j => j._id) } } },
    { $group: { _id: '$job', bytes: { $sum: { $bsonSize: '$$ROOT' } } } },
  ]).session(session);
  const existing = new Map(bytes.map(row => [String(row._id), row.bytes]));
  let remaining = job._id ? 0 : size;
  for (const current of jobs) {
    const stored = existing.get(String(current._id)) || 0;
    // Older paused v4 imports have no explicit reservation.
    const reserved = current.reservedBytes ?? stored * 2 + current.total * 1600;
    remaining += Math.max(0, reserved - stored);
  }
  const { dataSize } = await db.stats().catch(() => ({}));
  if (!Number.isFinite(dataSize + remaining) || dataSize + remaining > budget * 0.8)
    return 'Insufficient verified backup headroom. Rehearse recovery before retrying.';
  return '';
}
const capacity = (plan, env) => reserve({ reservedBytes: estimate(plan), total: plan.rows.length }, null, env);

module.exports = { upload, ticket, verifyTicket, invalidate, canImport, capacity, pending, reserve, estimate };
