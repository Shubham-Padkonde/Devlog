const mongoose = require('mongoose');
const { ObjectId } = mongoose.Schema.Types;

const schema = new mongoose.Schema({
  project: { type: ObjectId, required: true },
  issue: { type: ObjectId, required: true },
  requester: { type: ObjectId, required: true },
  reviewer: { type: ObjectId, required: true },
  status: { type: String, enum: ['open', 'approved', 'changes', 'cancelled'], default: 'open' },
  requestedVersion: { type: Number, required: true },
  reviewedVersion: Number,
}, { timestamps: true, versionKey: false });

// Re-requesting creates a new round. An old tab can only act on its original round.
schema.index({ issue: 1, reviewer: 1 }, { unique: true, partialFilterExpression: { status: 'open' } });
schema.index({ project: 1, status: 1, reviewer: 1 });
schema.index({ project: 1, issue: 1, createdAt: -1 });
module.exports = mongoose.model('Review', schema);
