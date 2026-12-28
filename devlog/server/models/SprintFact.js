const mongoose = require('mongoose');
const { ObjectId } = mongoose.Schema.Types;

// Independent of the editable issue, mutable workflow and activity retention.
// Keep only the key and measured fields if an issue is later deleted.
const schema = new mongoose.Schema({
  project: { type: ObjectId, required: true },
  sprint: { type: ObjectId, required: true },
  issue: { type: ObjectId, required: true },
  issueId: { type: String, required: true },
  actor: { type: ObjectId, required: true },
  at: { type: Date, required: true },
  revision: { type: Number, required: true, min: 0 },
  kind: { type: String, required: true, enum: ['commit','add','remove','delete','move','estimate','finish'] },
  category: { type: String, required: true, enum: ['backlog','in-progress','review','done'] },
  points: Number,
  hours: Number,
  unassigned: Boolean,
  blockedMs: Number,
  leadMs: Number,
  cycleMs: Number,
}, { versionKey: false });

schema.index({ project: 1, sprint: 1, revision: 1, issue: 1 }, { unique: true });
schema.index({ project: 1, kind: 1, sprint: 1 });
schema.index({ project: 1, sprint: 1, issue: 1, revision: 1 });
module.exports = mongoose.model('SprintFact', schema);
