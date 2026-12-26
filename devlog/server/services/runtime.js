const Redis = require('ioredis');
const { RedisStore } = require('rate-limit-redis');
const { rateLimit } = require('express-rate-limit');
const { createAdapter } = require('@socket.io/redis-adapter');
const prom = require('prom-client');
const log = require('pino')({ level: process.env.LOG_LEVEL || 'info' });
const latency = new prom.Histogram({
  name: 'devlog_http_seconds',
  help: 'API latency in seconds',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2, 5, 10, 20],
});
function observe(req, res, next) {
  const stop = latency.startTimer();
  res.on('finish', () => {
    const group = req.originalUrl.split(/[/?]/)[2];
    const mount = ['auth', 'projects', 'issues'].includes(group) ? '/api/' + group : '';
    const route = req.route?.path ? mount + req.route.path : 'unmatched';
    const labels = { method: req.method, route, status: res.statusCode };
    const seconds = stop(labels);
    log.info({ ...labels, seconds }, 'api');
  });
  res.set('Cache-Control', 'private, no-store');
  next();
}

function circuit(redis) {
  let failures = 0,
    openUntil = 0;
  return async function cache(key, compute) {
    if (!redis || Date.now() < openUntil) return compute();
    const failed = () => {
      if (++failures >= 3) {
        openUntil = Date.now() + 15000;
        log.warn('Suspending Redis cache for 15s');
      }
    };
    try {
      const result = await redis.get(key);
      if (result) {
        failures = 0;
        return JSON.parse(result);
      }
    } catch {
      failed();
      return compute();
    }
    const value = await compute();
    try {
      await redis.set(key, JSON.stringify(value), 'EX', 45);
      failures = 0;
    } catch {
      failed();
    }
    return value;
  };
}

async function runtime(io, url) {
  let redis, pub, sub;
  if (url) {
    redis = new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      commandTimeout: 1200,
      connectTimeout: 3000,
    });
    pub = redis.duplicate({ commandTimeout: undefined });
    sub = pub.duplicate();
    await Promise.all(
      [redis, pub, sub].map((c) => {
        c.on('error', () => log.warn('Redis connection error'));
        return c.connect();
      })
    );
    io.adapter(createAdapter(pub, sub));
  }
  function limit(scope, max, windowMs = 60000) {
    return rateLimit({
      windowMs,
      limit: max,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { message: 'Too many requests. Please try again later.' },
      store: redis
        ? new RedisStore({
            prefix: 'dl:limit:' + scope + ':',
            sendCommand: (...args) => redis.call(...args),
          })
        : undefined,
    });
  }
  return {
    cache: circuit(redis),
    limit,
    ready: () => !redis || redis.status === 'ready',
    close: () => [pub, sub, redis].forEach((c) => c?.disconnect()),
  };
}
module.exports = { runtime, circuit, log, observe, prom };
