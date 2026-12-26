const { randomBytes } = require('node:crypto');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const mongoose = require('mongoose');

async function run() {
  if (process.env.NODE_ENV === 'production') throw Error('Demo disabled.');
  process.env.JWT_SECRET = randomBytes(48).toString('hex');
  process.env.CLIENT_URL ||= 'http://localhost:3000';
  const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  process.env.MONGO_URI = repl.getUri('devlog_demo');
  process.env.REDIS_URL = process.env.DEMO_REDIS_URL || '';
  const config = require('./services/config').configuration();
  await mongoose.connect(config.mongo);
  await require('./services/db').initialize();
  const demoUser = await require('./seed')();
  const app = await require('./app').createApp({
    mountFixtures: require('./demoAccess')(demoUser),
    clientDir: 'dist-demo',
  });
  app.server.listen(3000, process.env.DEMO_HOST || '127.0.0.1', () =>
    console.log('Isolated demo listening on port 3000')
  );
  const stop = async () => {
    await app.close();
    await mongoose.disconnect();
    await repl.stop();
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
run().catch(() => {
  console.error('Disposable demo could not start');
  process.exit(1);
});
