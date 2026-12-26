# Running and releasing DevLog

## Local development

Use Node.js 24. From `devlog/`, run `npm run install:all`. Copy `server/.env.example` to `server/.env`. Set a new random JWT signing key of at least 32 characters, for example with `openssl rand -hex 48`. Use a disposable MongoDB replica set in development. Start `npm run dev:server` and `npm run dev:client` in separate terminals. The API is on 5000, and Vite serves the UI on 5173 with API and WebSocket proxies. Sign up locally. There is no destructive seed command.

For a single origin build, set CLIENT_URL to the exact UI origin without a trailing slash, run `npm run build`, then `npm --prefix server start`. When serving locally from Express, set CLIENT_URL to http://localhost:5000. For HTTPS set NODE_ENV to production. The browser always uses /api and /socket.io on its own origin. The original split Vercel and Render deployment requires a same-origin reverse proxy or migration to this web server. A static frontend deployment alone cannot serve the new API.

## Configuration

| Variable | Use |
| --- | --- |
| MONGO_URI | Required database-specific connection string for a replica set or sharded cluster. Use a least-privilege account with permission to create application collections and indexes when initializing. |
| CLIENT_URL | Required HTTPS origin in production. The server checks browser origins and requires X-DevLog set to 1 on non-safe requests. Preserve Origin on proxy and WebSocket requests. |
| JWT_SECRET | Shared private signing key across web processes. Rotating it signs everyone out. |
| PORT | Web port, default 5000. |
| TRUST_PROXY_HOPS | Only set when the API can be reached through exactly this many trusted reverse proxies. Block direct external access to the upstream. |
| REDIS_URL | Use a dedicated Redis 7 instance for this environment. Use TLS and authentication for remote Redis. Required for multiple replicas and the worker. |
| METRICS_TOKEN | Random bearer token for /metrics. The route is unavailable without this setting. Restrict it to the monitoring network. |
| OTEL_EXPORTER_OTLP_ENDPOINT | Base URL of an authorized OTLP collector. Tracing is opt-in. Use a collector with redaction and access controls. Query-bearing requests are excluded from HTTP auto-instrumentation to avoid sending search text. |
| BACKUP_MONGO_URI, BACKUP_DIR | Worker only. Database-scoped read-only backup credentials and an absolute path to encrypted persistent storage. |
| LOG_LEVEL | Pino level, default info. Request log fields include method, route pattern, status and elapsed seconds. |

## Migration and rollback

1. Stop old writers. Take a verified snapshot and restore it in an isolated environment. Review existing project owners, membership, overdue assignments, duplicate ranks and malformed or duplicate issue IDs. Repair any project with a missing creator or a creator outside its members before enabling the new policy.
2. Start one new API against the staging copy. Initialization builds indexes, verifies the unique issue number index, adds missing project revisions and initializes the sequence from the largest DL suffix. Existing issue numbers are retained. Existing equal ranks use the issue object ID as a stable tie-breaker until the lane is rewritten. Moving a card or deleting one renumbers affected lanes transactionally.
3. Existing global admin fields have no authority in this version. Owners manage only their own projects. Old session-storage tokens are ignored. Users sign in again. New passwords and successful legacy logins use Argon2id. Keep the bcrypt compatibility reader until accounts are migrated.
4. Test a creator, member and outsider on staging. Verify cross-process events, login, logout, direct links and a real restore before scheduling the production cutover. Do not run the demo or test runner against customer data.
5. Roll back to a compatible build that reads both hash formats and preserves the sequence and session policy. The old bcrypt-only release cannot read upgraded passwords. A return to the original schema requires a planned migration or snapshot restore with intervening writes reconciled. An image rollback does not revert database changes.

## Web replicas and monitoring

From `devlog/` build `docker build --target web -t devlog-web:release .` and `docker build --target worker -t devlog-worker:release .`. The worker uses pinned Linux x86-64 MongoDB Database Tools. The web image omits the sample seed, demo entry point and dev dependencies. The app container has no local session state. The Redis adapter distributes invalidations and sign-out events. WebSocket-only transport avoids long-polling affinity requirements.

The Kubernetes file is a template. Substitute registry digests, provide a devlog-web Secret with the web configuration, a devlog-backup Secret with separate backup credentials and REDIS_URL, and an encrypted devlog-encrypted-backups PVC. Provide a metrics server for autoscaling and a TLS ingress routing all paths to the devlog Service, including WebSocket upgrades. Set idle timeout above the Socket.IO heartbeat window. Readiness checks depend on MongoDB and configured Redis. Cache reads fall back to MongoDB behind a circuit breaker, but shared limits and messaging still require Redis. Use an isolated Redis namespace per deployment. Redis Pub/Sub channels cross logical databases.

The example starts two web replicas and targets 70% CPU, up to eight. Set limits based on load measurements and database connection capacity. For subsequent compatible releases, use `KUBE_CONTEXT=... NAMESPACE=... bash ops/release.sh registry/image@sha256:...`. It waits for the current deployment to be healthy, records the prior revision, upgrades the image, and rolls back on failed readiness unless another deployment has superseded it. Serialize releases. It cannot detect a business logic regression that leaves readiness green.

Scrape /metrics on every web pod using the bearer token. Load `ops/prometheus.rules.yml` in Prometheus and route alerts to the on-call team. The example aggregates histogram buckets across replicas over five minutes and warns if p95 exceeds 500 ms for ten minutes. Tune this starting threshold with real usage.

## Backups and recovery

Run `npm --prefix server run worker` with MongoDB Database Tools installed, or use the worker image. The BullMQ scheduler queues a database-scoped gzip archive daily at 02:00 UTC and retries failed jobs. It writes a private temporary config and renames the completed archive atomically. Jobs contain no database credentials. Use encrypted, off-host storage and configure retention, off-site replication, backup age alerts and access audits. The worker does not delete old archives. A logical dump under concurrent writes does not guarantee a point-in-time snapshot. Use managed point-in-time recovery for production consistency requirements.

Regularly restore an archive with mongorestore into an empty isolated instance. For example, use `mongorestore --gzip --archive=FILE --nsFrom='devlog.*' --nsTo='restore_check.*'` against a dedicated local recovery server. Check collection counts, memberships, sequence and issue ordering. Verify sign-in and a complete board flow before accepting the recovery. Keep recovery output and archives outside the repository.
