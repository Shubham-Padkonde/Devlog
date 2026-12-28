// Offline recovery only. No implicit production URI, overwrites or automatic cutover.
const { MongoClient } = require('mongoose').mongo;
const { readFile } = require('node:fs/promises');
const { open } = require('./services/snapshots');
const { names, decodeAndCheck, countsOf, createCollections } = require('./services/recovery');

async function restore(target, archive, secret, { dryRun = false } = {}) {
  const { records, source } = decodeAndCheck(await open(archive, secret));
  if (dryRun) return countsOf(records);
  if (!/^devlog_restore_[a-z0-9_]+$/.test(target.databaseName) || target.databaseName === source)
    throw Error('A new restore database is required');
  if ((await target.listCollections().toArray()).length) throw Error('Destination already exists');
  // A copy may predate revocation. Preserve the invitation record, but never
  // reopen pending access. Only the decoded destination copy is changed.
  const now = new Date();
  for (const project of records.projects) {
    for (const invitation of project.invitations || []) {
      if (invitation.expiresAt > now) invitation.expiresAt = now;
    }
  }
  for (const row of records.notifications) {
    if (row.kind === 'invitation' && row.expiresAt > now) row.expiresAt = now;
  }
  // Restoring a checkpoint must never publish pending work. Preserve staged
  // rows and progress for an explicit resume after the operator reconciles.
  for (const job of records.importjobs) {
    if (job.state === 'queued' || job.state === 'processing') job.state = 'paused';
  }
  require('./services/recoverEngineering').isolate(records);
  await createCollections(target);
  return target.client.withSession((session) =>
    session.withTransaction(
      async () => {
        const counts = {};
        for (const name of names) {
          const docs = records[name];
          const collection = target.collection(name);
          if (docs.length) await collection.insertMany(docs, { session });
          counts[name] = await collection.countDocuments({}, { session });
          if (counts[name] !== docs.length) throw Error('Incomplete restore');
        }
        return counts;
      },
      { writeConcern: { w: 'majority' } }
    )
  );
}

if (require.main === module) {
  (async () => {
    const { RESTORE_URI, DEVLOG_BACKUP_KEY } = process.env;
    const dryRun = process.argv[2] === '--dry-run';
    if (process.argv.length !== (dryRun ? 4 : 3)) throw Error('Unexpected arguments');
    const archive = (await readFile(process.argv.at(-1), 'utf8')).trim();
    const client = dryRun ? null : new MongoClient(RESTORE_URI);
    try {
      const counts = await restore(client?.db(), archive, DEVLOG_BACKUP_KEY, { dryRun });
      // Emit a timestamp only after a successful commit. Keep the latest receipt
      // in the recovery host's monitoring logs, never in the source database.
      console.log(JSON.stringify(dryRun ? { dryRun, counts } : { recoveredAt: new Date(), counts }));
    } finally {
      await client?.close();
    }
  })().catch(() => {
    console.error('Restore failed. Check the file, key and empty devlog_restore_ destination.');
    process.exitCode = 1;
  });
}
module.exports = { restore };
