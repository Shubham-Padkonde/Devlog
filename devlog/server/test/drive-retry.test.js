const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { startExports } = require('../services/run-export');
test('unattended retries, midnight rollover and restarts stay idempotent', async () => {
  let now = new Date(Date.UTC(2026, 11, 26, 23, 15));
  let calls = 0;
  const day = () => now.toISOString().slice(0, 10);
  const docs = new Map(),
    files = new Map();
  const capture = () =>
    docs.set(day(), {
      _id: day(),
      createdAt: now,
      archive: Buffer.concat([Buffer.from('DevLog/1'), randomBytes(54)]).toString('base64'),
    });
  capture();
  const source = { dates: async () => [...docs.keys()], get: async (stamp) => docs.get(stamp) };
  const server = {
    clock: () => now,
    source,
    log: { info() {}, error() {} },
    async connectDrive() {
      if (++calls === 1) throw Error('timeout');
      return {
        requirePrivateFolder: async () => {},
        files: async () => Array.from(files.values()),
        async createOnce(name, data) {
          if (files.has(name)) throw Error('duplicate');
          const entry = { name, size: data.length, private: true, data };
          files.set(name, entry);
          return entry;
        },
        async read(entry) {
          return entry.data;
        },
      };
    },
  };
  const worker = startExports(server);
  await Promise.all([worker.tick(), worker.tick(), worker.tick()]);
  assert.equal(calls, 1);
  assert.equal(worker.ready(), false);
  now = new Date(now.getTime() + 60000);
  await worker.tick();
  assert.equal(worker.ready(), true);
  assert.equal(files.size, 1);
  now = new Date(now.getTime() + 3 * 3600000);
  assert.equal(worker.ready(), false);
  capture();
  await Promise.all([worker.tick(), worker.tick(), worker.tick()]);
  assert.equal(worker.ready(), true);
  assert.equal(files.size, 2);
  assert.equal(calls, 3);
  const restart = startExports(server);
  await restart.tick();
  assert.equal(restart.ready(), true);
  assert.equal(files.size, 2);
});
