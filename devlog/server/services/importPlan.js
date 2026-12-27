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

const previewLifetime = 30 * 60000;
function sign(user, digest, expires, destination) {
  return createHmac('sha256', process.env.JWT_SECRET)
    .update(JSON.stringify(['jira-preview-v1', user.id, user.sessionVersion, digest, expires, destination]))
    .digest('base64url');
}
function ticket(user, digest, prior) {
  const expires = Date.now() + previewLifetime;
  const destination = prior ? String(prior._id) : '';
  return [expires, destination, sign(user, digest, expires, destination)].join('.');
}
function verifyTicket(user, { token, digest }) {
  const [time, destination] = (token || '').split('.');
  const expires = Number(time);
  const expected = Buffer.from([expires, destination, sign(user, digest, expires, destination)].join('.'));
  const supplied = Buffer.from(token || '');
  if (!Number.isSafeInteger(expires) || expires < Date.now() || expected.length !== supplied.length ||
      !timingSafeEqual(expected, supplied)) fail(409, 'The file, mapping or session changed. Preview again.');
  return { issuedAt: new Date(expires - previewLifetime), destination };
}

const pending = ['queued', 'processing', 'paused', 'failed'];
async function capacity(plan, env = process.env) {
  if (env.NODE_ENV === 'test') return '';
  const estimate = Buffer.byteLength(JSON.stringify(plan)) * 2 + plan.rows.length * 1600;
  // Allow a small exercise with both services on a developer's machine.
  // A local browser pointed at a hosted database must still pass the gate.
  if (env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1', '::1'].includes(mongoose.connection.host) &&
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(env.CLIENT_URL) &&
      plan.rows.length <= 100 && estimate <= 1024 * 1024) return '';
  const configured = Number(env.DEVLOG_IMPORT_CAPACITY_BYTES);
  const verified = Date.parse(env.DEVLOG_IMPORT_VERIFIED_AT);
  const recent = Number.isSafeInteger(configured) && configured > 0 &&
    verified <= Date.now() && Date.now() - verified <= 30 * 86400000;
  const budget = recent ? configured : env.DEVLOG_BACKUP_KEY ? 8 * 1024 * 1024 : 0;
  if (!budget) return 'Confirm a tested backup capacity before importing. Preview is still available.';
  const { dataSize } = await mongoose.connection.db.stats().catch(() => ({}));
  if (!Number.isFinite(dataSize) || dataSize + estimate > budget * 0.8 ||
      await Job.exists({ state: { $in: pending } })) {
    return 'Insufficient verified backup headroom or another import is pending. Rehearse recovery before retrying.';
  }
  return '';
}

module.exports = { upload, ticket, verifyTicket, canImport, capacity, pending };
