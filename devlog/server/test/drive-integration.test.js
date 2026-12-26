const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { MongoClient } = require('mongoose').mongo;
const { randomBytes } = require('node:crypto');
const { EventEmitter, once } = require('node:events');
const { schedule } = require('../services/snapshots');
const { sourceFor, startExports } = require('../services/run-export');
const { restore } = require('../restore-snapshot');
const { access } = require('../services/drive-destination');

test(
  'a captured snapshot uploads once and restores independently of later changes',
  { timeout: 90000 },
  async (t) => {
    const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
    const client = new MongoClient(repl.getUri());
    t.after(async () => {
      await client.close();
      await repl.stop();
    });
    const db = client.db('drive_test');
    const owner = await db.collection('users').insertOne({ name: 'Fixture' });
    const project = await db
      .collection('projects')
      .insertOne({ name: 'Private', createdBy: owner.insertedId });
    for (const name of ['issues', 'sequences', 'receipts']) await db.createCollection(name);
    const secret = randomBytes(32).toString('hex');
    const files = [],
      events = new EventEmitter(),
      server = new EventEmitter();
    const log = {
      info: (entry, message) => events.emit(message, entry),
      error: () => events.emit('error', Error('unexpected error')),
    };
    const connectDrive = async () => ({
      requirePrivateFolder: async () => {},
      files: async () => files,
      async createOnce(name, bytes) {
        const item = { name, private: true, size: bytes.length, bytes };
        files.push(item);
        return item;
      },
      read: async (entry) => entry.bytes,
    });
    const launch = async () => {
      const drive = startExports({ source: sourceFor(db), log, connectDrive });
      const verified = once(events, 'DevLog Drive backup verified');
      const stop = schedule({ db, secret, log, server, drive, interval: 100 });
      const [message] = await verified;
      assert.equal(drive.ready(), true);
      await stop();
      return message;
    };
    assert.equal((await launch()).uploaded, 1);
    await db.collection('projects').updateOne({ _id: project.insertedId }, { $set: { name: 'Changed' } });
    assert.equal((await launch()).uploaded, 0);
    assert.equal(files.length, 1);
    const archive = files[0].bytes.toString('ascii');
    const isolated = client.db('devlog_restore_drive');
    const counts = await restore(isolated, archive, secret);
    assert.equal(counts.users, 1);
    assert.equal(counts.projects, 1);
    assert.equal(
      (await isolated.collection('projects').findOne({ _id: project.insertedId })).name,
      'Private'
    );
    assert.equal((await db.collection('projects').findOne({ _id: project.insertedId })).name, 'Changed');
  }
);
test('a missing or invalid grant never leaks into error messages', async () => {
  const value = 'synthetic-fixture';
  await assert.rejects(
    access('/missing-executable', 'private-folder', JSON.stringify({ refresh_token: value })),
    { message: 'Drive authentication failed' }
  );
});
