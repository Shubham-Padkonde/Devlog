// Offline only, against an explicitly selected copy. No historical activity
// replay. Current invitations and open deadlines are the only backfill.
const mongoose = require('mongoose');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Notification = require('../models/Notification');
const { invitation, deadlines } = require('../services/notify');

async function initializeInbox(apply = false) {
  const totals = { projects: 0, invitations: 0, deadlines: 0 };
  for await (const row of Project.find({ sample: { $ne: true } }).select('_id').lean().cursor({ batchSize: 50 })) {
    const project = row._id;
    const active = await Project.findById(project).select('members createdBy +invitations').lean();
    if (!active) continue;
    totals.projects++;
    for (const invite of active.invitations || []) {
      if (invite.expiresAt <= new Date()) continue;
      totals.invitations++;
      if (apply) await mongoose.connection.transaction(async session => {
        if (await Notification.exists({ recipient: invite.recipient, source: 'invite:' + invite._id }).session(session)) return;
        await invitation(active, invite, session);
      });
    }
    let after;
    for (;;) {
      const cards = await Issue.find({ project, ...(after && { _id: { $gt: after } }),
        assignee: { $in: active.members }, due: { $gt: '' },
        $expr: { $ne: [{ $ifNull: ['$category', '$status'] }, 'done'] },
      }).sort('_id').select('assignee due category status').limit(200).lean();
      totals.deadlines += cards.length;
      if (apply && cards.length) await mongoose.connection.transaction(session => deadlines(project, cards, session));
      if (cards.length < 200) break;
      after = cards.at(-1)._id;
    }
  }
  return totals;
}

if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length && args[0] !== '--apply') || !process.env.INBOX_MIGRATION_URI)
      throw Error('An explicit database and dry run or --apply are required');
    const apply = args[0] === '--apply';
    await mongoose.connect(process.env.INBOX_MIGRATION_URI, { autoCreate: false, autoIndex: false });
    if (apply) await Notification.createIndexes();
    console.log(JSON.stringify({ apply, eligible: await initializeInbox(apply) }));
  })().catch(() => {
    console.error('Inbox initialization failed. Check INBOX_MIGRATION_URI, arguments and the offline replica set.');
    process.exitCode = 1;
  }).finally(() => mongoose.disconnect());
}
module.exports = { initializeInbox };
