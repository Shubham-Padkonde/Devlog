const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;
const invitation = new mongoose.Schema({
  recipient: { type: ObjectId, ref: 'User', required: true },
  role: { type: String, enum: ['member', 'viewer'], required: true },
  createdAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true },
});

const projectSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    members: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    // Existing projects have no viewers, so all previous members retain write access.
    mutedMentions: { type: [ObjectId], select: false },
    viewers: [{ type: ObjectId, ref: 'User' }],
    planning: Boolean,
    sample: { type: Boolean, default: false },
    invitations: { type: [invitation], select: false, default: undefined },
    workflow: {
      type: [new mongoose.Schema({
        id: String, category: String, name: String, wip: Number,
      }, { _id: false })],
      default: undefined,
    },
    labels: { type: [String], default: undefined },
    revision: { type: Number, default: 0 },
    historyStartedAt: Date,
    // Private read cursors never travel with rosters, dashboards or socket notices.
    seenBy: {
      type: Map,
      of: new mongoose.Schema({ revision: Number, sequence: Number }, { _id: false }),
      select: false,
    },
    icon: { type: String, default: 'layers' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

projectSchema.index({ members: 1 });
// Expiration is enforced during reads and acceptance. A TTL index on this
// embedded array would delete the entire project.
projectSchema.index({ 'invitations.recipient': 1, 'invitations.expiresAt': 1 });
module.exports = mongoose.model('Project', projectSchema);
