# DevLog implementation progress

## Starting point

Inspected [master at 7afdaf2](https://github.com/Shubham-Padkonde/Devlog/tree/7afdaf2d8ad43b7716e371c3080bc717a10762b0) on 27 December 2026. All development and verification must use isolated fixtures. No production release or production data changes are authorized.

| Layer | Existing behavior to preserve | Source |
| --- | --- | --- |
| Client | React, React Router, TanStack Query, board and list, project creation, My issues, live collaboration and direct links | [Application](../devlog/client/src/App.jsx), [board](../devlog/client/src/pages/Board.jsx), [shell](../devlog/client/src/components/Shell.jsx) |
| Identity | Argon2id, legacy hash upgrade, session invalidation, HTTP-only cookies, owner and membership checks | [Users](../devlog/server/models/User.js), [access policy](../devlog/server/services/access.js) |
| Persistence | MongoDB replica set, project revisions, issue versions, embedded comments, global issue number sequence and idempotency receipts | [Initialization](../devlog/server/services/db.js), [writes](../devlog/server/services/write.js) |
| Reads | Membership-scoped queries, keyset pagination tied to revisions and filters, summary cache, four ordered statuses | [Issue list](../devlog/server/services/issueList.js), [dashboard](../devlog/server/routes/dashboard.js) |
| Operations | Node 24, Render single-origin build, Redis support for multiple replicas, isolated restore and encrypted backup workflow | [Operations](operations.md), [CI](../.github/workflows/ci.yml) |

Before adding a collection, account for it in capture, isolated restore, migrations and the rollback procedure. Project deletion currently cascades to issues. Review the transaction for new dependent data. Preserve the creator-only delete check, member revocation and revision checks.

## Baseline evidence

[Master check job](https://github.com/Shubham-Padkonde/Devlog/actions/runs/51980243436/job/160714796974) passed 27 server tests, 12 Playwright tests, lint, build, client asset checks and a mocked rollback rehearsal. The skipped queued backup test [passed separately](https://github.com/Shubham-Padkonde/Devlog/actions/runs/51980243436/job/160714797415). The dashboard p95 was 19.1 ms in the isolated single-project runtime test over 30 serial requests. This measures CI performance only.

## First development checkpoint

Added an HTTP regression test using 1,024 fictional issues in the suite's disposable replica set. It checks ordering across a page boundary, outsider access, stale filter cursors, counts, assignees and omission of private fields. The test reports nearest-rank p50 and p95 for the first 60 rows of a manual list and a filtered newest-first list. Each series has one warm-up read and 30 measured requests. Timing varies by runner and does not gate correctness.

Run with Node 24 and server dependencies installed using `npm --prefix devlog/server test`. Supply only a fresh isolated Redis database through `TEST_REDIS_URL` for the shared-limit and socket cases. The complete CI workflow also builds the client and runs browser tests. No database migration or UI change is required for this checkpoint.

### Verification on f6ed934

[CI run 52067351779](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52067351779) passed. The main server suite passed 28 tests with one queued restore test skipped in that job and passed in the separate restore job. All 12 browser scenarios passed. Lint, build, client asset checks and the mocked rollout and rollback rehearsal passed. No production database or live browser session was used.

| Isolated measurement | p50 | p95 |
| --- | ---: | ---: |
| Manual first page, 60 of 1,024 issues | 14.9 ms | 35.4 ms |
| Filtered newest first, 60 of 128 matches | 9.8 ms | 17.9 ms |
| Dashboard runtime fixture, 30 requests | Not recorded | 11.1 ms |

[Server and Playwright logs](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52067351779/job/160993952316) and [restore log](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52067351779/job/160993952144) are the source. These are serial loopback timings under CI load. They do not estimate production throughput, network time or performance under concurrent traffic. Variation in dashboard timings between runs does not demonstrate an improvement.

The primary Render service follows `master` automatically with `devlog/server` as root, `npm install` as build and `npm start` as start command. PR previews are disabled. Keep changes on the development branch until release authorization. The test and documentation change can be reverted without touching the database.

## Milestone 1 · Trustworthy handoff · 27 December 2026

Branch `development/trustworthy-handoff` starts at draft [PR #11](https://github.com/Shubham-Padkonde/Devlog/pull/11) head `d78446b`. At inspection, master was still `7afdaf2` and #11 was the only open PR. It supplied the baseline test and this log. The first milestone is implemented and verified locally on the development branch. No production migration, deployment, merge or pilot has taken place.

| Increment | Implementation and evidence |
| --- | --- |
| [Draft protection](https://github.com/Shubham-Padkonde/Devlog/commit/a3ebf053f292f2a4c5db3d35e50a36d58af4a003) | Reproduced late typing, navigation and stale callbacks. Synchronous locks plus retry receipts protect project create/edit, issue create and comments. [Seven browser regressions](../devlog/server/e2e/drafts.spec.js) |
| [Recovery](https://github.com/Shubham-Padkonde/Devlog/commit/ae317d1821adc35216a66cd1647513236e00ce1a) | Two new collections, legacy reads, relationship and index checks, size warning and dry run. Follow-up checks protect the last good checkpoint against inconsistent source data. [Migration and rollback](operations.md#review-and-activity-storage) |
| [History and review API](https://github.com/Shubham-Padkonde/Devlog/commit/d50b6efbce7192c9a2f3c0402d1b433cf8ff52d0) | Atomic events, review rounds, oldest unread page, independent read positions and project handoffs. Later hardening rejects acknowledgements beyond a displayed page. [HTTP tests including restore](../devlog/server/test/handoff.test.js) |
| [Tested application](https://github.com/Shubham-Padkonde/Devlog/commit/7d680a6d64a55b3af86bd269b65fc8712a7688a0) | Today is optional. Review rounds live in the issue drawer. The handoff editor checks the source before copying. [Walkthrough, four screenshots and pilot script](handoff.md) |

### Local verification

Ran the original branch baseline first. The 28 default server cases, one separate worker case and 12 Playwright cases passed. After the changes the following checks passed with fictional data. Use Node 24 and start at `devlog/` after `npm run install:all`. Supply a disposable Redis instance to the server suite and a fresh database for the worker.

| Check | Result |
| --- | --- |
| `npm --prefix client run lint`, `npm run build`, CI demo string scan, `bash ops/test-release.sh` | Passed, including mocked rollout and rollback |
| `npm test` with TEST_REDIS_URL | 40 passed, one queued restore deferred to the separate run. Covers multi-server Redis, disconnection, persistence, ticket privacy, review races, stale writes, idempotency and clean database recovery. |
| `TEST_BACKUP=1 node --test test/backup.test.js` from server with separate TEST_REDIS_URL and MongoDB Database Tools | 1 passed. A 9,305,641-byte compressed archive restored 2,048 issues, indexes and review data. Authenticated reads, paging and the next issue number worked. Writes were paused. |
| `npm --prefix server run e2e` | 23 passed. The same approval reached Priya once without reloading. A concurrent comment stayed unread, two Alex tabs converged, outsiders saw no counts, and removal cleared Today, including after reconnect. |
| Browser inspection | 360, 768 and 1440 CSS px, keyboard return, reduced motion, light and dark, clipboard and Kolkata/California daylight-saving fixtures. Local axe-core 4.14.1 found no violations on four settled views. The handoff dialog fit at 200% CSS zoom in a 720 px RTL smoke check. Full accessibility and localization testing remain open. |

Local Debian 13 x86-64 sandbox, AMD EPYC 9V74, nine visible CPUs, Node 24.24.0, MongoDB 8.0.12 single-node replica sets, Redis 7.4.12, Database Tools 100.12.2, headless Chromium 158. The sandbox lacked CPU topology and Unix socket support, so a local MongoDB launcher supplied the CPU count and used loopback TCP. Chromium was supplied through CHROMIUM_PATH. No launcher or dependency changes are required in the application.

| Endpoint and data | p50 | p95 |
| --- | ---: | ---: |
| Today, six issues, seven unread events, one review | 19.8 ms | 35.3 ms |
| Handoff, same project, three completions | 18.1 ms | 118.0 ms |
| Manual first page of 1,024 issues | 33.1 ms | 59.3 ms |
| Newest first, 128 matches among 1,024 issues | 37.0 ms | 230.1 ms |

Each row uses 30 serial authenticated loopback HTTP reads after a warm-up, nearest-rank percentiles, concurrent test files and no external network. First Today and handoff reads took 31.9 and 20.8 ms on an already running service. Production cold starts, hosted infrastructure, live backup destinations and the ten-user 10,000-issue milestone remain unverified. At this initial checkpoint both queues were unpaged. See the follow-up below. Recovery receipts require retention by the recovery operator.

### Product validation, scheduled separately

Use the [five-team script](handoff.md#five-team-pilot-script) with the owner's consenting pilot teams. Check whether a returning developer identifies the correct unresolved request within one minute and can prepare a verified handoff within 90 seconds. Record help and errors when teams are available. No one was invited. Dependency claims, Viewer permissions, pending invitations, CSV migration, sprint reporting and GitHub integration remain future work. The first implementation check for milestone 2 is a new user creating a title-only issue in an empty project and removing an isolated sample project without affecting it.

### Milestone 1 acceptance recheck on 27 December 2026

Started from `206f7b2`. The owner independently verified that checkpoint in CI. The following results are from a fresh local rehearsal.

| Acceptance condition | Result and reproducible evidence |
| --- | --- |
| Protect unsaved work, retries, navigation and revocation | [Draft tests](../devlog/server/e2e/drafts.spec.js) and [collaboration tests](../devlog/server/e2e/collaboration.spec.js) exercise delayed replies, independent field conflicts, reconnect, access removal and session expiry. |
| Accurate review version | Reproduced the false warning before the fix. [Review tests](../devlog/server/test/handoff.test.js) and [browser regression](../devlog/server/e2e/review-version.spec.js) cover an unrelated card moving ahead, direct reorder, a stale approval, no-op save and actual content changes. The write version guards concurrency. A second counter advances only on meaningful changes. Existing rows fall back to their current write version. Historical order-only increments cannot be reconstructed reliably. No backfill or rewriting old approvals. |
| Bounded pending work and history | [API test](../devlog/server/test/continuation.test.js) pages 45 grouped results as 20, 20 and 5, and 44 review rounds as 20, 20 and 4. [Browser test](../devlog/server/e2e/paging.spec.js) exercises loading and live reset. Pending reviews precede other assignments, then newest activity and DL key. The drawer puts the user's pending actions first. Only open reviewer IDs are returned for eligibility across pages. Signed continuations expire on membership, viewer or revision changes. Exact totals still require database work across matching rows. |
| Review, catch-up and handoff | The two-user exit test covers one reply reaching the requester live, concurrent unread changes, a second tab, revoked access and private counts. Handoff assertions resolve to source issues. The pilot remains a future product decision. |
| Recovery and continuity | Local clean restore followed by another review round, legacy archive checks, invalid relationships, 80% headroom warning and the unchanged 8 MiB cap. The separate queued worker restored 2,048 issues from 9,305,601 compressed bytes. The first worker attempt encountered an isolated Redis restart race. A fresh instance passed. |

Local checks passed using the commands above. The main run passed 43 server cases, followed by two additional focused regressions. The dedicated worker passed separately. All 25 browser cases passed along with lint, build, demo isolation and the mocked rollout and rollback. Today on the six-issue fixture recorded 19.7 ms p50 and 44.5 ms p95 over 30 serial requests.
