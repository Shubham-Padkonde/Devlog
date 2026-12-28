const { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } = require('node:crypto');
const { EncryptJWT, jwtDecrypt } = require('jose');

const validId = n => Number.isSafeInteger(n) && n > 0;
const opaque = () => randomBytes(32).toString('base64url');
const hash = s => createHash('sha256').update(s).digest('base64url');
const pageSize = 100, pages = 10;

function stop(status, message, retryAfter) {
  throw Object.assign(Error(message), { safe: true, status, retryAfter });
}
const unavailable = () => stop(503, 'GitHub is unavailable. Try again later.');
function expired() {
  throw Object.assign(Error('GitHub authorization is missing or expired. Authorize GitHub again.'),
    { status: 403, safe: true, expired: true });
}
const denied = () => stop(403, 'Authorize GitHub again and check access to the selected repository.');

// No credentials in MongoDB, backups or Redis keys. Authenticate the namespace,
// account and record purpose as the encrypted audience to prevent token swaps.
function grants(redis, config, origin) {
  const local = new Map();
  const namespace = 'dl:github:' + hash(origin + '/' + config.appId + '/' + config.clientId) + ':';
  const key = new Uint8Array(hkdfSync('sha256', config.clientSecret, namespace, 'github-grants-v1', 32));
  async function put(id, data, seconds) {
    const name = namespace + id;
    try {
      const value = await new EncryptJWT(data).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
        .setAudience(name).setExpirationTime(Math.floor(Date.now() / 1000) + seconds).encrypt(key);
      if (redis) return await redis.set(name, value, 'EX', seconds);
      if (local.size >= 10000 && !local.has(name)) unavailable();
      local.set(name, value);
      setTimeout(() => { if (local.get(name) === value) local.delete(name); }, seconds * 1000).unref();
    } catch { unavailable(); }
  }
  async function read(id, consume = false) {
    const name = namespace + id;
    let value;
    try {
      if (redis) value = consume ? await redis.getdel(name) : await redis.get(name);
      else {
        value = local.get(name);
        if (consume) local.delete(name);
      }
    } catch { unavailable(); }
    if (!value) expired();
    try {
      return (await jwtDecrypt(value, key, {
        audience: name, keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'],
      })).payload;
    } catch { expired(); }
  }
  return { put, read };
}

// Do not follow redirects, log upstream errors or trust response Content-Length.
// The limit applies to decompressed bytes, including chunked responses.
async function request(url, options, limit = 2 * 1024 * 1024) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4500), ...options, redirect: 'manual' });
    if (!res.ok) {
      await res.body?.cancel();
      const retry = res.headers.get('retry-after');
      const limited = res.headers.get('x-ratelimit-remaining') === '0';
      if (res.status === 429 || (res.status === 403 && (retry || limited))) {
        const wait = Number(retry) || Math.ceil(Number(res.headers.get('x-ratelimit-reset')) - Date.now() / 1000);
        stop(429, 'GitHub rate limit reached. Try again later.', wait > 0 ? Math.min(wait, 3600) : 60);
      }
      if (res.status === 401) expired();
      if (res.status === 403) denied();
      if (res.status === 404) stop(404, 'GitHub resource unavailable.');
      unavailable();
    }
    const parts = [];
    let bytes = 0;
    for await (const part of res.body) {
      bytes += part.length;
      if (bytes > limit) unavailable();
      parts.push(part);
    }
    return JSON.parse(Buffer.concat(parts).toString());
  } catch (error) {
    if (error.safe) throw error;
    unavailable();
  }
}

