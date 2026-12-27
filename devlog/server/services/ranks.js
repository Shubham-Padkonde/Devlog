const Issue = require('../models/Issue');
const { fail } = require('./access');

const asc = { order: 1, _id: 1 };
const desc = { order: -1, _id: -1 };
function beyond(row, direction, inclusive = false) {
  const op = direction > 0 ? '$gt' : '$lt';
  return {
    $or: [
      { order: { [op]: row.order } },
      { order: row.order, _id: { [inclusive ? op + 'e' : op]: row._id } },
    ],
  };
}
function stale() {
  fail(409, 'The cards at this position changed. Refresh the board and try again.');
}

async function append(project, status, session) {
  const last = await Issue.findOne({ project, status }).sort(desc).select('order').lean().session(session);
  return last ? last.order + 1 : 0;
}

// Only when two doubles have no space left. Outer anchors are never rewritten.
// Stop instead of grabbing a whole column if even this window is exhausted.
async function spread(scope, previous, next, session) {
  const read = (row, direction) =>
    Issue.find({ $and: [scope, beyond(row, direction, true)] })
      .sort(direction === 1 ? asc : desc)
      .limit(33)
      .select('order')
      .lean()
      .session(session);
  const left = await read(previous, -1);
  const right = await read(next, 1);
  const a = left.length === 33 ? left.pop().order : left.at(-1).order - 1024;
  const b = right.length === 33 ? right.pop().order : right.at(-1).order + 1024;
  const rows = [...left.reverse(), null, ...right];
  const writes = [];
  let last = a;
  let rank;
  for (const [i, row] of rows.entries()) {
    const order = a + ((i + 1) * (b - a)) / (rows.length + 1);
    if (!(last < order && order < b)) stale();
    last = order;
    if (!row) rank = order;
    else if (row.order !== order)
      writes.push({
        updateOne: {
          filter: { _id: row._id },
          update: [{ $set: { order, ...Issue.versionFields(false) } }],
          timestamps: false,
        },
      });
  }
  if (writes.length) await Issue.bulkWrite(writes, { session, timestamps: false });
  return rank;
}

async function rankFor(issue, move, session) {
  const scope = { project: issue.project, status: move.status, _id: { $ne: issue._id } };
  const read = (condition = {}) =>
    Issue.find({ $and: [scope, condition] })
      .sort(asc)
      .select('order')
      .lean()
      .session(session);
  let previous, next;
  if (move.toIndex !== undefined) {
    // Compatibility for pre-upgrade clients. The board sends stable neighbor IDs.
    const i = move.toIndex;
    const rows = await read()
      .skip(Math.max(0, i - 1))
      .limit(2);
    if (i && !rows.length) stale();
    previous = i ? rows[0] : null;
    next = rows[i ? 1 : 0];
  } else if (move.previous !== undefined || move.next !== undefined) {
    if (move.previous === undefined || move.next === undefined) fail(400, 'Supply both neighbors.');
    if (move.previous) {
      previous = (await read({ _id: move.previous }).limit(1))[0];
      if (!previous) stale();
    }
    next = (await read(previous ? beyond(previous, 1) : {}).limit(1))[0];
    if ((next ? String(next._id) : null) !== move.next) stale();
  } else {
    return append(issue.project, move.status, session);
  }
  if (!next) return previous ? previous.order + 1 : 0;
  if (!previous) return next.order - 1;
  const middle = (previous.order + next.order) / 2;
  return middle > previous.order && middle < next.order ? middle : spread(scope, previous, next, session);
}

module.exports = { append, rankFor };
