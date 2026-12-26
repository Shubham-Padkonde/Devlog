require('dotenv').config({ quiet: true });
const { configuration } = require('./services/config');

let stage = 'configuration';
async function start() {
  // The old Render hostname can temporarily serve redirects instead of the app.
  // Never switch modes in response to a database or configuration failure.
  if (process.env.DEVLOG_LEGACY_REDIRECT === '1') {
    const { legacyRedirect } = require('./services/legacyRedirect');
    const server = legacyRedirect(process.env.RENDER_EXTERNAL_HOSTNAME);
    server.listen(Number(process.env.PORT ?? 5000), '0.0.0.0', () =>
      console.info(JSON.stringify({ message: 'DevLog redirect listening' }))
    );
    return;
  }
  const { mongo, existingDb, port } = configuration();
  stage = 'dependencies';
  const tracing = require('./tracing');
  const mongoose = require('mongoose');
  stage = 'database connection';
  mongoose.set('maxTimeMS', 12000);
  await mongoose.connect(mongo, {
    ...(existingDb && { dbName: existingDb }),
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 15000,
    waitQueueTimeoutMS: 12000,
  });
  if (existingDb) {
    // Check the restored database before importing models that can create collections.
    stage = 'restored database verification';
    const collections = await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray();
    if (!['users', 'projects', 'issues'].every((name) => collections.some((c) => c.name === name))) {
      throw Error('Restored database is incomplete');
    }
  }
  stage = 'application dependencies';
  const { createApp } = require('./app');
  const { initialize } = require('./services/db');
  const { log } = require('./services/runtime');
  stage = 'database initialization';
  await initialize({ allowBackfill: process.env.ALLOW_LEGACY_BACKFILL === '1' });
  stage = 'web server and Redis';
  const drive = process.env.DEVLOG_BACKUP_KEY && process.env.DEVLOG_DRIVE_FOLDER_ID && process.env.DEVLOG_DRIVE_TOKEN
    ? require('./services/run-export').productionExports({
        db: mongoose.connection.db,
        log,
        folder: process.env.DEVLOG_DRIVE_FOLDER_ID,
        token: process.env.DEVLOG_DRIVE_TOKEN,
      })
    : undefined;
  const { server, close } = await createApp({ driveReady: drive?.ready });
  const stopSnapshots = process.env.DEVLOG_BACKUP_KEY
    ? require('./services/snapshots').schedule({
        db: mongoose.connection.db,
        secret: process.env.DEVLOG_BACKUP_KEY,
        server,
        log,
        drive,
      })
    : undefined;
  server.on('error', () => {
    log.error('Unable to listen on configured port');
    process.exit(1);
  });
  server.listen(port, '0.0.0.0', () => log.info('DevLog listening'));
  const stop = async () => {
    await close();
    await stopSnapshots?.();
    await mongoose.disconnect();
    await tracing.shutdown?.();
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
start().catch((err) => {
  // Driver messages may contain credentials, hostnames or user data.
  let message = 'Startup failed';
  const code = err.code ?? err.cause?.code;
  if (stage === 'configuration' && /^Invalid configuration for [A-Z_]+$/.test(err.message)) {
    message = err.message;
  } else if (stage === 'database initialization' && code === 'LEGACY_VERSIONS') {
    message = 'Legacy version migration required. See docs/operations.md';
  } else if (stage === 'database connection') {
    if (['ENOTFOUND', 'ENODATA', 'EAI_AGAIN'].includes(code)) message = 'MongoDB DNS lookup failed';
    else if (code === 18 || code === 8000) message = 'Check MongoDB authentication and permissions';
    else if (err.name === 'MongooseServerSelectionError') message = 'MongoDB server selection failed';
  }
  console.error(JSON.stringify({ level: 'error', stage, message }));
  process.exit(1);
});
