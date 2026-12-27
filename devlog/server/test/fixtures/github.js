// Loopback-only, disposable GitHub App. Never imported by the application.
const { createHmac, createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');

const source = { fullName: 'orbit/private-engine', repoId: 9123, installationId: 8123, private: true };
function pull(number, overrides = {}) {
  const at = new Date().toISOString();
  const repo = { id: source.repoId, full_name: source.fullName, private: true };
  return {
    number, id: 75000 + number, title: 'Update orbital charts', body: '', state: 'open', draft: false,
    user: { login: 'luna' }, created_at: at, updated_at: at, merged: false, merged_at: null,
    merge_commit_sha: null, base: { ref: 'main', repo }, commits: 0,
    head: { ref: 'feature/charts', sha: number.toString(16).padStart(40, 'a'), repo },
    ...overrides,
  };
}

async function fakeGithub() {
  const app = express();
  const codes = new Map();
  const tokens = new Set();
  const github = { appId: 456, clientId: 'Iv1.local', clientSecret: randomUUID(), webhookSecret: randomUUID() };
  const repo = { ...source };
  const fake = {
    github, repo, repositories: [repo], calls: [], tokens, expiresIn: 3600,
    pulls: new Map(), reviews: new Map(), checks: new Map(), statuses: new Map(),
    deployments: new Map(), deploymentStatuses: new Map(), branches: new Map(), commits: new Map(),
    pullCommits: new Map(), outage: false, rateLimited: false, revoked: false, suspended: false,
    sign: body => 'sha256=' + createHmac('sha256', github.webhookSecret).update(body).digest('hex'),
    async callback(url) {
      if (new URL(url).origin !== github.origin) throw Error('Test OAuth must use the loopback provider');
      const response = await fetch(url, { redirect: 'manual' });
      const callback = new URL(response.headers.get('location'));
      return callback.pathname + callback.search;
    },
  };
  app.get('/login/oauth/authorize', (req, res) => {
    const { client_id, redirect_uri, state, code_challenge, code_challenge_method } = req.query;
    if (client_id !== github.clientId || !state || !code_challenge || code_challenge_method !== 'S256')
      return res.sendStatus(400);
    const callback = new URL(redirect_uri);
    if (!['localhost', '127.0.0.1'].includes(callback.hostname)) return res.sendStatus(400);
    const code = randomUUID();
    codes.set(code, { redirect_uri, code_challenge });
    callback.searchParams.set('code', code);
    callback.searchParams.set('state', state);
    res.redirect(callback.href);
  });
  app.post('/login/oauth/access_token', express.urlencoded({ extended: false }), (req, res) => {
    const { code, client_id, client_secret, code_verifier, redirect_uri } = req.body;
    const pending = codes.get(code);
    codes.delete(code);
    if (!pending || pending.redirect_uri !== redirect_uri || client_id !== github.clientId ||
      client_secret !== github.clientSecret || !code_verifier ||
      pending.code_challenge !== createHash('sha256').update(code_verifier).digest('base64url'))
      return res.json({ error: 'bad_verification_code' });
    const token = 'ghu_' + randomUUID();
    tokens.add(token);
    res.json({ access_token: token, token_type: 'bearer', expires_in: fake.expiresIn });
  });
  app.use((req, res, next) => {
    fake.calls.push(req.originalUrl);
    if (fake.outage) return res.status(503).send('Sensitive provider error');
    if (fake.rateLimited) return res.set('Retry-After', '2').sendStatus(429);
    if (!tokens.has(req.get('Authorization')?.slice(7))) return res.sendStatus(401);
    if (fake.respond?.(req, res)) return;
    next();
  });
  const page = (req, rows) => {
    const size = Number(req.query.per_page ?? 30), start = (Number(req.query.page ?? 1) - 1) * size;
    return rows.slice(start, start + size);
  };
  app.get('/user/installations', (req, res) => {
    const ids = new Set(fake.repositories.map(r => r.installationId));
    const rows = fake.revoked ? [] : Array.from(ids, id => ({
      id, app_id: github.appId, suspended_at: fake.suspended ? new Date() : null,
    }));
    res.json({ total_count: rows.length, installations: page(req, rows) });
  });
  app.get('/user/installations/:id/repositories', (req, res) => {
    const rows = fake.repositories.filter(r => r.installationId === Number(req.params.id))
      .map(r => ({ id: r.repoId, private: r.private, full_name: r.fullName }));
    if (fake.revoked || fake.suspended) return res.sendStatus(403);
    res.json({ total_count: rows.length, repositories: page(req, rows) });
  });
  app.use('/repos/:owner/:name', (req, res) => {
    if (fake.revoked || fake.suspended) return res.sendStatus(403);
    const fullName = req.params.owner + '/' + req.params.name;
    const found = fake.repositories.find(r => r.fullName === fullName);
    if (!found) return res.sendStatus(404);
    const [route, id, sub, subId] = decodeURIComponent(req.path.slice(1)).split('/');
    const number = Number(id);
    const json = value => value ? res.json(value) : res.sendStatus(404);
    if (!route) return json({ id: found.repoId, full_name: found.fullName, private: found.private });
    if (route === 'pulls') {
      if (sub === 'reviews') return json(page(req, fake.reviews.get(number) || []));
      if (sub === 'commits') return json(page(req, fake.pullCommits.get(number) || []));
      return json(fake.pulls.get(number));
    }
    if (route === 'commits') {
      if (sub === 'check-runs') {
        const rows = fake.checks.get(id) || [];
        return json({ total_count: rows.length, check_runs: page(req, rows) });
      }
      if (sub === 'statuses') return json(page(req, fake.statuses.get(id) || []));
      if (sub === 'status') {
        const statuses = fake.statuses.get(id) || [];
        return json({ sha: id, total_count: statuses.length, statuses, state: statuses[0]?.state || 'pending' });
      }
      if (sub === 'pulls') return json([...fake.pulls.values()].filter(p => p.head.sha === id || p.merge_commit_sha === id));
      return json(fake.commits.get(id));
    }
    if (route === 'branches') return json(fake.branches.get(decodeURIComponent(req.path.slice(10))));
    if (route === 'deployments') {
      if (sub !== 'statuses') return json(fake.deployments.get(number));
      const rows = fake.deploymentStatuses.get(number) || [];
      return json(subId ? rows.find(r => r.id === Number(subId)) : page(req, rows));
    }
    res.sendStatus(404);
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  github.origin = 'http://127.0.0.1:' + server.address().port;
  fake.close = () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  return fake;
}

module.exports = { fakeGithub, pull };
