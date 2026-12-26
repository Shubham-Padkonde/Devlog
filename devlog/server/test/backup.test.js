const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { start } = require('../backup');

test(
  'scheduled worker can dump and restore a disposable database',
  {
    skip: !process.env.TEST_REDIS_URL || !process.env.TEST_BACKUP,
    timeout: 90000,
  },
  async (t) => {
    const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'devlog-restore-'));
    let service;
    t.after(async () => {
      await service?.close();
      await mongoose.disconnect();
      await repl.stop();
      await fs.rm(directory, { recursive: true, force: true });
    });
    const uri = repl.getUri('devlog_test');
    await mongoose.connect(uri);
    const db = mongoose.connection.db;
    await db.collection('issues').insertOne({ issueId: 'DL-876' });
    service = await start({
      redisUrl: process.env.TEST_REDIS_URL,
      uri,
      directory,
      name: 'backup-test-' + randomUUID(),
    });
    assert.equal((await service.queue.getJobSchedulers()).length, 1);
    await service.queue.removeJobScheduler('nightly');
    const completed = once(service.worker, 'completed', { signal: AbortSignal.timeout(25000) });
    await service.queue.add('backup', {}, { removeOnComplete: true });
    const [, result] = await completed;
    await promisify(execFile)('mongorestore', [
      '--uri=' + repl.getUri(),
      '--gzip',
      '--archive=' + path.join(directory, result.archive),
      '--nsFrom=devlog_test.*',
      '--nsTo=restored.*',
    ]);
    assert.equal(
      (await mongoose.connection.client.db('restored').collection('issues').findOne()).issueId,
      'DL-876'
    );
  }
);
