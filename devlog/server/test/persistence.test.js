const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { randomUUID, randomBytes } = require('node:crypto');
const { restore } = require('../restore-snapshot');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { MongoClient } = require('mongoose').mongo;

const env = {
  DEVLOG_TEMPORARY: '0',
  RENDER_EXTERNAL_URL: 'https://devlog.example.test',
  NODE_ENV: 'production',
  PORT: String(33000 + (process.pid % 10000)),
  JWT_SECRET: randomUUID(),
};
const origin = 'http://127.0.0.1:' + env.PORT + '/api/';

test('Render refuses to start an empty database when required secrets are absent', () => {
  for (const missing of ['MONGO_URI', 'JWT_SECRET']) {
    const config = { ...env, MONGO_URI: 'mongodb://127.0.0.1:27017/example' };
    delete config[missing];
    const result = spawnSync(process.execPath, ['preview.js'], { env: config, encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp('Invalid configuration for ' + missing));
    assert.ok(!result.stderr.includes(env.JWT_SECRET));
  }
});

test('Render keeps accounts, sessions, projects and issues when the web instance restarts', {
  timeout: 180000,
}, async (t) => {
  // Database has its own lifecycle, just like the managed service.
  const database = await MongoMemoryReplSet.create({
    replSet: { count: 1 },
    binary: { version: '8.0.12' },
  });
  const config = {
    ...env,
    MONGO_URI: database.getUri('restart_test'),
    DEVLOG_BACKUP_KEY: randomBytes(32).toString('hex'),
  };
  let server;
  async function start() {
    server = spawn(process.execPath, [config.MONGO_EXISTING_DB ? 'index.js' : 'preview.js'], {
      env: config,
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    for (let attempt = 0; attempt < 300; attempt++) {
      if (server.exitCode !== null) throw Error('Server stopped during startup');
      try {
        if ((await fetch(origin + 'health')).ok) return;
      } catch {}
      await wait(200);
    }
    throw Error('Server did not become ready');
  }
  async function stop() {
    if (server && server.exitCode === null && !server.signalCode) {
      const exit = once(server, 'exit');
      server.kill('SIGTERM');
      await exit;
    }
  }
  t.after(async () => {
    await stop();
    await database.stop();
  });
  const headers = { Origin: env.RENDER_EXTERNAL_URL, 'X-DevLog': '1', 'Content-Type': 'application/json' };
  async function request(path, data, status = 200) {
    const response = await fetch(origin + path, {
      method: data ? 'POST' : 'GET', headers, body: JSON.stringify(data),
    });
    assert.equal(response.status, status, path);
    if (response.headers.has('set-cookie')) headers.Cookie = response.headers.get('set-cookie').split(';')[0];
    return response.json();
  }
  await start();
  const credentials = { email: 'restart@example.test', password: randomUUID() };
  const { user } = await request('auth/register', { ...credentials, name: 'Sam' }, 201);
  const project = await request('projects', { name: 'Release checks' }, 201);
  const issue = await request('issues', { projectId: project._id, title: 'Keep this issue' }, 201);
  await stop();
  // Exercise the original service's entrypoint and the same-cluster cutover.
  config.MONGO_URI = database.getUri('original');
  config.MONGO_EXISTING_DB = 'misspelled';
  config.CLIENT_URL = config.RENDER_EXTERNAL_URL;
  const wrongDb = spawnSync(process.execPath, ['index.js'], { env: config, encoding: 'utf8', timeout: 30000 });
  assert.equal(wrongDb.status, 1);
  assert.match(wrongDb.stderr, /restored database verification/);
  config.MONGO_EXISTING_DB = 'restart_test';
  await start();
  // The backup key alone must never enable the export route.
  assert.equal((await fetch(origin + 'backup/daily')).status, 401);
  assert.equal((await fetch(origin + 'backup/daily', { headers })).status, 404);
  assert.equal((await request('auth/me')).user._id, user._id);
  delete headers.Cookie;
  assert.equal((await request('auth/login', credentials)).user._id, user._id);
  const saved = (await request('dashboard')).projects[0];
  assert.equal(saved._id, project._id);
  assert.equal(saved.counts.backlog, 1);
  assert.equal((await request('issues/' + issue._id)).title, issue.title);
  const client = await MongoClient.connect(config.MONGO_URI);
  try {
    for (const name of ['original', 'misspelled']) {
      assert.deepEqual(await client.db(name).listCollections().toArray(), []);
    }
    await stop();
    const store = client.db('restart_test_backups').collection('snapshots');
    const latest = await store.findOne({ _id: 'latest' });
    const restored = client.db('devlog_restore_test');
    await restore(restored, latest.archive, config.DEVLOG_BACKUP_KEY);
    config.MONGO_EXISTING_DB = restored.databaseName;
    delete config.DEVLOG_BACKUP_KEY;
    await start();
    delete headers.Cookie;
    assert.equal((await request('auth/login', credentials)).user._id, user._id);
    assert.equal((await request('dashboard')).projects[0]._id, project._id);
    assert.equal((await request('issues/' + issue._id)).title, issue.title);
  } finally {
    await client.close();
  }
});
