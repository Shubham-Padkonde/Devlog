const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Redis = require('ioredis');
const { createProvider } = require('../services/githubProvider');
const { fakeGithub, pull } = require('./fixtures/github');

process.env.NODE_ENV = 'test';
const origin = 'http://localhost:5173';
const denied = { status: 403, safe: true };

async function setup(t, redis) {
  const fake = await fakeGithub();
  t.after(() => fake.close());
  const options = { github: fake.github, origin, redis };
  const provider = createProvider(options);
  const req = { user: { _id: randomUUID() }, cookies: { devlog: randomUUID() } };
  const user = req.user._id;
  const project = '1234567890abcdef12345678';
  const begin = async () => {
    const url = await provider.authorize(req, project);
    const query = Object.fromEntries(new URL(await fake.callback(url), origin).searchParams);
    return { ...req, query };
  };
  const login = async () => assert.equal(await provider.callback(await begin()), project);
  return { fake, provider, req, project, user, begin, login, options };
}

test('test overrides cannot redirect production requests and partial settings leave GitHub optional', async t => {
  const { fake } = await setup(t);
  assert.throws(() => createProvider({ github: { ...fake.github, origin: 'http://example.test' }, origin }));
  process.env.NODE_ENV = 'production';
  try {
    assert.throws(() => createProvider({ github: fake.github, origin }));
  } finally { process.env.NODE_ENV = 'test'; }
  const provider = createProvider({ github: { ...fake.github, clientSecret: '' }, origin });
  assert.equal(provider.configured, false);
  assert.equal(provider.verify({}), false);
  await assert.rejects(provider.authorize({}), { status: 503, safe: true });
});

test('one-use OAuth state binds project, browser session and user and requires a matching PKCE code', async t => {
  const { provider, begin, user, project, req, fake } = await setup(t);
  const pending = await begin();
  assert(!JSON.stringify(pending.query).includes(fake.github.clientSecret));
  await assert.rejects(provider.callback({ ...pending, user: { _id: randomUUID() } }), denied);
  await assert.rejects(provider.callback({ ...pending, cookies: { devlog: 'another session' } }), denied);
  await assert.rejects(provider.callback({ ...req, query: { code: ['a'], state: ['b'] } }), denied);
  const calls = await Promise.allSettled([provider.callback(pending), provider.callback(pending)]);
  assert.deepEqual(calls.filter(c => c.status === 'fulfilled').map(c => c.value), [project]);
  assert.equal(calls.find(c => c.status === 'rejected').reason.status, 403);
  await assert.rejects(provider.repositories('another account'), denied);
  const a = await begin(), b = await begin();
  await assert.rejects(provider.callback({ ...a, query: { ...a.query, code: b.query.code } }), denied);
  assert.equal((await provider.repositories(user)).repositories.length, 1);
  fake.tokens.clear();
  await assert.rejects(provider.repositories(user), denied);
});

test('signature validation authenticates the original bytes, including Unicode', async t => {
  const { fake, provider } = await setup(t);
  const body = Buffer.from('{"branch":"परीक्षण"}');
  const get = name => name === 'X-Hub-Signature-256' ? fake.sign(body) : undefined;
  assert(provider.verify({ get, body }));
  assert(!provider.verify({ get, body: Buffer.concat([body, Buffer.from(' ')]) }));
  assert(!provider.verify({ get, body: JSON.parse(body) }));
  for (const value of [undefined, 'bad', 'sha256=xyz', 'sha256=' + 'f'.repeat(64), [fake.sign(body)]])
    assert(!provider.verify({ get: () => value, body }));
});

test('repository selection pages across installations, rechecks suspension and rejects swapped or revoked IDs', async t => {
  const { fake, provider, login, user } = await setup(t);
  await login();
  fake.repositories.push(...Array.from({ length: 100 }, (_, i) => ({
    ...fake.repo, repoId: i + 1, fullName: 'orbit/team-' + i,
  })));
  const other = { ...fake.repo, installationId: 250, repoId: 650, fullName: 'other/allowed' };
  fake.repositories.push(other);
  const first = await provider.repositories(user);
  assert.equal(first.repositories.length, 100);
  assert.deepEqual(first.repositories[0], fake.repo);
  const second = await provider.repositories(user, first.next);
  assert.deepEqual(second.repositories, [fake.repositories[100]]);
  assert.deepEqual(await provider.repositories(user, second.next), { repositories: [other], next: null });
  assert.deepEqual(await provider.access(user, fake.repositories[100]), fake.repositories[100]);
  await assert.rejects(provider.access(user, { ...fake.repo, repoId: other.repoId }), denied);
  await assert.rejects(provider.repositories(user, 1001), denied);
  fake.suspended = true;
  assert.deepEqual((await provider.repositories(user)).repositories, []);
  await assert.rejects(provider.access(user, other), denied);
  fake.suspended = false;
  fake.revoked = true;
  await assert.rejects(provider.get(user, fake.repo, 'pulls/3'), denied);
  fake.revoked = false;
  assert.deepEqual(await provider.access(user, fake.repo), fake.repo);
});

