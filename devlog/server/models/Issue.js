const mongoose = require('mongoose');

const commentSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    text: { type: String, required: true },
  },
  { timestamps: true }
);

const issueSchema = new mongoose.Schema(
  {
    issueId: { type: String, unique: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    status: {
      type: String,
      match: /^(backlog|in-progress|review|done|s-[0-9a-f]{24})$/,
      default: 'backlog',
    },
    category: { type: String, enum: ['backlog', 'in-progress', 'review', 'done'] },
    type: { type: String, enum: ['Bug', 'Task', 'Story', 'Epic'], default: 'Task' },
    labels: { type: [String], default: undefined },
    sprint: mongoose.Schema.Types.ObjectId,
    release: mongoose.Schema.Types.ObjectId,
    planOrder: Number,
    points: { type: Number, min: 0, max: 1000 },
    hours: { type: Number, min: 0, max: 10000 },
    originalKey: String,
    sourceAssignee: String,
    sourceReporter: String,
    sourceAssigneeId: String,
    sourceReporterId: String,
    reporterMapped: Boolean,
    sourceCreated: String,
    sourceUpdated: String,
    sourceResolved: String,
    parent: mongoose.Schema.Types.ObjectId,
    blockedBy: [mongoose.Schema.Types.ObjectId],
    blockedSince: Date,
    blockedMs: { type: Number, default: 0 },
    priority: {
      type: String,
      enum: ['low', 'medium', 'high', 'critical'],
      default: 'medium',
    },
    project: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true },
    assignee: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reporter: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    comments: [commentSchema],
    commentCount: { type: Number, min: 0 },
    order: { type: Number, default: 0 },
    // No schema default. Existing issues and reviews used __v before this field existed.
    contentVersion: { type: Number, min: 0 },
    label: { type: String, default: '' },
    due: { type: String, default: '' },
  },
  { timestamps: true }
);

// __v guards every write. Reviews follow only visible changes to the issue.
issueSchema.statics.contentVersionOf = (issue) => issue.contentVersion ?? issue.__v;

// Use both expressions in one $set so legacy rows start from the pre-write __v.
issueSchema.statics.versionFields = (contentChanged) => {
  const current = { $ifNull: ['$contentVersion', '$__v'] };
  return {
    __v: { $add: ['$__v', 1] },
    contentVersion: contentChanged ? { $add: [current, 1] } : current,
  };
};

// Include the two open-work fields so a deep backlog page can count and
// select IDs from the index without loading the preceding issue documents.
issueSchema.index({ project: 1, sprint: 1, planOrder: 1, _id: 1, category: 1, status: 1 });
issueSchema.index({ project: 1, release: 1, _id: 1 });
issueSchema.index({ project: 1, status: 1, order: 1, _id: 1 });
issueSchema.index({ project: 1, originalKey: 1 }, { partialFilterExpression: { originalKey: { $exists: true } } });
issueSchema.index({ project: 1, blockedBy: 1 });
issueSchema.index({ project: 1, parent: 1 });
issueSchema.index({ project: 1, blockedSince: 1 });
issueSchema.index({ project: 1, _id: -1 });
issueSchema.index({ assignee: 1, project: 1, _id: -1 });
module.exports = mongoose.model('Issue', issueSchema);
