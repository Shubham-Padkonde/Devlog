require('dotenv').config({ quiet: true });
const tracing = require('./tracing');
const mongoose = require('mongoose');
const { createApp } = require('./app');
const { initialize } = require('./services/db');
const { log } = require('./services/runtime');

async function start() {
  await mongoose.connect(process.env.MONGO_URI, {
    serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 15000,
    timeoutMS: 12000,
  });
  await initialize();
  const { server, close } = await createApp();
  server.listen(process.env.PORT || 5000, '0.0.0.0', () => log.info('DevLog listening'));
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
  log.error({ type: err.name }, 'Check database, session and Redis configuration');
  process.exit(1);
});
