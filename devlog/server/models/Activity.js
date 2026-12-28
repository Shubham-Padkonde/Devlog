const mongoose = require('mongoose');
const { ObjectId } = mongoose.Schema.Types;

// Keep only identifiers and the facts that changed. Titles and comment bodies
// stay on the issue. The ObjectId is the stable public identity of an event.
const schema = new mongoose.Schema({
  project: { type: ObjectId, required: true },
  issue: ObjectId,
  actor: { type: ObjectId, required: true },
  subject: ObjectId,
  comment: ObjectId,
  review: ObjectId,
  revision: { type: Number, required: true, min: 0 },
  sequence: { type: Number, required: true, min: 0 },
  kind: {
    type: String,
    required: true,
    enum: [
      'project.created', 'project.edited', 'member.added', 'member.removed', 'member.role',
      'issue.linked', 'issue.unlinked', 'issue.blocked', 'issue.unblocked',
      'issue.created', 'issue.edited', 'issue.assigned', 'issue.moved', 'issue.commented',
      'review.requested', 'review.approved', 'review.changes', 'review.cancelled',
    ],
  },
  at: { type: Date, required: true },
  status: String,
  category: String,
  previousCategory: { type: String, enum: ['backlog', 'in-progress', 'review', 'done'] },
  role: { type: String, enum: ['member', 'viewer'] },
}, { versionKey: false });

schema.index({ project: 1, revision: 1, sequence: 1 }, { unique: true });
schema.index({ project: 1, issue: 1, revision: -1, sequence: -1 });
schema.index({ project: 1, status: 1, at: 1 }, { partialFilterExpression: { status: 'done' } });
schema.index({ project: 1, category: 1, at: 1 });
module.exports = mongoose.model('Activity', schema);
