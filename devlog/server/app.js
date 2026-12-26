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

async function createApp({ demoUser, redisUrl = process.env.REDIS_URL } = {}) {
  const app = express();
  const server = http.createServer(app);
  const origin = process.env.CLIENT_URL;
  if (!origin || process.env.JWT_SECRET?.length < 32)
    throw Error('Set CLIENT_URL and a strong JWT_SECRET (32+ characters).');
  if (process.env.NODE_ENV === 'production' && (!origin.startsWith('https://') || demoUser))
    throw Error('HTTPS required and demo disabled in production.');
  const origins = [origin];
  if (demoUser) origins.push('http://localhost:3000', 'http://127.0.0.1:3000');
  const io = new Server(server, {
    transports: ['websocket'],
    maxHttpBufferSize: 16384,
    allowRequest: (req, cb) => cb(null, origins.includes(req.headers.origin)),
  });
  initSocket(io);
  const rt = await runtime(io, redisUrl);
  if (process.env.TRUST_PROXY_HOPS) app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS));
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
  app.get('/api/health', (_req, res) => {
    const ok = mongoose.connection.readyState === 1 && rt.ready();
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'unavailable' });
  });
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
  const writes = rt.limit('writes', 100);
  app.use('/api', (req, res, next) =>
    ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? next() : writes(req, res, next)
  );
  if (demoUser) {
    app.use('/api/auth/me', (_req, res, next) => {
      res.set('X-DevLog-Demo', '1');
      next();
    });
    app.post('/api/demo', async (req, res) =>
      auth.signIn(res, await require('./models/User').findById(demoUser))
    );
  }
  app.use('/api/auth', auth.router);
  app.use('/api', verify);
  app.get('/api/dashboard', require('./routes/dashboard'));
  app.use('/api/projects', require('./routes/projects'));
  app.use('/api/issues', require('./routes/issues'));
  app.use('/api', (_req, res) => res.sendStatus(404));
  const dist = path.resolve(__dirname, '../client/dist');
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
    close: async () => {
      await io.close();
      rt.close();
    },
  };
}
module.exports = { createApp };
