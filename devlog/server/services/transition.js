const Issue = require('../models/Issue');
const { completed, touch, updateClock, refreshDependents } = require('./relations');

// All paths that change status use this operation in the project transaction.
async function transition(issue, lane, order, session) {
  if (issue.status === lane.id) {
    if (issue.order !== order) {
      await Issue.updateOne({ _id: issue._id }, [{ $set: { order, ...Issue.versionFields(false) } }], {
        session,
        updatePipeline: true,
        timestamps: false,
      });
    }
    return [];
  }
  const previousCategory = issue.category ?? issue.status;
  issue.set({ status: lane.id, category: lane.category, order });
  touch(issue);
  await updateClock(issue, session);
  await issue.save({ session });
  const events = [{ kind: 'issue.moved', issue: issue._id, status: lane.id, category: lane.category, previousCategory }];
  if ((previousCategory === 'done') !== completed(issue)) await refreshDependents(issue, session, events);
  return events;
}
module.exports = { transition };
