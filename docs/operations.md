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
| DEVLOG_IMPORT_CAPACITY_BYTES | Optional verified recovery budget in uncompressed bytes for the entire database. Set only after a restore rehearsal, with DEVLOG_IMPORT_VERIFIED_AT. |
| DEVLOG_IMPORT_VERIFIED_AT | UTC ISO timestamp of that successful rehearsal. Reverify after 30 days. |
| LOG_LEVEL | Pino level, default info. Request log fields include method, route pattern, status and elapsed seconds. |

## Migration and rollback

1. Stop old writers. Take a verified snapshot and restore it in an isolated environment. Review existing project owners, membership, overdue assignments, missing versions, duplicate ranks and malformed or duplicate issue IDs. Check that normalized emails are unique. Review any missing status, order or priority values before cutover. Repair any project with a missing creator or a creator outside its members before enabling the new policy.
2. Start one new API against the staging copy. Initialization builds indexes and verifies the unique issue number index. If the server reports a legacy version migration is required, rehearse on a fresh copy with `ALLOW_LEGACY_BACKFILL=1`. This sets missing project revisions and issue `__v` values to zero. Remove the flag and verify a normal restart. Repeat only with approval in a controlled maintenance window. Startup initializes the sequence from the largest DL suffix if absent. Existing issue numbers are retained. Equal ranks sort by issue object ID. The current board uses a rank between verified neighbors. Deleting a card leaves the other ranks alone.
3. Existing global admin fields have no authority in this version. Owners manage only their own projects. Old session-storage tokens are ignored. Users sign in again. New passwords and successful legacy logins use Argon2id. Keep the bcrypt compatibility reader until accounts are migrated.
4. Test a creator, member and outsider on staging. Verify cross-process events, login, logout, direct links and a real restore before scheduling the production cutover. Do not run the demo or test runner against customer data.
5. Roll back to a compatible build that reads both hash formats and preserves the sequence and session policy. The old bcrypt-only release cannot read upgraded passwords. A return to the original schema requires a planned migration or snapshot restore with intervening writes reconciled. An image rollback does not revert database changes.

### Review and activity storage

The handoff milestone added `activities` and `reviews` and two optional project fields. The service creates the collections and indexes on initialization. No existing account, issue key, project link, status or embedded comment needs rewriting. `historyStartedAt` is set on the first recorded change. Read positions in `seenBy` are private. Never reconstruct completed work from an old issue's last edit time.

