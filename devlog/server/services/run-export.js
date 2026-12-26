const { join } = require('node:path');
const { access, destination } = require('./drive-destination');
const { syncSnapshots } = require('./drive-sync');

function sourceFor(db) {
  const store = db.client.db(db.databaseName + '_backups').collection('snapshots');
  return {
    async dates() {
      const rows = await store
        .find({ _id: /^\d{4}-\d{2}-\d{2}$/ }, { projection: { _id: 1 } })
        .sort({ _id: -1 })
        .limit(14)
        .toArray();
      return rows.map((row) => row._id);
    },
    get(stamp) {
      return store.findOne({ _id: stamp }, { projection: { createdAt: 1, archive: 1 } });
    },
  };
}

// Start from an already-verified capture. Delay only the Drive retry, never the Atlas job.
function startExports({ source, connectDrive, log, clock = () => new Date() }) {
  let active,
    done,
    failures = 0,
    retryAt = 0;
  function tick() {
    if (active) return active;
    const now = clock(),
      day = now.toISOString().slice(0, 10);
    if (done === day || now.getTime() < retryAt) return;
    active = (async () => {
      const drive = await connectDrive();
      const result = await syncSnapshots(source, drive, now);
      if (result.failed.length) throw Error('Backup check failed');
      if (!result.checked.includes(day)) throw Error('Missing capture');
      done = day;
      failures = 0;
      retryAt = 0;
      log.info(
        { day, uploaded: result.copied.length, checked: result.checked.length },
        'DevLog Drive backup verified'
      );
    })()
      .catch(() => {
        // Avoid logging raw filenames, document contents, HTTP headers and authorization errors.
        failures++;
        retryAt = now.getTime() + Math.min(30, 2 ** Math.min(failures - 1, 5)) * 60000;
        log.error({ day, failures }, 'DevLog Drive backup not verified');
      })
      .finally(() => {
        active = undefined;
      });
    return active;
  }
  return {
    tick,
    stop: async () => {
      await active;
    },
    ready: () => done === clock().toISOString().slice(0, 10),
  };
}

function productionExports({ db, log, token, folder }) {
  const binary = join(__dirname, '..', 'bin', 'rclone');
  return startExports({
    source: sourceFor(db),
    log,
    async connectDrive() {
      const auth = await access(binary, folder, token);
      return destination(folder, auth);
    },
  });
}
module.exports = { startExports, productionExports, sourceFor };
