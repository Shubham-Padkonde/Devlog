// The optional exporter trusts only a pinned private GitHub Actions workflow.
// It never accepts a user session, a shared password, a callback URL or a database name.
const { Router } = require('express');
const { rateLimit } = require('express-rate-limit');
const { createRemoteJWKSet, jwtVerify } = require('jose');
const { readDaily } = require('./snapshots');

const issuer = 'https://token.actions.githubusercontent.com';
const githubKeys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks'), {
  timeoutDuration: 5000,
  cooldownDuration: 30000,
});

function authorize(target, keys = githubKeys) {
  const match = /^([A-Za-z0-9-]+\/[A-Za-z0-9_.-]+):([1-9]\d*):([1-9]\d*)$/.exec(target);
  if (!match) throw Error('Invalid configuration for DEVLOG_GITHUB_BACKUP_TARGET');
  const [, repository, ownerId, repoId] = match;
  const ref = 'refs/heads/main';
  return async (token) => {
    const { payload } = await jwtVerify(token, keys, {
      issuer,
      audience: 'devlog-daily-backup',
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat', 'sub'],
      maxTokenAge: '5 minutes',
      clockTolerance: 5,
    });
    return (
      payload.repository_visibility === 'private' &&
      payload.repository === repository &&
      payload.repository_id === repoId &&
      payload.repository_owner_id === ownerId &&
      payload.ref === ref &&
      payload.workflow_ref === repository + '/.github/workflows/snapshot.yml@' + ref &&
      payload.runner_environment === 'github-hosted' &&
      ['schedule', 'workflow_dispatch', 'push'].includes(payload.event_name)
    );
  };
}

function backupRouter({ db, secret, target, keys }) {
  const router = Router();
  const permitted = authorize(target, keys);
  router.use(rateLimit({ windowMs: 60000, limit: 90, standardHeaders: true, legacyHeaders: false }));
  router.use(async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    const token = /^Bearer ([\w.-]+)$/.exec(req.get('Authorization') || '')?.[1];
    if (!token || token.length > 12000 || !(await permitted(token).catch(() => false))) {
      return res.sendStatus(404);
    }
    next();
  });
  router.get('/', async (_req, res) => {
    try {
      const store = db.client.db(db.databaseName + '_backups').collection('snapshots');
      const days = await store
        .find({ _id: /^\d{4}-\d{2}-\d{2}$/ }, { projection: { _id: 1 }, maxTimeMS: 8000 })
        .sort({ _id: -1 }).limit(14).toArray();
      const today = new Date().toISOString().slice(0, 10);
      if (days[0]?._id !== today) return res.sendStatus(503);
      res.json({ today, days: days.map((row) => row._id) });
    } catch {
      res.sendStatus(503);
    }
  });
  router.get('/:day', async (req, res) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(req.params.day)) return res.sendStatus(404);
    try {
      const archive = await readDaily(db, secret, req.params.day);
      res.type('application/octet-stream').send(Buffer.from(archive, 'ascii'));
    } catch {
      res.sendStatus(503);
    }
  });
  return router;
}

module.exports = { backupRouter };
