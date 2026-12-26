const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { legacyRedirect } = require('../services/legacyRedirect');

const oldHost = 'devlog-ndbq.onrender.com';
const preview = 'https://devlog-workspace-sp.onrender.com';

test('the legacy redirect only runs on the original Render hostname', () => {
  for (const host of [undefined, 'localhost', new URL(preview).hostname]) {
    assert.throws(() => legacyRedirect(host), /Invalid configuration for RENDER_EXTERNAL_HOSTNAME/);
  }
});

test('the temporary redirect strips private paths, queries, referrers and fragments', async () => {
  const client = request(legacyRedirect(oldHost));
  for (const [path, route] of [
    ['/', '/'],
    ['/register?invite=example', '/register'],
    ['/login?next=https://example.org', '/login'],
    ['/projects/private/board?search=secret', '/'],
    ['//example.org/register', '/'],
  ]) {
    await client.get(path).set('Host', 'example.org').expect(302)
      .expect('Location', preview + route + '#')
      .expect('Cache-Control', 'no-store')
      .expect('Referrer-Policy', 'no-referrer');
  }
  await client.head('/register').expect(302).expect('Location', preview + '/register#');
});

test('the offline API, socket endpoints and writes never redirect to another database', async () => {
  const client = request(legacyRedirect(oldHost));
  for (const [method, path] of [
    ['get', '/api/health'],
    ['get', '/api/auth/me'],
    ['get', '/socket.io/?transport=polling'],
    ['post', '/login'],
    ['delete', '/api/projects/example'],
  ]) {
    const res = await client[method](path).expect(503);
    assert.equal(res.headers.location, undefined);
    assert.equal(res.body.status, 'unavailable');
  }
});
