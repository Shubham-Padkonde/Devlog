// Separate short-lived interview deployment. Never point this process at Atlas.
const { randomBytes } = require('node:crypto');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');

async function startPreview() {
  const env = process.env;
  if (env.DEVLOG_TEMPORARY !== '1' || env.MONGO_URI || env.REDIS_URL || env.JWT_SECRET)
    throw Error('A temporary server requires an isolated environment');
  if (!env.RENDER_EXTERNAL_URL?.startsWith('https://') || !env.MONGOMS_SYSTEM_BINARY)
    throw Error('Missing public origin or local MongoDB binary');
  env.NODE_ENV = 'production';
  env.CLIENT_URL = new URL(env.RENDER_EXTERNAL_URL).origin;
  env.JWT_SECRET = randomBytes(48).toString('hex');
  const repl = await MongoMemoryReplSet.create({
    binary: { version: '8.0.12', systemBinary: env.MONGOMS_SYSTEM_BINARY },
    replSet: {
      count: 1,
      ip: '127.0.0.1',
      args: ['--wiredTigerCacheSizeGB', '0.25', '--oplogSize', '50'],
    },
  });
  env.MONGO_URI = repl.getUri('devlog_preview');
  // Normal HTTPS-only sessions, access checks and rate limits. No seed or demo routes.
  require('./index');
}

startPreview().catch((error) => {
  console.error('Temporary service could not start', error.name);
  process.exit(1);
});
