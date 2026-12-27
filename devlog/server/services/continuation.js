const { createHmac } = require('node:crypto');
const { Types } = require('mongoose');
const { z } = require('zod');
const { fail } = require('./access');

const token = z.string().max(512).regex(/^[\w-]+\.[\w-]{43}$/).optional();
const size = 20;

// A cursor authenticates only a sort position. Each query separately enforces
// access. A different viewer, collection or project revision requires a restart.
function continuation(scope, cursor, { newestId = false } = {}) {
  const sign = (body) => createHmac('sha256', process.env.JWT_SECRET)
    .update(JSON.stringify(['devlog-page-v1', scope, body])).digest('base64url');
  let after;
  if (cursor) {
    const [body, signature] = cursor.split('.');
    if (signature !== sign(body)) fail(409, 'Results changed. Refresh the list.');
    const [rank, time, key] = JSON.parse(Buffer.from(body, 'base64url'));
    after = { rank, at: new Date(time), key: newestId ? new Types.ObjectId(key) : key };
  }
  // Each stream yields { rank, at, key, item }. The last key must be unique.
  const stages = [
    ...(after ? [{ $match: { $or: [
      { rank: { $gt: after.rank } },
      { rank: after.rank, at: { $lt: after.at } },
      { rank: after.rank, at: after.at, key: { [newestId ? '$lt' : '$gt']: after.key } },
    ] } }] : []),
    { $sort: { rank: 1, at: -1, key: newestId ? -1 : 1 } },
    { $limit: size + 1 },
  ];
  function page(rows) {
    const items = rows.slice(0, size).map((r) => r.item);
    if (rows.length <= size) return { items, next: null };
    const { rank, at, key } = rows[size - 1];
    const body = Buffer.from(JSON.stringify([rank, +at, key])).toString('base64url');
    return { items, next: body + '.' + sign(body) };
  }
  return { stages, page, size, after };
}

module.exports = { continuation, token };
