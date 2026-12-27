# Running and releasing DevLog

## Local development

Use Node.js 24. From `devlog/`, run `npm run install:all`. Copy `server/.env.example` to `server/.env`. Set a new random JWT signing key of at least 32 characters, for example with `openssl rand -hex 48`. Use a disposable MongoDB replica set in development. Start `npm run dev:server` and `npm run dev:client` in separate terminals. The API is on 5000, and Vite serves the UI on 5173 with API and WebSocket proxies. Sign up locally. There is no destructive seed command.

For a single origin build, set CLIENT_URL to the exact UI origin without a trailing slash, run `npm run build`, then `npm --prefix server start`. When serving locally from Express, set CLIENT_URL to http://localhost:5000. For HTTPS set NODE_ENV to production. The browser always uses /api and /socket.io on its own origin. The original split Vercel and Render deployment requires a same-origin reverse proxy or migration to this web server. A static frontend deployment alone cannot serve the new API.

## One origin for an interview

1. Use one Node 24 process, a dedicated temporary MongoDB replica set and fictional accounts. For a local-only walkthrough, `npm run demo` launches an isolated database and binds to 127.0.0.1 on port 3000. Stop it with Ctrl+C. Never expose demo access to an untrusted network.
2. For a hosted walkthrough, install dependencies and run `npm run build` in `devlog/`. Set `NODE_ENV=production`, `WEB_REPLICAS=1`, a fresh `JWT_SECRET`, `MONGO_URI`, `CLIENT_URL=https://devlog.example.test` with your real HTTPS hostname, and the host's `PORT`. Run `npm --prefix server start`. No Redis or backup worker is needed for this single process. Create the accounts using registration. Public registration is open, so restrict the interview host at the network boundary.
3. Terminate TLS on one reverse proxy. Forward every path to Express with the original Origin, Host and correct forwarding headers. Support HTTP/1.1 Upgrade and Connection for `/socket.io/`. For exactly one trusted hop set `TRUST_PROXY_HOPS=1`. Keep the upstream private. Do not cache authenticated API responses. Use an idle timeout of at least 75 seconds.
4. Verify `GET /api/health`, sign in, create a project and issue, then open `/projects/<project-id>/board?issue=<issue-id>` in a new browser. Check sign-in returns to the issue and refresh the page. Express serves index.html for SPA navigation. Check another account receives edits and loses access when removed. Confirm a WebSocket upgrade and a Live indicator after data synchronization.

### Moving from Vercel and Render

Keep the existing hostname and DNS configuration recorded for rollback. Stage the combined web service on Render or another WebSocket-capable host, with the repository subdirectory `devlog` as the build root. Build with `npm run install:all && npm run build` and explicitly install development dependencies for Vite during the build. Use runtime production settings only for the server. Remove old browser API host variables and any static-only rewrites. Point the custom domain at this service once the staged database and TLS checks pass. Retire the separate Vercel frontend and old API writers after cutover. A split deployment must proxy both API and WebSocket routes on the same origin, including cookies and upgrades. Existing tokens and cookies on other domains require a new login.

### Existing Render service with a server-only build command

If the service root is already `devlog/server`, the build command is `npm install` and the start command is `npm start`, set `DEVLOG_BUILD_CLIENT=1` on that web service. The install hook runs a locked client install including Vite and builds the production assets. It needs the adjacent `devlog/client` directory and does not pass server credentials to the frontend commands. Use the combined build root above if the platform isolates subdirectories. For client-only commits, verify that Render has actually built the new commit because a server-only root can filter out changes to the client.

Set `NODE_VERSION=24`, `NODE_ENV=production` and the exact HTTPS service origin as `CLIENT_URL`. Keep signing and database credentials in Render's secret settings. After deployment, verify the deployed Git SHA and check that `/api/health` returns JSON with status ok, `/api/auth/me` requires a session and `/projects/example/board` returns the React shell. Test member notifications with two signed-in browsers on a disposable deployment.

If MongoDB reports `querySrv ENOTFOUND`, check whether the configured Atlas cluster is active and whether the MongoDB hostname still matches the Atlas connection dialog. Resume an inactive free cluster before retrying. A DNS failure occurs before authentication. Never log a connection string or paste it into a ticket.

### Restoring the original Render service

