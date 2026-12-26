// Offline recovery only. No implicit production URI, overwrites or automatic cutover.
const { MongoClient, BSON } = require('mongoose').mongo;
const { readFile } = require('node:fs/promises');
const { open, names } = require('./services/snapshots');

async function restore(target, archive, secret) {
  const data = BSON.deserialize(await open(archive, secret), { promoteBuffers: true });
  if (!/^devlog_restore_[a-z0-9_]+$/.test(target.databaseName) || target.databaseName === data.source)
    throw Error('A new restore database is required');
  if ((await target.listCollections().toArray()).length) throw Error('Destination already exists');
  for (const name of names) await target.createCollection(name);
  return target.client.withSession((session) =>
    session.withTransaction(
      async () => {
        const counts = {};
        for (const name of names) {
          const docs = data.collections[name].map((row) => BSON.deserialize(row, { promoteValues: false }));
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
    const archive = (await readFile(process.argv[2], 'utf8')).trim();
    const client = new MongoClient(RESTORE_URI);
    try {
      console.log(await restore(client.db(), archive, DEVLOG_BACKUP_KEY));
    } finally {
      await client.close();
    }
  })().catch(() => {
    console.error('Restore failed. Check the file, key and empty devlog_restore_ destination.');
    process.exitCode = 1;
  });
}
module.exports = { restore };
