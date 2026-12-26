const assert = require('node:assert/strict');
const { randomBytes, createCipheriv } = require('node:crypto');
const { syncSnapshots } = require('../services/drive-sync');
const { test } = require('node:test');
const utc = (d) => new Date(Date.UTC(2026, 11, d, 11));
const stamp = (d) => utc(d).toISOString().slice(0, 10);
function fixture(count) {
  const docs = new Map(),
    rows = new Map();
  for (let i = 1; i <= count; i++) {
    const nonce = randomBytes(12);
    const header = Buffer.from('DevLog/1');
    const cipher = createCipheriv('aes-256-gcm', randomBytes(32), nonce);
    cipher.setAAD(header);
    const body = Buffer.concat([cipher.update('test record ' + i), cipher.final()]);
    const archive = Buffer.concat([header, nonce, cipher.getAuthTag(), body]).toString('base64');
    docs.set(stamp(i), { _id: stamp(i), createdAt: utc(i), archive });
  }
  const source = { dates: async () => Array.from(docs.keys()), get: async (stamp) => docs.get(stamp) };
  const drive = {
    requirePrivateFolder: async () => {},
    files: async () => Array.from(rows.values()),
    createOnce: async (name, bytes) => {
      assert(!rows.has(name));
      const file = { name, size: bytes.length, private: true, bytes: Buffer.from(bytes) };
      rows.set(name, file);
      return file;
    },
    read: async (file) => file.bytes,
  };
  return { docs, rows, source, drive };
}
test('fourteen days, three missed transfers, a retry, and zero duplicate files', async () => {
  const { docs, rows, source, drive } = fixture(14);
  const all = await source.dates();
  for (let i = 1; i <= 14; i++) {
    if ([3, 4, 8].includes(i)) continue;
    source.dates = async () => all.slice(0, i);
    const result = await syncSnapshots(source, drive, utc(i));
    assert.deepEqual(result.failed, []);
    assert.equal(result.checked.length, i);
    assert.equal(rows.size, i);
    assert.equal(result.copied.length, i === 5 ? 3 : i === 9 ? 2 : 1);
  }
  assert.deepEqual((await syncSnapshots(source, drive, utc(14))).copied, []);
  for (const [id, doc] of docs)
    assert.equal(rows.get('DevLog-' + id + '.dlbk').bytes.toString(), doc.archive);
});
test('a damaged copy of the same size is reported and left alone', async () => {
  const { source, drive, rows } = fixture(2);
  await syncSnapshots(source, drive, utc(2));
  const original = rows.get('DevLog-' + stamp(1) + '.dlbk');
  original.bytes[10] ^= 1;
  const result = await syncSnapshots(source, drive, utc(2));
  assert.deepEqual(result.failed, [stamp(1)]);
  assert.deepEqual(result.copied, []);
  assert.equal(original, rows.get(original.name));
});
test('refuse a shared folder before writing any files', async () => {
  const { source, drive, rows } = fixture(2);
  drive.requirePrivateFolder = async () => {
    throw Error('shared folder');
  };
  await assert.rejects(syncSnapshots(source, drive, utc(2)), /shared folder/);
  assert.equal(rows.size, 0);
});
test('interrupted transfer retries and missing capture raises an alert', async () => {
  const { source, drive, rows } = fixture(2);
  const put = drive.createOnce;
  drive.createOnce = async () => {
    throw Error('timeout');
  };
  assert.equal((await syncSnapshots(source, drive, utc(2))).failed.length, 2);
  drive.createOnce = put;
  const result = await syncSnapshots(source, drive, utc(3));
  assert.deepEqual(result.failed, [stamp(3)]);
  assert.equal(rows.size, 2);
});
test('reject invalid envelopes without accepting a stale date', async () => {
  const { docs, source, drive, rows } = fixture(2);
  docs.get(stamp(2)).archive = 'incomplete';
  docs.get(stamp(1)).createdAt = utc(2);
  assert.equal((await syncSnapshots(source, drive, utc(2))).failed.length, 2);
  assert.equal(rows.size, 0);
});