The [primary service](https://devlog-ndbq.onrender.com/) runs the full application with `DEVLOG_LEGACY_REDIRECT=0`. Set `CLIENT_URL` to that origin without the trailing slash. Keep the database credentials and signing key in Render. When moving to a verified copy on the same cluster, set `MONGO_EXISTING_DB` to the copy's name. Verify all user, project and issue IDs, account and owner relationships, version fields and issue numbers before switching. The original database stays available for recovery. Point any backup jobs at the active copy as well.

Check the primary service directly. Confirm `/api/health` returns 200 with status `ok`, test an account and project across a new deployment and confirm those records in Atlas. Only then retire the [disposable preview](https://devlog-workspace-sp.onrender.com/) by setting `DEVLOG_TEMPORARY=redirect` on that service and deploying the same release. This runs a small HTTP listener without MongoDB. Its Render health probe returns status `redirect`. Monitor the primary service separately. Browser requests for login and registration retain their path. Other browser links return to the primary root. Private paths, query parameters, fragments and API writes never transfer. Disposable data cannot be recovered from the preview after it shuts down.

Never redirect both hosts at once. The older `DEVLOG_LEGACY_REDIRECT=1` setting on the primary is only for a separate, independently verified preview during recovery. After cutover, restore service using the active Atlas database and a compatible build. Do not revert to an older database without reconciling new writes.

## Configuration

| Variable | Use |
| --- | --- |
| MONGO_URI | Required database-specific connection string for a replica set or sharded cluster. Use a least-privilege account with permission to create application collections and indexes when initializing. |
| MONGO_EXISTING_DB | Optional application database override on the same cluster. Requires existing users, projects and issues collections before models can initialize. Leave unset for a fresh database. |
| CLIENT_URL | Required HTTPS origin in production. The server checks browser origins and requires X-DevLog set to 1 on non-safe requests. Preserve Origin on proxy and WebSocket requests. |
| JWT_SECRET | At least 32 characters with no surrounding whitespace. Shared private signing key across web processes. Rotating it signs everyone out. |
| PORT | Integer from 1 through 65535, default 5000. |
| TRUST_PROXY_HOPS | Integer from 0 through 32, default 0. Only set when the API can be reached through exactly this many trusted reverse proxies. Block direct external access to the upstream. |
| DEVLOG_BUILD_CLIENT | Set to 1 only for a server-root web service that needs to build the client on npm install. Defaults to disabled. |
| ALLOW_LEGACY_BACKFILL | Defaults to disabled. Startup stops if older projects or issues lack version fields. Enable with 1 for an approved migration after backup and rehearsal, then remove it. |
| NODE_ENV | Use production behind TLS. Development and test modes permit HTTP on local systems. |
| WEB_REPLICAS | Set the intended replica count explicitly. Defaults to 1. Values above 1 require Redis at startup. The deployment template sets 2 even when autoscaling increases it. The app cannot detect an undeclared second process. |
| DEMO_HOST, DEMO_REDIS_URL | Disposable demo only. Override loopback binding only in an isolated network. Set CLIENT_URL to the exact origin for the demo and use an isolated Redis service if desired. |
| SECURE_COOKIES | Set true for development over TLS. Production always enforces Secure cookies. |
| REDIS_URL | Use a dedicated Redis 7 instance for this environment. Use TLS and authentication for remote Redis. Required for multiple replicas and the worker. |
| METRICS_TOKEN | Random bearer token of at least 32 characters for /metrics. The route is unavailable without this setting. Restrict it to the monitoring network. |
| OTEL_EXPORTER_OTLP_ENDPOINT | Base URL of an authorized OTLP collector. Tracing is opt-in. Use a collector with redaction and access controls. Query-bearing requests are excluded from HTTP auto-instrumentation to avoid sending search text. |
| BACKUP_MONGO_URI, BACKUP_DIR | Worker only. Database-scoped read-only backup credentials and an absolute path to encrypted persistent storage. |
| DEVLOG_BACKUP_KEY | Optional Render snapshots. Generate a separate random 32-byte key in hex. Keep it in runtime secrets and an independent private recovery vault. Losing it makes snapshots unreadable. |
| LOG_LEVEL | Pino level, default info. Request log fields include method, route pattern, status and elapsed seconds. |

## Migration and rollback

1. Stop old writers. Take a verified snapshot and restore it in an isolated environment. Review existing project owners, membership, overdue assignments, missing versions, duplicate ranks and malformed or duplicate issue IDs. Check that normalized emails are unique. Review any missing status, order or priority values before cutover. Repair any project with a missing creator or a creator outside its members before enabling the new policy.
2. Start one new API against the staging copy. Initialization builds indexes and verifies the unique issue number index. If the server reports a legacy version migration is required, rehearse on a fresh copy with `ALLOW_LEGACY_BACKFILL=1`. This sets missing project revisions and issue `__v` values to zero. Remove the flag and verify a normal restart. Repeat only with approval in a controlled maintenance window. Startup initializes the sequence from the largest DL suffix if absent. Existing issue numbers are retained. Existing equal ranks use the issue object ID as a stable tie-breaker until the lane is rewritten. Moving a card or deleting one renumbers affected lanes transactionally.
3. Existing global admin fields have no authority in this version. Owners manage only their own projects. Old session-storage tokens are ignored. Users sign in again. New passwords and successful legacy logins use Argon2id. Keep the bcrypt compatibility reader until accounts are migrated.
4. Test a creator, member and outsider on staging. Verify cross-process events, login, logout, direct links and a real restore before scheduling the production cutover. Do not run the demo or test runner against customer data.
5. Roll back to a compatible build that reads both hash formats and preserves the sequence and session policy. The old bcrypt-only release cannot read upgraded passwords. A return to the original schema requires a planned migration or snapshot restore with intervening writes reconciled. An image rollback does not revert database changes.

### Review and activity storage

This release adds `activities` and `reviews` and two optional project fields. The service creates the collections and indexes on initialization. No existing account, issue key, project link, status or embedded comment needs rewriting. `historyStartedAt` is set on the first recorded change. Read positions in `seenBy` are private. Never reconstruct completed work from an old issue's last edit time.

1. Before any future cutover, stop old writers, save a verified archive and rehearse with the new code on a disposable replica set. Run `node devlog/server/restore-snapshot.js --dry-run /private/path/backup.dlbk` with the backup key in the environment. It authenticates and decodes the input, checks collection counts and references, prints counts and writes nothing. A real isolated restore also exercises unique index creation and transactions.
2. Follow [Recover a snapshot](#recover-a-snapshot) with a new empty target. Verify all seven collection counts, including the DL counter and retry receipts. Check the unique project/revision/sequence activity index and the partial unique open issue/reviewer index. Verify the restored users can sign in, read their own history and finish a new review. Keep all outbound workers disconnected until reconciliation. This build has no outbound invitation or handoff queue.
3. The encrypted envelope remains compatible with the private daily copy job. The inner payload is version 2. Older five-collection archives restore with empty reviews and activity. Incomplete v2 archives are rejected. Preserve the matching recovery tool. An older restore command cannot load v2.
4. Watch `bytes` and `remainingBytes` on verified checkpoint records and log events. Investigate the 80% warning before 8 MiB. A size or relationship failure leaves the previous checkpoint intact. Retain the most recent successful CLI receipt with `recoveredAt` and counts in protected recovery-host logs. A capture timestamp is insufficient evidence of recovery. Use a paused-write dump rehearsal or managed point-in-time backup before increasing capacity. Bulk import is unavailable in this release.
5. For rollback, stop writers and capture a final v2 recovery point. Prefer a compatible release that understands reviews and activity. An old writer cannot maintain history or clean up these records, and its backup code would omit them. Keep the old release isolated or read-only until the data is reconciled. Never replace a live database with an older snapshot or drop the new collections to roll back a UI change.

## Web replicas and monitoring

From `devlog/` build `docker build --target web -t devlog-web:release .` and `docker build --target worker -t devlog-worker:release .`. The worker uses pinned Linux x86-64 MongoDB Database Tools. The web image omits the sample seed, demo entry point and dev dependencies. The app container has no local session state. The Redis adapter distributes invalidations and sign-out events. WebSocket-only transport avoids long-polling affinity requirements.

The Kubernetes file is a template. Substitute registry digests, provide a devlog-web Secret with the web configuration, a devlog-backup Secret with separate backup credentials and REDIS_URL, and an encrypted devlog-encrypted-backups PVC. Provide a metrics server for autoscaling and a TLS ingress routing all paths to the devlog Service, including WebSocket upgrades. Set idle timeout above the Socket.IO heartbeat window. Readiness requires a connected MongoDB client and successful command, publisher and subscriber Redis PINGs when configured. A lost connection triggers a degraded notice and recovery requests a fresh snapshot. The Redis test cuts each connection and verifies messages in both directions across servers. Cache reads fall back to MongoDB behind a circuit breaker, but shared limits and messaging still require Redis. Use an isolated Redis namespace per deployment. Redis Pub/Sub channels cross logical databases.

The example starts two web replicas and targets 70% CPU, up to eight. Set limits based on load measurements and database connection capacity. For subsequent compatible releases, use `KUBE_CONTEXT=... NAMESPACE=... bash ops/release.sh registry/image@sha256:...`. It waits for the current deployment to be healthy, records the prior revision, upgrades the image, and rolls back on failed readiness unless another deployment has superseded it. Serialize releases. It cannot detect a business logic regression that leaves readiness green.

Scrape /metrics on every web pod using the bearer token. Load `ops/prometheus.rules.yml` in Prometheus and route alerts to the on-call team. The example aggregates histogram buckets across replicas over five minutes and warns if p95 exceeds 500 ms for ten minutes. Tune this starting threshold with real usage.

## Backups and recovery

### Small Render workspace

For the single Render process, set `DEVLOG_BACKUP_KEY` in the primary service only. Generate it once with a secure random generator, for example `openssl rand -hex 32` in a private terminal. Never reuse JWT secrets. Keep an independent secure copy before changing the service. Changing the key without migrating the existing snapshots makes new attempts fail authentication.

With this key enabled, the web process reads the seven application collections in one snapshot transaction. It compresses the BSON, encrypts it using AES-256-GCM with a fresh nonce, then authenticates the stored copy by reading it back. There is no public download endpoint. The application login needs access to the active database and the corresponding database with the `_backups` suffix. Restrict Atlas network access to the service's verified outbound ranges and any separately authorized operators.

For `devlog_workspace`, check `devlog_workspace_backups.snapshots` and the Render log entry `DevLog snapshot verified`. The first successful capture each UTC day is retained for the last 14 captured days. A separate `latest` checkpoint refreshes at startup and within the next one-minute polling cycle after successful writes. A sleeping Render instance catches up when it wakes. Failures are logged and retried. Watch for `DevLog snapshot failed` and stale timestamps. A cluster outage affects both databases. Keep encrypted copies outside the cluster for disaster recovery.

The small-workspace format is capped at 8 MiB of serialized BSON to bound memory and fit one MongoDB document after encoding. Switch to managed backups or the worker below before reaching this limit. A size failure preserves the previous snapshots. These archives include accounts and credentials, membership, issues and comments, sequences, idempotency receipts, reviews and activity. They exclude service configuration and secrets.

### Daily copy to a private GitHub repository

On the primary Render service only, set `DEVLOG_GITHUB_BACKUP_TARGET` to `owner/repository:owner_numeric_id:repository_numeric_id` for a dedicated private repository. Verify the numeric IDs through the GitHub API. The backup key stays on the server. Leave the target unset to disable all export routes. Keep the backup repository private and restrict write access, including who can edit the workflow.

The private repository runs `.github/workflows/snapshot.yml` on main using a GitHub-hosted runner. Its scheduled runs wake the app at 05:13 and 17:13 UTC, with manual dispatch available for a retry. GitHub may delay a scheduled start. Both runs verify the same first snapshot for that UTC day. The second run allows recovery after an outage. Keep GitHub Actions enabled and monitor its included minutes, storage usage and run history.

The job requests a short-lived GitHub OIDC identity with audience `devlog-daily-backup`. Render verifies the signature against GitHub's published signing keys and checks the issuer, expiry, age, private visibility, owner and repository IDs, name, branch, workflow path, runner and event. Only that workflow can read the retained date list and encrypted daily files from `/api/backup/daily`. There is no capture, overwrite, restore or mutable checkpoint operation in this interface. OAuth grants, deploy keys, Atlas credentials and decryption keys are unnecessary on the runner.

The job creates missing `snapshots/DevLog-YYYY-MM-DD.dlbk` files and compares the bytes read back from GitHub to the authenticated source. It must fail on a mismatch. Never make the repository public, even temporarily. Reverting visibility cannot retract files already downloaded. To recover, use the raw file from the intended private commit as input to the isolated restore procedure below. A complete day with no successful capture cannot be reconstructed later.

### Recover a snapshot

1. From a verified backup document, save the exact base64 text of its `archive` field in a private `.dlbk` file. Do not decode it, commit it, or put the recovery key alongside it.
2. Use an isolated replica set. Set `RESTORE_URI` to a new, empty database named `devlog_restore_<suffix>`, and load the original `DEVLOG_BACKUP_KEY` from the recovery vault. Run `node devlog/server/restore-snapshot.js /private/path/backup.dlbk` with dependencies installed. The restore authenticates the archive and refuses an existing destination. Choose a fresh name if a previous restore was interrupted.
3. Compare collection counts with the selected snapshot. Start an isolated copy of the matching application release against the restored database with a separate signing key. The restore creates indexes and startup initializes application models. Check IDs, sign-in, permissions and issue history before a controlled recovery. Reconcile later writes before any cutover. The restore tool never switches production.

### Worker for a dedicated backup host

Run `npm --prefix server run worker` with MongoDB Database Tools installed, or use the worker image. The BullMQ scheduler queues a database-scoped gzip archive daily at 02:00 UTC and retries failed jobs. It writes a private temporary config and renames the completed archive atomically. Jobs contain no database credentials. Use encrypted, off-host storage and configure retention, off-site replication, backup age alerts and access audits. The worker does not delete old archives. A logical dump under concurrent writes does not guarantee a point-in-time snapshot. Use managed point-in-time recovery for production consistency requirements.

Regularly restore an archive with mongorestore into an empty isolated instance. For example, use `mongorestore --gzip --archive=FILE --nsFrom='devlog.*' --nsTo='restore_check.*'` against a dedicated local recovery server. Check collection counts, memberships, sequence and issue ordering. Verify sign-in and a complete board flow before accepting the recovery. Keep recovery output and archives outside the repository.

### Persistent storage on the public Render service

The existing Render service runs from `devlog` with Node 24, one proxy hop, build command `bash ops/build-preview.sh`, start command `cd server && MONGOMS_SYSTEM_BINARY="$PWD/bin/mongod" node preview.js` and health path `/api/health`. These commands support both storage modes. The persistent path skips the local MongoDB download. The unused binary setting can be left in the start command.

1. Provision an independent MongoDB replica set, allow the Render service’s outbound addresses and create a user with read/write access scoped to the application database. For an existing data set, follow the backup and migration checks above.
2. Set `DEVLOG_TEMPORARY=0`, `MONGO_URI` with the target database in the path and a stable, randomly generated `JWT_SECRET` in the service’s environment. Save these together. Keep the signing key unchanged across deployments. Never put these values in the browser, logs or repository.
3. Build and deploy the tested release. This starts the production server using the Render HTTPS origin. If the database is unreachable, startup fails. There is no automatic fallback to a different database.
4. Confirm that health returns 200 and the login page has no temporary warning. Create a test account, project and issue. Restart only the Render web service and check the existing session, a fresh login, project membership and the saved issue. Use a new browser session for the second login.

Switching databases does not import data. A running disposable instance loses its data at shutdown, including during the first switch. A managed database needs its own backup plan.

### Disposable previews

Use `DEVLOG_TEMPORARY=1` only in a separate service without database or signing secrets. This mode starts a loopback-only MongoDB replica set and generates a new signing key at startup. Login and registration warn that the data is temporary. Use fictional details only. The records disappear on sleep, restart or redeploy.

### Review content versions and paging

Release the API and UI together. Existing issue links and acknowledgement positions still work. No offline migration is needed. Before the first write, an issue without a content counter uses its existing write token as the baseline. Clients must continue sending the current write token for every conditional save or review. The separate counter controls only what a review applies to. A 409 on a continuation requires a fresh first page. Replaying the last page from a different snapshot can skip or repeat work.

Capture and verify a pre-upgrade checkpoint. Preserve all writes and freeze changes before a rollback. Older servers do not maintain content counters and can leave them stale. After accepting new work, use a forward fix or a version-aware restore into a new database with reconciliation before switching traffic.
