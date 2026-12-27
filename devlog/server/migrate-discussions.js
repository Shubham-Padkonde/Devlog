// Offline, resumable one thread at a time. No implicit application or production URI.
const mongoose = require('mongoose');
const Issue = require('./models/Issue');
const Comment = require('./models/Comment');
const { migrate, pageSize } = require('./services/discussion');

async function reconcile() {
  let threads = 0;
  let comments = 0;
  const cursor = Issue.find({ commentCount: { $exists: true } })
    .select('project commentCount comments').lean().cursor();
  for await (const issue of cursor) {
    const rows = Comment.find({ project: issue.project, issue: issue._id })
      .select('position').sort('position').lean().cursor();
    let count = 0;
    for await (const row of rows) {
      if (row.position !== count++) throw Error('Discussion position mismatch');
    }
    if (issue.comments?.length || count !== issue.commentCount) throw Error('Discussion count mismatch');
    threads++;
    comments += count;
  }
  if (await Comment.countDocuments() !== comments) throw Error('Unlinked discussion records');
  return { threads, comments };
}

async function run({ apply = false } = {}) {
  const filter = { commentCount: { $exists: false }, ['comments.' + pageSize]: { $exists: true } };
  const planned = await Issue.countDocuments(filter);
  const before = await reconcile();
  if (!apply) return { planned, ...before };
  await Comment.createIndexes();
  let migrated = 0;
  const ids = Issue.find(filter).select('_id').sort('_id').lean().cursor();
  for await (const { _id } of ids) {
    const moved = await mongoose.connection.transaction(async (session) => {
      const issue = await Issue.findOne({ _id, ...filter }).session(session);
      if (!issue) return false;
      await migrate(issue, session);
      return true;
    }, { writeConcern: { w: 'majority' }, readConcern: { level: 'snapshot' } });
    if (moved) migrated++;
  }
  return { planned, migrated, ...await reconcile() };
}

if (require.main === module) {
  (async () => {
    const uri = process.env.DISCUSSION_MIGRATION_URI;
    const mode = process.argv[2];
    if (process.argv.length !== 3 || !['--dry-run', '--apply'].includes(mode) ||
      !/^mongodb(\+srv)?:\/\/[^/]+\/[^/?#\s]+(\?|$)/.test(uri)) {
      throw Error('Expected explicit mode and database');
    }
    try {
      await mongoose.connect(uri, { autoCreate: false, autoIndex: false });
      console.log(JSON.stringify(await run({ apply: mode === '--apply' })));
    } finally {
      await mongoose.disconnect();
    }
  })().catch(() => {
    console.error('Discussion migration failed. Check mode, target database and reconciliation.');
    process.exitCode = 1;
  });
}
module.exports = { run };
