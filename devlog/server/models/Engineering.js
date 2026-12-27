// No credentials, OAuth codes, webhook bodies or arbitrary provider URLs are persisted.
const mongoose = require('mongoose');
const { Schema } = mongoose;
const { ObjectId, Mixed } = Schema.Types;
const required = type => ({ type, required: true });
const scope = { project: required(ObjectId), repoId: required(Number) };

const rule = new Schema({
  trigger: { type: String, enum: ['opened', 'changes_requested', 'merged', 'failed', 'deployed'], required: true },
  from: String, target: String, enabled: Boolean, enabledAt: Date,
}, { _id: false });
const connection = new Schema({
  ...scope, owner: required(ObjectId), installationId: required(Number),
  active: Boolean, generation: required(String), connectedAt: Date, rules: [rule],
  syncedAt: Date, syncCursor: Number, syncStarted: Date,
  serial: { type: Number, default: 0 },
}, { timestamps: true });
const exclusive = { unique: true, partialFilterExpression: { active: true } };
// An event has a single, unambiguous destination. A new generation fences old queued work.
connection.index({ project: 1 }, exclusive);
connection.index({ repoId: 1 }, exclusive);
connection.index({ project: 1, repoId: 1 }, { unique: true });
connection.index({ installationId: 1, active: 1 });

const link = new Schema({
  ...scope, issue: required(ObjectId), number: required(Number), hidden: Boolean, manual: Boolean,
  title: String, author: String, state: String, branch: String, sha: String, mergeSha: String,
  trusted: Boolean, movedVersion: Number, pullAt: Date, updatedAt: Date, review: String, ci: String, ciPartial: Boolean,
  warning: Boolean, deployed: Boolean, environment: String, reviewAt: Date, ciAt: Date,
  syncedAt: Date, syncedSha: String, syncGeneration: String, headPending: Boolean,
  deployedAt: Date, checks: Mixed, reviews: Mixed, moveAt: Date,
}, { minimize: false });
link.index({ project: 1, repoId: 1, hidden: 1, number: 1 });
link.index({ project: 1, repoId: 1, hidden: 1, syncGeneration: 1 });
link.index({ project: 1, repoId: 1, issue: 1, number: 1 }, { unique: true });
link.index({ project: 1, repoId: 1, issue: 1, moveAt: -1 });
for (const key of ['number', 'sha', 'mergeSha']) link.index({ project: 1, repoId: 1, [key]: 1 });

const result = new Schema({ issue: ObjectId, issueId: String, action: String, message: String }, { _id: false });
const delivery = new Schema({
  ...scope, installationId: required(Number), generation: required(String),
  delivery: required(String), digest: String, kind: required(String), data: Mixed, at: required(Date),
  state: { type: String, enum: ['pending','processing','done','ignored','failed'], default: 'pending' },
  attempts: { type: Number, default: 0 }, availableAt: { type: Date, default: Date.now },
  lease: String, message: String, results: [result],
}, { timestamps: true, minimize: false });
delivery.index({ delivery: 1 }, { unique: true });
delivery.index({ digest: 1 }, { unique: true, partialFilterExpression: { digest: { $exists: true } } });
delivery.index({ state: 1, availableAt: 1, _id: 1 });
delivery.index({ project: 1, repoId: 1, generation: 1, 'data.sha': 1, at: -1 });
delivery.index({ project: 1, repoId: 1, generation: 1, 'data.number': 1, at: -1 },
  { partialFilterExpression: { kind: 'pull_request' } });
delivery.index({ project: 1, repoId: 1, createdAt: -1, _id: -1 });
delivery.index({ project: 1, repoId: 1, 'results.issue': 1, createdAt: -1, _id: -1 });

module.exports = {
  Connection: mongoose.model('EngineeringConnection', connection, 'engineeringconnections'),
  Link: mongoose.model('PullLink', link, 'pulllinks'),
  Delivery: mongoose.model('EngineeringDelivery', delivery, 'engineeringdeliveries'),
};
