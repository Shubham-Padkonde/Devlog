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
      enum: ['backlog', 'in-progress', 'review', 'done'],
      default: 'backlog',
    },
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

issueSchema.index({ project: 1, status: 1, order: 1 });
issueSchema.index({ project: 1, _id: -1 });
issueSchema.index({ assignee: 1, project: 1, _id: -1 });
module.exports = mongoose.model('Issue', issueSchema);
