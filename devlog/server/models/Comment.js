const mongoose = require('mongoose');
const { ObjectId } = mongoose.Schema.Types;

const schema = new mongoose.Schema({
  project: { type: ObjectId, required: true },
  issue: { type: ObjectId, required: true },
  position: { type: Number, required: true, min: 0 },
  user: { type: ObjectId, ref: 'User', required: true },
  imported: Boolean,
  sourceAuthor: String,
  text: { type: String, required: true },
  // Preserve historical dates exactly, including absent dates.
  createdAt: Date,
  updatedAt: Date,
  mentions: { type: [ObjectId], default: undefined },
}, { versionKey: false });

schema.index({ issue: 1, position: 1 }, { unique: true });
schema.index({ project: 1, mentions: 1, createdAt: -1, _id: -1 });
module.exports = mongoose.model('Comment', schema);
