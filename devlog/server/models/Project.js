const mongoose = require('mongoose');

const projectSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    members: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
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
module.exports = mongoose.model('Project', projectSchema);
