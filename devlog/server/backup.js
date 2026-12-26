// Run as a separate worker with an encrypted durable volume and read-only DB user.
const { Worker, Queue } = require('bullmq');
const Redis = require('ioredis');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');
const log = require('pino')();

async function dump(uri, directory) {
  if (!directory || !path.isAbsolute(directory) || !uri) throw Error('Backup configuration missing');
  const db = uri.split('?')[0].split('/').at(-1);
  if (!db || !/^[a-zA-Z0-9_-]+$/.test(db)) throw Error('Specify a database name in the backup URI');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const staging = await fs.mkdtemp(path.join(directory, '.working-'));
  const config = path.join(staging, 'config.yml');
  const source = path.join(staging, 'dump');
  const file = 'devlog-' + new Date().toISOString().slice(0, 10) + '-' + randomUUID() + '.archive.gz';
  try {
    await fs.writeFile(config, 'uri: ' + JSON.stringify(uri), { mode: 0o600 });
    await promisify(execFile)(
      'mongodump',
      ['--config=' + config, '--archive=' + source, '--gzip', '--quiet'],
      { timeout: 1800000, env: { PATH: process.env.PATH, HOME: process.env.HOME } }
    );
    await fs.chmod(source, 0o600);
    await fs.rename(source, path.join(directory, file));
    return file;
  } catch {
    throw Error('Backup failed. Check database and storage access.');
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}

async function start({ redisUrl, uri, directory, name = 'devlog-backups' }) {
  if (!redisUrl || !uri || !directory) throw Error('Missing worker environment');
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const queue = new Queue(name, { connection });
  const worker = new Worker(name, async () => ({ archive: await dump(uri, directory) }), {
    connection,
    concurrency: 1,
  });
  worker.on('failed', (job) => log.error({ jobId: job?.id }, 'Backup failed'));
  worker.on('completed', (job) => log.info({ jobId: job.id }, 'Backup saved'));
  worker.on('error', () => log.error('Worker connection error'));
  await queue.upsertJobScheduler(
    'nightly',
    { pattern: '0 2 * * *', tz: 'UTC' },
    {
      name: 'backup',
      opts: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 60000 },
        removeOnComplete: 30,
        removeOnFail: 30,
      },
    }
  );
  return {
    queue,
    worker,
    async close() {
      await worker.close();
      await queue.close();
      await connection.quit();
    },
  };
}

if (require.main === module) {
  require('dotenv').config({ quiet: true });
  start({
    redisUrl: process.env.REDIS_URL,
    uri: process.env.BACKUP_MONGO_URI,
    directory: process.env.BACKUP_DIR,
  })
    .then((service) => {
      process.once('SIGTERM', () => service.close());
      process.once('SIGINT', () => service.close());
    })
    .catch(() => {
      log.error('Backup worker could not start');
      process.exit(1);
    });
}
module.exports = { start, dump };
