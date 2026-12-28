const mongoose = require('mongoose');
const { ObjectId } = mongoose.Schema.Types;

const schema = new mongoose.Schema({
  project: { type: ObjectId, required: true },
  name: { type: String, trim: true, required: true, maxlength: 90 },
  description: { type: String, default: '', maxlength: 2000 },
  owner: { type: ObjectId, required: true },
  targetDate: { type: String, required: true },
}, { timestamps: true });

schema.index({ project: 1, targetDate: 1, _id: 1 });
module.exports = mongoose.model('Release', schema);