test('provider paths use the authorized repository, fail closed on hostile responses and bound reads', async t => {
  const { fake, provider, login, user } = await setup(t);
  await login();
  const pr = pull(6);
  fake.pulls.set(6, pr);
  const get = path => provider.get(user, { ...fake.repo, fullName: 'forged/private' }, path);
  assert.deepEqual(await get('pulls/6'), pr);
  assert.deepEqual(await get('pulls/6/reviews?per_page=100'), []);
  await assert.rejects(get('pulls/7'), { safe: true, status: 404 });
  const count = fake.calls.length;
  for (const path of ['//example.test', 'pulls/../../other', 'pulls/%2e%2e', 'pulls/6#fragment', 'pulls/6?url=//evil'])
    await assert.rejects(get(path), denied);
  assert.equal(fake.calls.length, count);
  fake.respond = (_req, res) => res.redirect('/out-of-scope');
  await assert.rejects(get('pulls/6'), { status: 503, safe: true });
  assert(!fake.calls.includes('/out-of-scope'));
  fake.respond = (_req, res) => res.json({ data: 'x'.repeat(2 * 1024 * 1024) });
  await assert.rejects(get('pulls/6'), { status: 503, safe: true });
  fake.respond = (req, res) => req.path.endsWith('/repositories') &&
    res.json({ repositories: [null], total_count: 1 });
  await assert.rejects(get('pulls/6'), { status: 503, safe: true });
  fake.respond = null;
  fake.repo.fullName = 'orbit/..';
  await assert.rejects(get('pulls/6'), { status: 503, safe: true });
});

test('rate limits and provider failures are actionable without leaking provider text, keys or tokens', async t => {
  const { fake, provider, user, login } = await setup(t);
  await login();
  fake.rateLimited = true;
  await assert.rejects(provider.repositories(user), { safe: true, status: 429, retryAfter: 2 });
  fake.rateLimited = false;
  fake.outage = true;
  await assert.rejects(provider.repositories(user), e => {
    assert(e.safe && e.status === 503);
    const response = e.stack + JSON.stringify(e);
    for (const text of ['Sensitive provider error', fake.github.clientSecret, ...fake.tokens])
      assert(!response.includes(text));
    return true;
  });
  fake.outage = false;
  assert.equal((await provider.repositories(user)).repositories.length, 1);
});

test('expiring local grants disappear, including when GitHub credentials would still work', async t => {
  const { fake, provider, login, user } = await setup(t);
  fake.expiresIn = 1;
  await login();
  await new Promise(resolve => setTimeout(resolve, 1100));
  await assert.rejects(provider.repositories(user), denied);
  assert.equal(fake.calls.length, 0);
});

test('encrypted grants and single-use state work across replicas without plaintext tokens in Redis',
  { skip: !process.env.TEST_REDIS_URL }, async t => {
    const client = new Redis(process.env.TEST_REDIS_URL, { retryStrategy: () => null });
    const writes = new Map();
    const redis = {
      get: key => client.get(key),
      getdel: key => client.getdel(key),
      set(key, data, ...args) {
        writes.set(key, data);
        return client.set(key, data, ...args);
      },
    };
    t.after(async () => {
      if (writes.size) await client.del(...writes.keys());
      await client.quit();
    });
    const { provider, begin, project, options, fake, user, req } = await setup(t, redis);
    const replica = createProvider(options);
    const pending = await begin();
    assert.equal(await replica.callback(pending), project);
    await assert.rejects(provider.callback(pending), denied);
    assert.deepEqual((await provider.repositories(user)).repositories, [fake.repo]);
    const stored = JSON.stringify([...writes]);
    for (const text of [fake.github.clientSecret, pending.query.state, req.cookies.devlog, ...fake.tokens])
      assert(!stored.includes(text));
    const [name, data] = [...writes].at(-1);
    assert(await client.ttl(name) > 0);
    await redis.set(name.replace(user, 'other'), data, 'EX', 30);
    await assert.rejects(provider.repositories('other'), denied);
    await redis.set(name, data + 'x', 'EX', 30);
    await assert.rejects(provider.repositories(user), denied);
  });
