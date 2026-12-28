const express = require('express');
const http = require('node:http');
const path = require('node:path');
const { Server } = require('socket.io');
const mongoose = require('mongoose');
const { ZodError } = require('zod');
const { runtime, log, observe, prom } = require('./services/runtime');
const { initSocket } = require('./socket/socket');
const { verify } = require('./middleware/verifyToken');
const auth = require('./routes/auth');

async function createApp({ mountFixtures, redisUrl = process.env.REDIS_URL, clientDir = 'dist', backupRouter, processImports = true, github, processEngineering = true } = {}) {
  const { origin, hops, production } = require('./services/config').configuration({
    ...process.env,
    REDIS_URL: redisUrl,
  });
  if (production && (mountFixtures || clientDir !== 'dist')) throw Error('Fixtures disabled');
  if (github && process.env.NODE_ENV !== 'test') throw Error('GitHub fixtures disabled');
  const app = express();
  const server = http.createServer(app);
  const origins = [origin];
  if (mountFixtures) origins.push('http://localhost:3000', 'http://127.0.0.1:3000');
  const io = new Server(server, {
    transports: ['websocket'],
    maxHttpBufferSize: 16384,
    allowRequest: (req, cb) => cb(null, origins.includes(req.headers.origin)),
  });
  initSocket(io);
  const rt = await runtime(io, redisUrl);
  const provider = require('./services/githubProvider').createProvider({ origin, redis: rt.redis, github });
  const engineering = require('./services/engineering').worker({ provider, io, server, enabled: processEngineering });
  if (hops) app.set('trust proxy', hops);
  server.requestTimeout = 20000;
  server.headersTimeout = 10000;
  server.setTimeout(25000);
  app.use(
    require('helmet')({
      contentSecurityPolicy: {
        directives: {
          'connect-src': ["'self'", origin, origin.replace(/^http/, 'ws')],
          'upgrade-insecure-requests': process.env.NODE_ENV === 'production' ? [] : null,
        },
      },
    })
  );
  app.use(require('compression')({ threshold: 768 }));
  app.get('/api/health', async (_req, res) => {
    const ok = mongoose.connection.readyState === 1 && (await rt.ready());
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'unavailable' });
  });
  app.post('/api/github/webhook',
    express.raw({ type: 'application/json', limit: '1mb', inflate: false }),
    require('./routes/githubWebhook').webhook(provider, engineering, io));
  if (backupRouter) app.use('/api/backup/daily', backupRouter);
  app.get('/metrics', async (req, res) => {
    if (!process.env.METRICS_TOKEN || req.get('Authorization') !== 'Bearer ' + process.env.METRICS_TOKEN)
      return res.sendStatus(404);
    res.type(prom.register.contentType).send(await prom.register.metrics());
  });
  app.use(
    '/api',
    observe,
    (req, res, next) => {
      if (req.headers.origin && !origins.includes(req.headers.origin)) return res.sendStatus(403);
      if (!['HEAD', 'GET', 'OPTIONS'].includes(req.method) && req.get('X-DevLog') !== '1')
        return res.sendStatus(403);
      req.io = io;
      req.cache = rt.cache;
      next();
    },
    require('cors')({ origin: origins, credentials: true }),
    require('cookie-parser')(),
    express.json({ limit: '32kb' })
  );

  app.use(['/api/auth/login', '/api/auth/register'], rt.limit('auth', 20, 600000));
  app.use('/api/projects/:id/candidates', rt.limit('search', 45));
  const queries = rt.limit('queries', 240);
  const writes = rt.limit('writes', 100);
  app.use('/api', (req, res, next) =>
    ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? next()
      : req.method === 'POST' && ['/search','/issues/query','/issues/query/mine','/issues/query/board'].includes(req.path)
        ? queries(req,res,next) : writes(req, res, next)
  );
  mountFixtures?.(app);
  app.use('/api/auth', auth.router);
  app.use('/api', verify);
  const integrations = require('./routes/engineering');
  app.get('/api/github/callback', (req, res) => integrations.callback(provider, req, res, origin));
  app.use('/api/projects/:id/engineering', integrations.router(provider));
  const imports = require('./services/importWorker').worker(server, io, processImports);
  app.use('/api/imports', rt.limit('imports', 240), require('./routes/imports')(imports));
  app.get('/api/projects/:id/export', rt.limit('exports', 10), require('./routes/export'));
  app.use('/api', require('./routes/discovery'));
  app.get('/api/dashboard', require('./routes/dashboard'));
  const { today, seen, handoff } = require('./routes/today');
  app.use('/api/inbox', require('./routes/inbox'));
  app.get('/api/today', today);
  app.post('/api/projects/:id/seen', seen);
  app.get('/api/projects/:id/handoff', handoff);
  app.use('/api/projects/:id/planning', require('./routes/planning'));
  app.use('/api/projects/:id/releases', require('./routes/releases'));
  app.get('/api/projects/:id/sprints/:sprint/report', require('./routes/sprintReport'));
  app.use('/api/projects', require('./routes/projects'));
  app.use('/api/issues', require('./routes/issues'));
  app.use('/api', (_req, res) => res.sendStatus(404));
  const dist = path.resolve(__dirname, '../client', clientDir);
  app.use(express.static(dist, { index: false }));
  app.get('/{*path}', (req, res) => res.sendFile(path.join(dist, 'index.html')));
  app.use((err, req, res, _next) => {
    if (err.safe) return res.status(err.status).json({ message: err.message });
    if (err.code === 11000) return res.status(409).json({ message: 'This record already exists.' });
    if (err instanceof ZodError || err.name === 'ValidationError' || err.status === 400) {
      return res.status(400).json({ message: 'Please check the submitted fields.' });
    }
    if (err.status === 413) return res.sendStatus(413);
    log.error({ type: err.name, code: err.code }, 'Request failed');
    res.status(503).json({ message: 'Service unavailable. Please try again.' });
  });
  return {
    app,
    server,
    engineering,
    close: async () => {
      await engineering.close();
      await imports.close();
      await io.close();
      await rt.close();
    },
  };
}
module.exports = { createApp };
