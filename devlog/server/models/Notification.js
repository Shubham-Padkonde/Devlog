const mongoose = require('mongoose');
const { ObjectId } = mongoose.Schema.Types;

// Private routing facts only. Resolve names and links under current permissions
// on read. In particular, never copy a GitHub payload, title or comment body.
const categories = {
  assigned: 'assignments', unassigned: 'assignments', mention: 'mentions',
  'review.requested': 'reviews', 'review.approved': 'reviews', 'review.changes': 'reviews',
  'review.cancelled': 'reviews', comment: 'comments', blocked: 'blockers', unblocked: 'blockers',
  invitation: 'invitations', due: 'deadlines', automation: 'automation',
};
const schema = new mongoose.Schema({
  recipient: { type: ObjectId, required: true },
  project: { type: ObjectId, required: true },
  source: { type: String, required: true },
  kind: { type: String, required: true, enum: Object.keys(categories) },
  actor: ObjectId, issue: ObjectId, comment: ObjectId, invitation: ObjectId,
  at: { type: Date, required: true }, readAt: { type: Date, default: null },
  expiresAt: Date, due: String,
}, { versionKey: false });
schema.index({ recipient: 1, source: 1 }, { unique: true });
schema.index({ recipient: 1, at: -1, _id: -1 });
schema.index({ recipient: 1, readAt: 1, at: -1, _id: -1, project: 1 });
schema.index({ project: 1, issue: 1, kind: 1 });
schema.index({ project: 1, recipient: 1 });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
schema.statics.categories = categories;
schema.statics.optionsFor = user => Object.fromEntries([...new Set(Object.values(categories))]
  .map(key => [key, user?.inboxPreferences?.[key] !== false]));

module.exports = mongoose.model('Notification', schema);
