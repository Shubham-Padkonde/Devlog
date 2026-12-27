const mongoose = require('mongoose');
const { ObjectId, Mixed } = mongoose.Schema.Types;

const schema = new mongoose.Schema({
  job: { type: ObjectId, required: true },
  project: { type: ObjectId, required: true },
  number: { type: Number, required: true },
  site: String,
  projectKey: String,
  key: String,
  originalKey: String,
  // Only valid source identities reserve keys. Invalid rows still get receipts.
  sourceId: String,
  hash: String,
  issue: ObjectId,
  issueId: String,
  outcome: { type: String, enum: ['ready', 'rejected', 'excluded', 'imported', 'preserved', 'removed', 'deleted'] },
  reasons: [String],
  unresolved: Boolean,
  // Normalized input only, erased on publication, cancellation or expiry.
  data: Mixed,
  prepared: Mixed,
}, { versionKey: false, minimize: false });

schema.index({ job: 1, number: 1 }, { unique: true });
const valid = { unique: true, partialFilterExpression: { sourceId: { $exists: true } } };
schema.index({ project: 1, site: 1, projectKey: 1, sourceId: 1 }, valid);
schema.index({ project: 1, key: 1 });
schema.index({ job: 1, key: 1 }, valid);
schema.index({ issue: 1 }, { unique: true, partialFilterExpression: { issue: { $exists: true } } });
module.exports = mongoose.model('ImportRow', schema);
