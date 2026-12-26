const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const http = require('node:http');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');

test(
  'production runtime issues secure cookies, saves data and exports OTLP spans',
  { timeout: 120000 },
  async (t) => {
    const replica = await MongoMemoryReplSet.create({
      replSet: { count: 1 },
      binary: { version: '8.0.12' },
    });
    const traces = [];
    const collector = http.createServer(async (req, res) => {
      if (req.url === '/v1/traces') for await (const chunk of req) traces.push(chunk);
      res.setHeader('Content-Type', 'application/json');
      res.end('{}');
    });
    collector.listen(0, '127.0.0.1');
    await once(collector, 'listening');
    const port = 20100 + (process.pid % 10000);
    const base = 'http://127.0.0.1:' + port + '/api/';
    const server = spawn(process.execPath, ['index.js'], {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        PORT: String(port),
        NODE_ENV: 'production',
        MONGO_URI: replica.getUri('devlog_runtime'),
        JWT_SECRET: randomUUID(),
        CLIENT_URL: 'https://app.example.test',
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:' + collector.address().port,
        OTEL_BSP_SCHEDULE_DELAY: '250',
        LOG_LEVEL: 'error',
      },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    t.after(async () => {
      if (server.exitCode === null) {
        server.kill('SIGTERM');
        await once(server, 'exit');
      }
      collector.close();
      await replica.stop();
    });
    for (let i = 0; i < 300; i++) {
      if (server.exitCode !== null) throw Error('Production process stopped');
      try {
        if ((await fetch(base + 'health')).ok) break;
      } catch {}
      await wait(200);
    }
    const headers = {
      'Content-Type': 'application/json',
      'X-DevLog': '1',
      Origin: 'https://app.example.test',
    };
    const post = (url, body) => fetch(base + url, { method: 'POST', headers, body: JSON.stringify(body) });
    const password = randomUUID();
    const signup = await post('auth/register', { name: 'Alex', email: 'alex@example.test', password });
    assert.equal(signup.status, 201);
    const cookie = signup.headers.get('set-cookie');
    assert.match(cookie, /Secure/);
    headers.Cookie = cookie.split(';')[0];
    const project = await post('projects', { name: 'Sandbox' });
    assert.equal(project.status, 201);
    const issue = await post('issues', { title: 'Smoke test', projectId: (await project.json())._id });
    assert.equal(issue.status, 201);
    assert.equal((await post('demo', {})).status, 404);
    const times = [];
    for (let i = 0; i < 30; i++) {
      const start = performance.now();
      const response = await fetch(base + 'dashboard', { headers });
      assert.equal((await response.json()).projects[0].counts.backlog, 1);
      times.push(performance.now() - start);
    }
    t.diagnostic(
      'Local dashboard, 30 serial requests, p95 ' + times.sort((a, b) => a - b)[28].toFixed(1) + ' ms'
    );
    for (let i = 0; i < 60 && !Buffer.concat(traces).includes('dashboard'); i++) await wait(100);
    const payload = Buffer.concat(traces);
    assert.ok(payload.includes('dashboard'));
    assert.ok(!payload.includes(password));
    assert.ok(!payload.includes(headers.Cookie));
  }
);