function createProvider({ origin, redis, github }) {
  if (github && (process.env.NODE_ENV !== 'test' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(github.origin)))
    throw Error('GitHub fixtures require a local test server');
  const config = github || {
    appId: Number(process.env.DEVLOG_GITHUB_APP_ID),
    clientId: process.env.DEVLOG_GITHUB_CLIENT_ID,
    clientSecret: process.env.DEVLOG_GITHUB_CLIENT_SECRET,
    webhookSecret: process.env.DEVLOG_GITHUB_WEBHOOK_SECRET,
  };
  const { appId, clientId, clientSecret, webhookSecret } = config;
  const configured = validId(appId) && !!clientId && clientSecret?.length >= 32 && webhookSecret?.length >= 32;
  const login = github?.origin || 'https://github.com';
  const api = github?.origin || 'https://api.github.com';
  const callbackUrl = origin + '/api/github/callback';
  const vault = configured && grants(redis, config, origin);
  const ready = () => { if (!configured) stop(503, 'GitHub is not configured.'); };

  function verify(req) {
    if (!configured || !Buffer.isBuffer(req.body)) return false;
    const signature = req.get('X-Hub-Signature-256');
    if (typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
    const mac = createHmac('sha256', webhookSecret).update(req.body).digest();
    return timingSafeEqual(mac, Buffer.from(signature.slice(7), 'hex'));
  }

  function stateKey(req, state) {
    if (!req.cookies?.devlog || !req.user?._id) denied();
    return 'state:' + hash(JSON.stringify([req.user._id, req.cookies.devlog, state]));
  }
  async function authorize(req, project) {
    ready();
    const state = opaque(), verifier = opaque();
    await vault.put(stateKey(req, state), { project, verifier }, 600);
    return login + '/login/oauth/authorize?' + new URLSearchParams({
      client_id: clientId, redirect_uri: callbackUrl, state, code_challenge: hash(verifier),
      code_challenge_method: 'S256', prompt: 'select_account',
    });
  }
  async function callback(req) {
    ready();
    const { code, state } = req.query;
    if (typeof state !== 'string' || !/^[\w-]{43}$/.test(state)) denied();
    const { project, verifier } = await vault.read(stateKey(req, state), true);
    if (typeof code !== 'string' || !/^[\w-]{1,256}$/.test(code)) denied();
    const grant = await request(login + '/login/oauth/access_token', {
      method: 'POST', headers: { Accept: 'application/json' },
      body: new URLSearchParams({
        client_id: clientId, client_secret: clientSecret, code, code_verifier: verifier, redirect_uri: callbackUrl,
      }),
    }, 16384);
    if (grant?.token_type !== 'bearer' || typeof grant.access_token !== 'string' ||
        !/^[\w.-]{1,1024}$/.test(grant.access_token) ||
        (grant.expires_in !== undefined && !validId(grant.expires_in))) denied();
    // No refresh token retained. Even non-expiring tokens require reauthorization.
    await vault.put('user:' + req.user._id, { token: grant.access_token }, Math.min(28800, grant.expires_in ?? 28800));
    return project;
  }

  // Parallel check, status and review reads for one grant can share an
  // in-flight access lookup. Never reuse a completed permission decision.
  const pending = new Map();
  async function authorized(user) {
    ready();
    const { token } = await vault.read('user:' + user);
    const signal = AbortSignal.timeout(4500);
    const headers = {
      Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token,
      'User-Agent': 'DevLog', 'X-GitHub-Api-Version': '2026-03-10',
    };
    return path => {
      if (!path.startsWith('/user/')) return request(api + path, { headers, signal });
      const key = hash(token) + path;
      if (!pending.has(key)) pending.set(key, request(api + path, { headers, signal })
        .finally(() => pending.delete(key)));
      return pending.get(key);
    };
  }
  async function installations(read) {
    const data = await read('/user/installations?per_page=' + pageSize);
    if (!Array.isArray(data?.installations) || data.installations.length > pageSize) unavailable();
    return data.installations.filter(i => i?.app_id === appId && validId(i.id) && i.suspended_at === null);
  }
  async function inventory(read, installationId, page) {
    const data = await read('/user/installations/' + installationId + '/repositories?per_page=' + pageSize + '&page=' + page);
    if (!Array.isArray(data?.repositories) || data.repositories.length > pageSize ||
        !Number.isSafeInteger(data.total_count) || data.total_count < 0) unavailable();
    const repositories = data.repositories.map(row => {
      const { id, full_name, private: restricted } = row ?? {};
      if (!validId(id) || typeof restricted !== 'boolean' || typeof full_name !== 'string' ||
          !/^[a-zA-Z0-9-]{1,100}\/[a-zA-Z0-9_.-]{1,100}$/.test(full_name) ||
          ['.', '..'].includes(full_name.split('/')[1])) unavailable();
      return { installationId, repoId: id, fullName: full_name, private: restricted };
    });
    return { repositories, more: page < pages && page * pageSize < data.total_count };
  }
  // Numeric cursor encodes an installation slot and a page within it. Each
  // selection request costs two reads even for owners of large organizations.
  async function repositories(user, cursor = 1) {
    if (!validId(cursor) || cursor > pages * pageSize) denied();
    const read = await authorized(user);
    const list = await installations(read);
    const i = Math.floor((cursor - 1) / pages), page = (cursor - 1) % pages + 1;
    if (!list[i]) return { repositories: [], next: null };
    const result = await inventory(read, list[i].id, page);
    return {
      repositories: result.repositories,
      next: result.more ? cursor + 1 : list[i + 1] ? (i + 1) * pages + 1 : null,
    };
  }

  async function check(read, { installationId, repoId }) {
    if (!validId(installationId) || !validId(repoId)) denied();
    if (!(await installations(read)).some(i => i.id === installationId)) denied();
    for (let page = 1; page <= pages; page++) {
      const { repositories, more } = await inventory(read, installationId, page);
      const match = repositories.find(r => r.repoId === repoId);
      if (match) return match;
      if (!more) break;
    }
    denied();
  }
  async function access(user, repo) {
    return check(await authorized(user), repo);
  }
  async function get(user, repo, path) {
    // No caller-supplied host, repository name, redirects or unbounded URLs.
    if (typeof path !== 'string' || path.length > 300 ||
        !/^(?:pulls\/\d+(?:\/(?:reviews|commits))?|commits\/[a-f0-9]{40}\/(?:check-runs|status|statuses|pulls)|deployments\/\d+(?:\/statuses(?:\/\d+)?)?)(?:\?[a-zA-Z0-9_=&-]+)?$/.test(path)) denied();
    const read = await authorized(user);
    const { fullName } = await check(read, repo);
    return read('/repos/' + fullName + '/' + path);
  }

  return { configured, authorize, callback, repositories, access, get, verify };
}

module.exports = { createProvider };
