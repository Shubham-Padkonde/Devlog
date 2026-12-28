// Small Render deployments. Capture and restore stay internal. Export only verified ciphertext.
const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');
const { promisify } = require('node:util');
const gzip = promisify(require('node:zlib').gzip);
const gunzip = promisify(require('node:zlib').gunzip);
const { BSON } = require('mongoose').mongo;

const { names, format, countsOf, unpack, decodeAndCheck, registeredSchemas } = require('./recovery');
const limit = 8 * 1024 * 1024;
const header = Buffer.from('DevLog/1');
const day = (date) => date.toISOString().slice(0, 10);

function keyOf(secret) {
  if (!/^[a-f0-9]{64}$/i.test(secret)) throw Error('Invalid configuration for DEVLOG_BACKUP_KEY');
  return Buffer.from(secret, 'hex');
}

async function capture(db, date) {
  registeredSchemas(); // Never report success after accidentally omitting a new application collection.
  return db.client.withSession((session) =>
    session.withTransaction(
      async () => {
        const records = {};
        let bytes = 0;
        for (const name of names) {
          const rows = (records[name] = []);
          // Preserve BSON types, including IDs, timestamps and password hashes.
          const cursor = db.collection(name).find({}, { session, raw: true, batchSize: 100 });
          for await (const row of cursor) {
            bytes += row.length;
            if (bytes > limit) throw Error('Snapshot size limit exceeded');
            rows.push(row);
          }
        }
        const counts = countsOf(records);
        const data = BSON.serialize({ format, source: db.databaseName, createdAt: date, counts, records });
        if (data.length > limit) throw Error('Snapshot size limit exceeded');
        return { data, counts };
      },
      { readConcern: { level: 'snapshot' }, readPreference: 'primary', timeoutMS: 45000 }
    )
  );
}

async function seal(data, secret) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyOf(secret), nonce);
  cipher.setAAD(header);
  const body = Buffer.concat([cipher.update(await gzip(data)), cipher.final()]);
  return Buffer.concat([header, nonce, cipher.getAuthTag(), body]).toString('base64');
}

async function open(archive, secret) {
  const file = Buffer.from(archive, 'base64');
  if (!file.subarray(0, 8).equals(header)) throw Error('Unsupported snapshot format');
  const cipher = createDecipheriv('aes-256-gcm', keyOf(secret), file.subarray(8, 20));
  cipher.setAAD(header);
  cipher.setAuthTag(file.subarray(20, 36));
  const compressed = Buffer.concat([cipher.update(file.subarray(36)), cipher.final()]);
  return gunzip(compressed, { maxOutputLength: limit });
}

async function snapshot(db, secret, date = new Date(), log) {
  const store = db.client.db(db.databaseName + '_backups').collection('snapshots');
  const stamp = day(date);
  const previous = await store.findOne({ _id: 'latest' });
  if (previous) await open(previous.archive, secret); // Reject accidental key rotation before a write.
  const { data, counts } = await capture(db, date);
  decodeAndCheck(data);
  const archive = await seal(data, secret);
  const size = { bytes: data.length, remainingBytes: limit - data.length };
  const record = { createdAt: date, archive, counts, ...size };
  const majority = { writeConcern: { w: 'majority' } };

  // Keep the first point of the UTC day. A deployment or edit never replaces it.
  const daily = await store.updateOne(
    { _id: stamp },
    { $setOnInsert: record },
    { upsert: true, ...majority }
  );
  const stored = await store.findOne({ _id: stamp });
  const original = await open(stored.archive, secret);
  if (daily.upsertedCount && !original.equals(data)) throw Error('Daily snapshot verification failed');

  // A slow older instance must not roll back a more recent checkpoint.
  await store.updateOne({ _id: 'latest' }, { $setOnInsert: record }, { upsert: true, ...majority });
  await store.updateOne({ _id: 'latest', createdAt: { $lt: date } }, { $set: record }, majority);
  const latest = await store.findOne({ _id: 'latest' });
  const verified = await open(latest.archive, secret);
  if (latest.createdAt <= date && !verified.equals(data)) throw Error('Checkpoint verification failed');

  // Prune only this backup collection, after a successful authenticated readback.
  const stale = await store
    .find({ _id: /^\d{4}-\d{2}-\d{2}$/ }, { projection: { _id: 1 } })
    .sort({ _id: -1 })
    .skip(14)
    .toArray();
  if (stale.length) await store.deleteMany({ _id: { $in: stale.map((r) => r._id) } }, majority);
  if (data.length >= 0.8 * limit) log?.warn?.(size, 'DevLog snapshot at or above 80% capacity');
  log?.info({ counts, ...size }, 'DevLog snapshot verified');
  return counts;
}

// Authenticate both the ciphertext and its binding to the requested database and day.
async function readDaily(db, secret, stamp) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(stamp)) throw Error('Invalid day');
  const store = db.client.db(db.databaseName + '_backups').collection('snapshots');
  const row = await store.findOne({ _id: stamp }, { maxTimeMS: 8000 });
  if (!row || day(row.createdAt) !== stamp) throw Error('Missing daily snapshot');
  if (Buffer.from(row.archive, 'base64').toString('base64') !== row.archive) throw Error('Invalid encoding');
  const data = unpack(await open(row.archive, secret));
  if (
    data.source !== db.databaseName ||
    data.createdAt.getTime() !== row.createdAt.getTime() ||
    !data.expected.every((name) => data.records[name].length === row.counts[name])
  ) throw Error('Snapshot metadata mismatch');
  return row.archive;
}

function schedule({ db, secret, server, log, interval = 60000, clock = () => new Date() }) {
  keyOf(secret);
  let dirty = true;
  let lastDay;
  let active;
  function run() {
    if (active) return active;
    const now = clock();
    if (!dirty && day(now) === lastDay) return;
    dirty = false;
    active = snapshot(db, secret, now, log)
      .then(() => {
        lastDay = day(now);
      })
      .catch((err) => {
        dirty = true;
        log.error(
          { code: err.code, sizeLimit: err.message === 'Snapshot size limit exceeded' },
          'DevLog snapshot failed, retry scheduled'
        );
      })
      .finally(() => {
        active = undefined;
      });
    return active;
  }
  function observe(req, res) {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return;
    res.once('finish', () => {
      if (res.statusCode < 300) dirty = true;
    });
  }
  // Workers commit independently of the HTTP response. Coalesce every
  // acknowledgment into the existing polling cycle, including commits that
  // arrive while a snapshot is already being captured.
  const changed = () => { dirty = true; };
  server.on('engineeringCommitted', changed);
  server.on('importCommitted', changed);
  server.on('request', observe);
  const timer = setInterval(run, interval);
  timer.unref();
  run(); // Catch up on cold starts, including after a missed UTC midnight.
  return async () => {
    clearInterval(timer);
    server.off('engineeringCommitted', changed);
    server.off('importCommitted', changed);
    server.off('request', observe);
    await active;
    if (dirty) await run();
  };
}

module.exports = { schedule, snapshot, open, names, readDaily };
