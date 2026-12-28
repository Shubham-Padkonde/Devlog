// One independent disposable MongoDB replica set per run. No configured app
// database, delivery service or Jira API is used. Requires Database Tools.
process.env.LOG_LEVEL = 'silent';
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const http = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { fixture, send } = require('./import-fixture');
const { initialize, models } = require('../services/db');
const { createApp } = require('../app');
const execute = promisify(execFile);

async function benchmark(size) {
  const db = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'devlog-import-'));
  const credentials = { email: 'casey@example.test', password: randomUUID() };
  let server;
  const start = () => performance.now();
  const elapsed = t => Math.round(performance.now() - t);
  const source = db.getUri('devlog_bench');
  async function listen(uri) {
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGO_URI: uri, CLIENT_URL: 'http://localhost:5173',
      LOG_LEVEL: 'silent', JWT_SECRET: randomUUID(),
    });
    await mongoose.connect(uri);
    await initialize();
    server = await createApp({ redisUrl: '' });
    await new Promise(resolve => server.server.listen(0, '127.0.0.1', resolve));
    return http.agent(server.app).set('X-DevLog', '1');
  }
  try {
    const api = await listen(source);
    await api.post('/api/auth/register').send({ name: 'Casey', ...credentials }).expect(201);
    const csv = fixture(size);
    const stats = { size, bytes: Buffer.byteLength(csv) };
    const opts = { site: 'bench.example.test', name: 'Catalog rehearsal' };
    let t = start();
    const plan = (await send(api, 'preview', opts, csv).expect(200)).body;
    stats.previewMs = elapsed(t);
    assert.equal(await mongoose.model('Project').countDocuments(), 0);
    assert.equal(plan.totals.ready, size - 3);
    t = start();
    const job = (await send(api, 'confirm', { ...opts, token: plan.token }, csv).expect(202)).body;
    stats.confirmMs = elapsed(t);
    const poll = start();
    const url = '/api/imports/' + job._id;
    let receipt;
    do {
      await delay(250);
      receipt = (await api.get(url).expect(200)).body;
      assert(!['paused', 'failed', 'cancelled'].includes(receipt.state), receipt.message);
      assert(elapsed(poll) < 180000, 'Import exceeded the rehearsal timeout');
    } while (receipt.state !== 'completed');
    stats.workerAndReceiptMs = elapsed(poll);
    stats.confirmToReceiptMs = elapsed(t);
    stats.counts = receipt.totals;
    assert.equal(receipt.rows.length, size);
    assert.equal(receipt.totals.imported, size - 3);
    assert.equal(new Set(receipt.rows.filter(row => row.issueId).map(row => row.issueId)).size, size - 3);
    const counts = async () => Object.fromEntries(await Promise.all(models.map(async m =>
      [m.collection.collectionName, await m.countDocuments()])));
    stats.collections = await counts();
    assert.equal(stats.collections.activities, 0);
    assert.equal(stats.collections.importrows, size);
    // Stop all writers. Verify a real archive into another database, including
    // indexes, stable identity and a replay using a new session after restore.
    await server.close();
    server = null;
    await mongoose.disconnect();
    const archive = path.join(dir, 'backup.gz');
    t = start();
    await execute('mongodump', ['--uri=' + source, '--gzip', '--archive=' + archive]);
    stats.compressedBytes = (await fs.stat(archive)).size;
    await execute('mongorestore', [
      '--uri=' + db.getUri(), '--gzip', '--archive=' + archive,
      '--nsFrom=devlog_bench.*', '--nsTo=devlog_restore_rehearsal.*',
    ]);
    stats.archiveRoundTripMs = elapsed(t);
    const copy = await listen(db.getUri('devlog_restore_rehearsal'));
    assert.deepEqual(await counts(), stats.collections);
    await copy.post('/api/auth/login').send(credentials).expect(200);
    const restored = (await copy.get(url).expect(200)).body;
    assert.deepEqual(restored.rows, receipt.rows);
    const board = (await copy.get('/api/issues/board').query({ projectId: job.project }).expect(200)).body;
    assert.equal(Object.values(board.counts).reduce((n, v) => n + v, 0), size - 3);
    const first = (await copy.get('/api/issues/' + receipt.rows[2].issue).expect(200)).body;
    assert.equal(first.relations.blockedBy[0].issueId, receipt.rows[1].issueId);
    const preview = (await send(copy, 'preview', opts, csv).expect(200)).body;
    t = start();
    const replay = (await send(copy, 'confirm', { ...opts, token: preview.token }, csv).expect(200)).body;
    stats.replayMs = elapsed(t);
    assert.equal(replay.totals.unchanged, size - 3);
    assert.deepEqual(await counts(), stats.collections);
    const output = await copy.get('/api/projects/' + job.project + '/export?format=json').expect(200);
    assert.equal(output.body.issues.length, size - 3);
    stats.jsonBytes = Buffer.byteLength(output.text);
    console.log(JSON.stringify(stats));
  } finally {
    await server?.close();
    await mongoose.disconnect();
    await db.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
(async () => {
  for (const n of [1000, 10000]) await benchmark(n);
})().catch(error => { console.error(error); process.exitCode = 1; });
