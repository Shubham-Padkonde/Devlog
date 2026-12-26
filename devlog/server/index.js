require('dotenv').config({ quiet: true });
const { configuration } = require('./services/config');

async function start() {
  const { mongo, port } = configuration();
  const tracing = require('./tracing');
  const mongoose = require('mongoose');
  const { createApp } = require('./app');
  const { initialize } = require('./services/db');
  const { log } = require('./services/runtime');
  await mongoose.connect(mongo, {
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 15000,
    timeoutMS: 12000,
  });
  await initialize();
  const { server, close } = await createApp();
  server.on('error', () => {
    log.error('Unable to listen on configured port');
    process.exit(1);
  });
  server.listen(port, '0.0.0.0', () => log.info('DevLog listening'));
  const stop = async () => {
    await close();
    await mongoose.disconnect();
    await tracing.shutdown?.();
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
start().catch((err) => {
  const message = /^Invalid configuration for [A-Z_]+$/.test(err.message)
    ? err.message
    : 'Check database, session and Redis configuration';
  console.error(JSON.stringify({ level: 'error', message }));
  process.exit(1);
});
