const mongoose = require('mongoose');
const { ObjectId, Mixed } = mongoose.Schema.Types;

const states = ['queued', 'processing', 'paused', 'failed', 'completed', 'rolledBack', 'cancelled'];
const schema = new mongoose.Schema({
  owner: { type: ObjectId, required: true },
  // Reserved ID only. There is no project document before the publishing transaction.
  project: { type: ObjectId, required: true, unique: true },
  name: { type: String, required: true },
  site: { type: String, required: true },
  projectKey: { type: String, required: true },
  digest: { type: String, required: true },
  sessionVersion: Number,
  state: { type: String, enum: states, required: true },
  active: { type: Boolean, default: true },
  total: Number,
  processed: { type: Number, default: 0 },
  totals: Mixed,
  mapping: Mixed,
  reservedBytes: Number,
  message: String,
  expiresAt: Date,
}, { timestamps: true, versionKey: false, minimize: false });

// One private destination per owner and source project. A cancelled upload
// releases the slot. Rollback retains it to protect surviving human edits.
schema.index({ owner: 1, site: 1, projectKey: 1 }, { unique: true, partialFilterExpression: { active: true } });
schema.index({ state: 1, updatedAt: 1 });
schema.index({ owner: 1, createdAt: -1 });
module.exports = mongoose.model('ImportJob', schema);
