const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { configuration } = require('../services/config');

const base = {
  NODE_ENV: 'production',
  JWT_SECRET: randomUUID(),
  CLIENT_URL: 'https://devlog.example.test',
  MONGO_URI: 'mongodb://127.0.0.1:27017/devlog?replicaSet=rs0',
};
test('settings fail closed without disclosing the invalid values', () => {
  const invalid = {
    JWT_SECRET: [undefined, '', ' '.repeat(50), 'short', 'a'.repeat(31), '  ' + randomUUID()],
    MONGO_URI: [undefined, '', 'https://example.test', 'mongodb://host', 'mongodb://host:bogus/private'],
    MONGO_EXISTING_DB: ['', 'admin', 'config', 'LOCAL', 'a'.repeat(64), 'db?x', 'db/path', ' db'],
    CLIENT_URL: [
      undefined,
      '',
      'http://example.test',
      'https://example.test/x',
      'https://name:pass@example.test',
      '*',
    ],
    PORT: ['', '0', '80.5', '65536', '-1', ' 80'],
    TRUST_PROXY_HOPS: ['true', '-1', '1.1', '0.0.0.0', '33', ' '],
    REDIS_URL: ['http://redis', 'redis://', 'redis://localhost:0', 'redis://localhost/nonnumber'],
    WEB_REPLICAS: ['many', '0', '2'],
    METRICS_TOKEN: ['short'],
    NODE_ENV: ['prod'],
  };
  for (const [key, values] of Object.entries(invalid)) {
    for (const value of values)
      assert.throws(() => configuration({ ...base, [key]: value }), {
        message: 'Invalid configuration for ' + (key === 'WEB_REPLICAS' && value === '2' ? 'REDIS_URL' : key),
      });
  }
  assert.equal(configuration(base).port, 5000);
  assert.equal(
    configuration({
      ...base,
      WEB_REPLICAS: '2',
      REDIS_URL: 'rediss://localhost:6379/0',
      TRUST_PROXY_HOPS: '1',
    }).hops,
    1
  );
});
test('invalid startup exits before any database connection or listener', () => {
  const result = spawnSync(process.execPath, ['index.js'], {
    encoding: 'utf8',
    timeout: 4500,
    env: { ...base, JWT_SECRET: 'hidden-test-value' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid configuration for JWT_SECRET/);
  assert.doesNotMatch(result.stdout + result.stderr, /hidden-test-value|listening|mongodb:\/\//i);
});
test('a failed MongoDB lookup identifies the stage without printing connection details', () => {
  const result = spawnSync(process.execPath, ['-e', `
    require('mongoose').connect = async (uri) => {
      throw Object.assign(new Error('querySrv ' + uri), { code: 'ENOTFOUND' });
    };
    require('./index');
  `], { encoding: 'utf8', timeout: 10000, env: base });
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stderr), {
    level: 'error',
    stage: 'database connection',
    message: 'MongoDB DNS lookup failed',
  });
  assert.doesNotMatch(result.stdout + result.stderr, /127\.0\.0\.1|listening|mongodb:\/\//i);
});
