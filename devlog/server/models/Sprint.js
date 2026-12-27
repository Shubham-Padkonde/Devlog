const mongoose = require('mongoose');
const { ObjectId } = mongoose.Schema.Types;

const schema = new mongoose.Schema({
  project: { type: ObjectId, required: true },
  name: { type: String, required: true },
  description: { type: String, default: '' },
  goal: { type: String, required: true },
  startDate: { type: String, required: true },
  endDate: { type: String, required: true },
  capacity: { type: Number, min: 0 },
  state: { type: String, enum: ['planned', 'active', 'closed'], default: 'planned' },
  startedAt: Date,
  closedAt: Date,
  destination: ObjectId,
}, { timestamps: true });

// This is also enforced in the write transaction, so callers get a useful
// conflict even if two owners' tabs submit different planned sprints.
schema.index({ project: 1 }, { unique: true, partialFilterExpression: { state: 'active' } });
schema.index({ project: 1, state: 1, createdAt: -1 });
module.exports = mongoose.model('Sprint', schema);
