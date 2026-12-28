const mongoose = require('mongoose');
const { ObjectId } = mongoose.Schema.Types;
const schema = new mongoose.Schema({
  project: { type: ObjectId, required: true },
  owner: { type: ObjectId, required: true },
  name: { type: String, required: true },
  shared: { type: Boolean, required: true },
  pinnedBy: [ObjectId],
  mode: { type: String, enum: ['board', 'list'], required: true },
  // Validate with the same strict filter schema as board/list reads.
  query: { type: Object, default: {} },
}, { timestamps: true, minimize: false, versionKey: false });
schema.index({ project: 1, owner: 1, name: 1 }, { unique: true });
schema.index({ project: 1, shared: 1 });
module.exports = mongoose.model('SavedView', schema);