1. Before any future cutover, stop old writers, save a verified archive and rehearse with the new code on a disposable replica set. Run `node devlog/server/restore-snapshot.js --dry-run /private/path/backup.dlbk` with the backup key in the environment. It authenticates and decodes the input, checks collection counts and references, prints counts and writes nothing. A real isolated restore also exercises unique index creation and transactions.
2. Follow [Recover a snapshot](#recover-a-snapshot) with a new empty target. Verify all seventeen collection counts, including the DL counter and retry receipts. Check the unique project/revision/sequence activity index and the partial unique open issue/reviewer index. Verify the restored users can sign in, read their own history and finish a new review. Keep all outbound workers disconnected until reconciliation. This build has no outbound invitation or handoff queue.
3. The encrypted envelope remains compatible with the private daily copy job. The inner payload is now version 4. Use this branch’s restore tool for all four generations. See [teamwork recovery](#teamwork-storage-and-recovery).
4. Watch `bytes` and `remainingBytes` on verified checkpoint records and log events. Investigate the 80% warning before 8 MiB. A size or relationship failure leaves the previous checkpoint intact. Retain the most recent successful CLI receipt with `recoveredAt` and counts in protected recovery-host logs. A capture timestamp is insufficient evidence of recovery. Use a paused-write dump rehearsal or managed point-in-time backup before increasing capacity. See the [import capacity check](#jira-transfer-storage-and-recovery) before importing.
5. For rollback, stop writers and capture a final v6 recovery point. Prefer a compatible release that understands reviews and activity. An old writer cannot maintain history or clean up these records, and its backup code would omit them. Keep the old release isolated or read-only until the data is reconciled. Never replace a live database with an older snapshot or drop the new collections to roll back a UI change.

## Web replicas and monitoring

From `devlog/` build `docker build --target web -t devlog-web:release .` and `docker build --target worker -t devlog-worker:release .`. The worker uses pinned Linux x86-64 MongoDB Database Tools. The web image omits the sample seed, demo entry point and dev dependencies. The app container has no local session state. The Redis adapter distributes invalidations and sign-out events. WebSocket-only transport avoids long-polling affinity requirements.

The Kubernetes file is a template. Substitute registry digests, provide a devlog-web Secret with the web configuration, a devlog-backup Secret with separate backup credentials and REDIS_URL, and an encrypted devlog-encrypted-backups PVC. Provide a metrics server for autoscaling and a TLS ingress routing all paths to the devlog Service, including WebSocket upgrades. Set idle timeout above the Socket.IO heartbeat window. Readiness requires a connected MongoDB client and successful command, publisher and subscriber Redis PINGs when configured. A lost connection triggers a degraded notice and recovery requests a fresh snapshot. The Redis test cuts each connection and verifies messages in both directions across servers. Cache reads fall back to MongoDB behind a circuit breaker, but shared limits and messaging still require Redis. Use an isolated Redis namespace per deployment. Redis Pub/Sub channels cross logical databases.

The example starts two web replicas and targets 70% CPU, up to eight. Set limits based on load measurements and database connection capacity. For subsequent compatible releases, use `KUBE_CONTEXT=... NAMESPACE=... bash ops/release.sh registry/image@sha256:...`. It waits for the current deployment to be healthy, records the prior revision, upgrades the image, and rolls back on failed readiness unless another deployment has superseded it. Serialize releases. It cannot detect a business logic regression that leaves readiness green.

Scrape /metrics on every web pod using the bearer token. Load `ops/prometheus.rules.yml` in Prometheus and route alerts to the on-call team. The example aggregates histogram buckets across replicas over five minutes and warns if p95 exceeds 500 ms for ten minutes. Tune this starting threshold with real usage.

## Backups and recovery

### Small Render workspace

For the single Render process, set `DEVLOG_BACKUP_KEY` in the primary service only. Generate it once with a secure random generator, for example `openssl rand -hex 32` in a private terminal. Never reuse JWT secrets. Keep an independent secure copy before changing the service. Changing the key without migrating the existing snapshots makes new attempts fail authentication.

With this key enabled, the web process reads the seventeen application collections in one snapshot transaction. It compresses the BSON, encrypts it using AES-256-GCM with a fresh nonce, then authenticates the stored copy by reading it back. There is no public download endpoint. The application login needs access to the active database and the corresponding database with the `_backups` suffix. Restrict Atlas network access to the service's verified outbound ranges and any separately authorized operators.

For `devlog_workspace`, check `devlog_workspace_backups.snapshots` and the Render log entry `DevLog snapshot verified`. The first successful capture each UTC day is retained for the last 14 captured days. A separate `latest` checkpoint refreshes at startup and within the next one-minute polling cycle after successful writes. A sleeping Render instance catches up when it wakes. Failures are logged and retried. Watch for `DevLog snapshot failed` and stale timestamps. A cluster outage affects both databases. Keep encrypted copies outside the cluster for disaster recovery.

The small-workspace format is capped at 8 MiB of serialized BSON to bound memory and fit one MongoDB document after encoding. Switch to managed backups or the worker below before reaching this limit. A size failure preserves the previous snapshots. These archives include accounts and credentials, membership, issues and comments, sequences, idempotency receipts, reviews, activity, external discussions, saved views, import jobs, source mappings, sprints, sprint facts and releases. They exclude service configuration and secrets.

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

Regularly restore an archive with mongorestore into an empty isolated instance. For example, use `mongorestore --gzip --archive=FILE --nsFrom='devlog.*' --nsTo='devlog_restore_check.*'` against a dedicated local recovery server. Run the [engineering isolation steps](#github-integration-and-recovery) before any writer starts. Check collection counts, memberships, sequence and issue ordering. Verify sign-in and a complete board flow before accepting the recovery. Keep recovery output and archives outside the repository.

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

### Teamwork storage and recovery

Rehearse these steps only against an isolated copy with a named database. Keep production release, real imports and external notifications separate from this rehearsal. The new in-app invitation flow has no outbound email worker.

1. Pause writers before a migration. Verify a recovery point and its age using the procedure above. For large data use the paused-write archive worker or an approved consistent backup. The small archive still warns at 80% and stops at 8 MiB. Never try an import with unknown recovery headroom.
2. Restore into a new isolated target. The current reader accepts the original five collections and version 2 with activities and reviews. Absent new collections start empty. Version 3 requires all nine collections, including `comments` and `savedviews`. Version 4 requires all eleven with `importjobs` and `importrows`. Version 5 adds `sprints`, `sprintfacts` and `releases` for fourteen in total. Version 6 adds the three engineering collections for seventeen in total. The restore checks counts, memberships, graph edges, workflow categories, history references and thread positions before copying. A restored invitation expires no later than restore time to prevent an older checkpoint reviving revoked access. Owners must reconcile membership before issuing fresh invitations.
3. A raw `mongorestore` bypasses the small archive reader. Keep the recovered instance offline. Review the membership and Viewer lists against an authorized access record. On the **isolated restore target only**, expire all pending invitations and pause all queued or processing imports before starting a single web process. After verifying the database name, run the following in mongosh on the isolated copy. Keep the source archive immutable. Confirm both final counts are zero and an outstanding invitation cannot be accepted.

   ```js
   const restoredAt = new Date()
   db.projects.updateMany(
     { "invitations.expiresAt": { $gt: restoredAt } },
     { $set: { "invitations.$[pending].expiresAt": restoredAt } },
     { arrayFilters: [{ "pending.expiresAt": { $gt: restoredAt } }] }
   )
   db.importjobs.updateMany(
     { state: { $in: ["queued", "processing"] } },
     { $set: { state: "paused" } }
   )
   db.importjobs.countDocuments({ state: { $in: ["queued", "processing"] } })
   db.projects.countDocuments({ "invitations.expiresAt": { $gt: restoredAt } })
   ```

4. Initialize the new server against the copy so Mongoose creates the additive indexes. Keep the existing unique DL index, IDs, sequence and revision counters. Check the new issue index on project, status, order and ID, the unique comment position per issue and the saved-view owner/name index. Existing members keep their access, old boards keep the four original statuses, a single label remains readable, and old issues display as Task. No mandatory user, project or issue rewrite.
5. For legacy threads above 20 comments, set `DISCUSSION_MIGRATION_URI` explicitly to that isolated database. From the repository root, run the following with writers paused.

```sh
npm --prefix devlog/server run migrate:discussions -- --dry-run
npm --prefix devlog/server run migrate:discussions -- --apply
npm --prefix devlog/server run migrate:discussions -- --dry-run
```

Each thread moves in a transaction. The migration compares IDs, positions, authors, exact text and dates before committing. Check that the final plan is zero and reconcile thread and comment counts. Repeating the apply step skips migrated threads. Small discussions stay inline until they cross the threshold or contain an explicit mention. Verify login, role changes, old issue links, paging, mentions, the review round trip, blockers and the next DL number after a restart.

Release the UI and API together. An earlier client can still use the numeric move endpoint with a current revision. Refresh older clients before enabling custom columns. The old immediate-add endpoint rejects writes. Existing project and issue addresses remain valid. A private view URL has no meaning to a different account.

**Rollback.** Stop writers, preserve a fresh verified checkpoint, retain the current reader and reconcile all intervening writes. Prefer a forward fix. An older build cannot safely enforce Viewer access, reconstruct external discussion threads, interpret new statuses or include all seventeen collections in backups. Keep it isolated and read-only until an approved reverse migration or clean restore passes the same checks. Never discard new collections or overwrite the running database to revert a build.

### Jira transfer storage and recovery

1. Rehearse on an isolated replica set with a verified pre-change archive and writers paused. Start this branch against the copy. Model initialization creates the two new collections, the activity lookup index and import indexes. Inspect `db.importjobs.getIndexes()` and `db.importrows.getIndexes()`. Expect a unique reserved destination, one active reservation per owner/site/project key, unique row numbers per job, unique accepted keys per job, a unique destination/site/project-key/source-ID index and unique assigned issue IDs. No existing account, DL number, URL or workflow needs rewriting. Existing board links keep their project-specific statuses. Replace old unqualified My issues custom-status filters with reporting categories.
2. The small snapshot limit stays at 8 MiB. A configured snapshot key enables that budget. For larger databases, verify a consistent recovery using the archive worker or an approved backup first. Set both budget variables in the table above to the verified total size and restore time. The importer estimates the existing database size plus twice the normalized preview size and 1,600 bytes per row. It refuses confirmation above 80% of the budget, with missing database size or when pending reservations exhaust the budget. An atomic admission check serializes reservations across API replicas. Pending jobs retain their estimates until cancelled or published. Resume and final publication repeat the check. This does not allocate physical storage. Monitor growth and serialize large rehearsals. A larger verified budget does not enlarge the small archive. Maintain the independent recovery path.
3. When capacity is unknown, hosted previews still work. Test environments use disposable data. A non-production HTTP loopback client with a local database can rehearse at most 100 rows and 1 MiB of estimated growth without budget configuration. Never use test mode on a shared or production database.
4. Before recovery, stop all API replicas. Each can process jobs. Keep encrypted archives and mappings under the same access controls as issues. Use the version 5 restore tool for small snapshots. It validates job reservations, staged references, published or deleted mappings and workflow categories. Queued and processing jobs restore paused. For a raw dump apply the [isolation steps above](#teamwork-storage-and-recovery) first. Compare every collection, restored sequence, receipt totals, author mappings and dependency links. Verify a cancelled job has no staging, an unfinished job has no project, and published work opens through its receipt. Reconcile session and membership changes and the original 24-hour expiry before an authorized owner resumes anything.
5. Preserve a new verified checkpoint before reversing a release. An earlier writer cannot maintain the import ledger or clean it on deletion. Keep that build read-only. To undo one migration, use the receipt's scoped rollback and inspect preserved issues. Never restore an older database over newer team changes. The [walkthrough](transfer.md) describes project deletion, repeat imports and export limits.

### Sprint and release storage

1. Use a disposable replica set and the same Node 24 build for the application and restore CLI. Pause writers and import processors. Keep the pre-change archive and key separate. [Dry-run recovery](#recover-a-snapshot) on the protected host, then restore to a new empty database whose name starts with `devlog_restore_`. Use the dedicated worker for archives above the 8 MiB small-snapshot ceiling. A logical dump requires paused writers. Follow the earlier isolation procedure for a raw dump before reconnecting anything.
2. Run the normal server initialization against the isolated database. MongoDB adds three collections and their indexes. Check `db.sprints.getIndexes()` for a unique project index restricted to active sprints. Check `db.sprintfacts.getIndexes()` for the unique project, sprint, revision and issue index. Check `db.releases.getIndexes()` for the project and target date index. Verify the issue indexes beginning with project and sprint or release. Preserve the DL sequence and the existing activity, review, import and receipt indexes. The sequence also serializes import admission through an additive `importRevision` counter. Keep the 24-hour receipt TTL so invalidated confirmation hashes expire.
3. No mandatory application data rewrite is needed. Existing projects without `planning` remain Kanban. Missing sprint, estimate and release fields mean unscheduled, unestimated and unassigned to a release. Enabling sprints initializes missing priorities in one project transaction. It leaves Kanban ranks and review versions unchanged. Measure this on a copy before enabling large projects. Ranks are preserved while the feature is off. Never infer prior sprint history from existing issue dates.
4. Confirm all seventeen counts after restoring a current snapshot. Older formats create missing collections empty. The reader checks project ownership, sprint states, release membership, dates, estimates, scope transitions and the active assignments against recorded facts. Check an open sprint and one closed report through a fresh login. Compare commitment, additions, removals, delivery, carryover, chart samples and velocity with the source. Check a release, its blockers, notes and a disabled project. Rehearse a second close with the same destination, a restricted member and a representative import replay on the **isolated copy**. CSV and JSON issue exports are not complete application backups.
5. For a feature rollback, finish an active sprint with an explicit destination before turning off planning. Turning it off retains plans and history. For an application rollback, freeze writes, preserve a verified v6 recovery point and reconcile new edits, scope events, release links and import reservations. Keep previous binaries offline or read-only. Older writers cannot maintain this history or invalidate deleted import confirmations. Prefer a compatible forward fix. Restore only into a fresh isolated target, rehearse the checks above and obtain approval before any traffic switch. Never drop the new collections or overwrite later work with an older snapshot.

### Applying the planning corrections

Initialization adds a sprint fact index on project, sprint, issue and revision to support paging. Check it on an isolated copy alongside the existing unique revision index before serving reports. Allow space for the new index. No estimate rewrite is needed. Dry-run recovery before switching versions and investigate any out-of-range or over-precision estimates at the source. An owner must add an open column in Workflow for a legacy board with only completed columns. Existing completions are unchanged.

Keep a verified archive before cancelling plans. Cancellation returns work to the backlog and removes the unused plan. To reverse it, create a new plan and select the issues again. Closed history stays intact. Keep the newer reader for CSV marker 2, since older readers can infer the wrong category. JSON and CSV both omit recovery data. See [transfer limits](transfer.md).

### GitHub integration and recovery

The [GitHub App guide](github-app.md) covers permissions, events and configuration. No real App or new service is needed for this build or its tests. Leave all four integration settings unset for a disconnected rehearsal. The optional private backup workflow uses separate configuration.

1. Pause writers. Keep a verified archive, the prior application build and the original backup key available. Rehearse in a new isolated database with a new signing secret, no outgoing GitHub access and a separate disposable Redis namespace or server. Never reuse a live OAuth grant store during restore.
2. Snapshot payload format 6 adds **engineeringconnections**, **pulllinks** and **engineeringdeliveries**. The old formats remain readable. There is no data backfill. Run startup initialization, compare all 17 counts and inspect the database indexes. Expect unique active project and repository indexes, project/repository/issue/PR link uniqueness, delivery-ID and body-digest uniqueness, a due-time queue index and issue history index. The import row lookup by project and key is also indexed. Wait for initialization to finish.
3. The encrypted restore CLI disables connections and rules, marks uncommitted deliveries ignored, and preserves historical receipts, links and committed work. The archive does not contain OAuth credentials. Validate with a new login. Confirm the board and preserved issue changes remain available while the development section is disconnected. Run a fresh backup and dry-run verification before considering a switch.
4. **Raw MongoDB dumps require separate isolation.** Restore to a new empty database whose name starts with `devlog_restore_`. Compare counts and indexes with the source while isolated. Still offline, set `RESTORE_URI` to that new target and run `node devlog/server/services/recoverEngineering.js`. Also pause in-progress imports, expire pending invitations and reconcile project memberships as described above. Confirm zero active engineering connections, enabled rules or pending/processing deliveries before starting DevLog. Do not restore Redis credentials. Never run the isolation command against a serving database.
5. To resume after an approved recovery, the owner must authorize the account, select the intended repository again and preview each rule. Check missed transitions manually. A GitHub event already in history cannot be replayed to duplicate a change. Disconnection retains prior work but makes private details inaccessible. Project deletion removes the connection records, links and executions. Issue deletion removes links and retains historical execution keys. Rollback of an import preserves issues with engineering activity.
6. **Rollback** by disabling rules and disconnecting the repository. This also works during a provider outage. Preserve an up-to-date v6 archive before changing binaries. If reverting code, stop writers and consumers first. Older writers cannot maintain the ledger, delete private records safely or produce complete backups. Keep those builds isolated and read-only and reconcile any later edits before switching. Never replace current work with an old checkpoint.

Monitor queue age and failures, OAuth expiration, rate limits and database growth. Access checks use the authorizing person's current installation access. The consumer needs the owner's current grant. For an expired or denied grant, request reauthorization and check repository access before reviewing missed activity. A consumer interrupted during processing leaves a 60-second lease. Wait for a healthy worker to reclaim it, then verify the terminal result in **Execution history**. Do not delete job records or force a lease while workers are live. The ledger grows with activity. Use the dedicated encrypted-volume archive worker before approaching the small snapshot limit of 8 MiB. The integration itself does not provision any infrastructure.
