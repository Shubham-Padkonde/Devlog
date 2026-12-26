// Do not put raw settings (including URLs with credentials) in exceptions.
function invalid(field) {
  throw new Error('Invalid configuration for ' + field);
}
function integer(value, field, min, max) {
  if (!/^(0|[1-9]\d*)$/.test(value) || Number(value) < min || Number(value) > max) invalid(field);
  return Number(value);
}
function url(value, field, protocols) {
  const parsed = URL.parse(value);
  if (!parsed?.hostname || !protocols.includes(parsed.protocol) || value.trim() !== value) invalid(field);
  return parsed;
}

function configuration(env = process.env) {
  const { JWT_SECRET: secret, MONGO_URI: mongo, CLIENT_URL: origin, REDIS_URL: redisUrl } = env;
  if (!secret || secret.trim().length < 32 || secret !== secret.trim()) invalid('JWT_SECRET');
  const production = env.NODE_ENV === 'production';
  if (env.NODE_ENV && !['production', 'test', 'development'].includes(env.NODE_ENV)) invalid('NODE_ENV');
  const client = url(origin, 'CLIENT_URL', production ? ['https:'] : ['https:', 'http:']);
  if (client.origin !== origin) invalid('CLIENT_URL');
  const port = integer(env.PORT ?? '5000', 'PORT', 1, 65535);
  const hops = integer(
    env.TRUST_PROXY_HOPS === '' ? '0' : (env.TRUST_PROXY_HOPS ?? '0'),
    'TRUST_PROXY_HOPS',
    0,
    32
  );
  const replicas = integer(env.WEB_REPLICAS ?? '1', 'WEB_REPLICAS', 1, 10000);
  if (replicas > 1 || redisUrl) {
    const redis = url(redisUrl, 'REDIS_URL', ['redis:', 'rediss:']);
    if (!/^\/?\d*$/.test(redis.pathname) || redis.port === '0') invalid('REDIS_URL');
  }
  if (env.OTEL_EXPORTER_OTLP_ENDPOINT)
    url(env.OTEL_EXPORTER_OTLP_ENDPOINT, 'OTEL_EXPORTER_OTLP_ENDPOINT', ['https:', 'http:']);
  if (env.METRICS_TOKEN && env.METRICS_TOKEN.trim().length < 32) invalid('METRICS_TOKEN');
  if (!mongo || mongo.trim() !== mongo || !/^mongodb(\+srv)?:\/\/[^/]+\/[^/?#\s]+(\?|$)/.test(mongo))
    invalid('MONGO_URI');
  try {
    // The driver checks host syntax, options and ports without opening a connection.
    new (require('mongoose').mongo.MongoClient)(mongo);
  } catch {
    invalid('MONGO_URI');
  }
  const existingDb = env.MONGO_EXISTING_DB;
  if (existingDb !== undefined && (!/^[a-zA-Z0-9_-]{1,63}$/.test(existingDb) ||
      /^(admin|config|local)$/i.test(existingDb))) invalid('MONGO_EXISTING_DB');
  return { mongo, existingDb, origin, port, hops, redisUrl, production };
}
module.exports = { configuration };
