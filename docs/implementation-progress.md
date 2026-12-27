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

## Next checkpoint

Product milestone acceptance criteria have not been transcribed yet. No product milestone is marked complete. Continue here with each milestone's commit, scope, tests, screenshots where applicable, migration and rollback steps, measurements and limitations.
