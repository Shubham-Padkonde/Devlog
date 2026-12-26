// Entrypoint retained for the original Render start command.
async function startRender() {
  const env = process.env;
  if (!env.RENDER_EXTERNAL_URL?.startsWith('https://')) throw Error('Missing Render origin');
  env.NODE_ENV = 'production';
  env.CLIENT_URL = new URL(env.RENDER_EXTERNAL_URL).origin;
  if (env.DEVLOG_TEMPORARY === 'redirect') {
    const { previewRedirect } = require('./services/legacyRedirect');
    previewRedirect(env.RENDER_EXTERNAL_HOSTNAME).listen(Number(env.PORT ?? 5000), '0.0.0.0');
    return;
  }
  if (env.DEVLOG_TEMPORARY === '0') {
    // The standard server validates both the stable signing key and the database.
    // Never switch to a fresh database when the managed service is unreachable.
    require('./index');
    return;
  }
  if (env.DEVLOG_TEMPORARY !== '1' || env.MONGO_URI || env.REDIS_URL || env.JWT_SECRET)
    throw Error('A temporary server requires an isolated environment');
  if (!env.MONGOMS_SYSTEM_BINARY) throw Error('Missing local MongoDB binary');
  const { randomBytes } = require('node:crypto');
  const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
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

startRender().catch((error) => {
  console.error('Render service could not start', error.name);
  process.exit(1);
});
