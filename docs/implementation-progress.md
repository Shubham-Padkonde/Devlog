# DevLog implementation progress

## Final stabilization · 28 December 2026

**Development frozen after Milestone 6.** [Release readiness](release-readiness.md) · [Interview walkthrough](interview-walkthrough.md) · [Proposed PR](final-pull-request.md). The entries below this section describe their original checkpoints. Older counts, plans and backup versions are historical.

The [reviewed checkpoint](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52154689313) passed 280 checks. Two regressions were reproduced there with disposable data.

| Correction | Before | Verification |
| --- | --- | --- |
| [Issue creation](https://github.com/Shubham-Padkonde/Devlog/commit/3b008ddbd6cadd67b6f2fbbb8cf273eb2d117d35) | Delaying the successful response across Back and reopen produced two keys, two issues, two creation events and two assignment notices. | Three [Chromium cases](../devlog/server/e2e/drafts.spec.js) cover a single intended creation, a distinct same-title creation, changed and reverted edits, and an unchanged retry after a lost response. Account and project scope remain in the authenticated tab. |
| [Background checkpoints](https://github.com/Shubham-Padkonde/Devlog/commit/e3c0b1aada6a6832886918d53aab241d31a50cfc) | MongoDB could show a completed delivery while the newest scheduled checkpoint still contained a pending job. Five [regressions](../devlog/server/test/worker-snapshots.test.js) failed on the reviewed version. | All five and an idle control passed. The restored data contains the issue transition, two history rows, a dependency notification and the final result. A later head confirmation and committed failure records request checkpoints. Rollbacks leave no partial work. |

[Application CI](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52237909779) passed 203 server cases, 85 browser cases and the separate archive restore, 289 in total. The production build, lint, asset isolation and mock rollout and rollback passed. Local checks also included the opt-in axe and reflow case, the two-profile demo, and clean SIGTERM and SIGINT stops followed by encrypted restores. No new migration from `62a1908` is required. The current encrypted payload remains format 7 with 18 collections.

Master was `7afdaf2` at review. PR #11 remained a draft from the older branch at `d78446b`. No PR was opened, modified or merged. No production, external participants or live GitHub App were involved. Check the host’s master deployment trigger before approving a merge.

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

At the baseline inspection the primary Render service followed `master` automatically with `devlog/server` as root, `npm install` as build and `npm start` as start command. PR previews were disabled. Keep changes on the development branch until release authorization. The test and documentation change can be reverted without touching the database.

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

Each row uses 30 serial authenticated loopback HTTP reads after a warm-up, nearest-rank percentiles, concurrent test files and no external network. First Today and handoff reads took 31.9 and 20.8 ms on an already running service. At this checkpoint, production cold starts, hosted infrastructure, live backup destinations and the ten-user 10,000-issue milestone were unverified. At this initial checkpoint both queues were unpaged. See the follow-up below. Recovery receipts require retention by the recovery operator.

### Product validation, scheduled separately

Use the [five-team script](handoff.md#five-team-pilot-script) with the owner's consenting pilot teams. Check whether a returning developer identifies the correct unresolved request within one minute and can prepare a verified handoff within 90 seconds. Record help and errors when teams are available. No one was invited. The pilot does not gate development. The second milestone below covers onboarding, permissions, invitations and dependencies.

### Milestone 1 acceptance recheck on 27 December 2026

Started from `206f7b2`. The owner independently verified that checkpoint in CI. [Review versions and paging follow-up](https://github.com/Shubham-Padkonde/Devlog/commit/a5de9c6859a62871b667a30aea3a3a909892e1c2). The following results are from a fresh local rehearsal.

| Acceptance condition | Result and reproducible evidence |
| --- | --- |
| Protect unsaved work, retries, navigation and revocation | [Draft tests](../devlog/server/e2e/drafts.spec.js) and [collaboration tests](../devlog/server/e2e/collaboration.spec.js) exercise delayed replies, independent field conflicts, reconnect, access removal and session expiry. |
| Accurate review version | Reproduced the false warning before the fix. [Review tests](../devlog/server/test/handoff.test.js) and [browser regression](../devlog/server/e2e/review-version.spec.js) cover an unrelated card moving ahead, direct reorder, a stale approval, no-op save and actual content changes. The write version guards concurrency. A second counter advances only on meaningful changes. Existing rows fall back to their current write version. Historical order-only increments cannot be reconstructed reliably. No backfill or rewriting old approvals. |
| Bounded pending work and history | [API test](../devlog/server/test/continuation.test.js) pages 45 grouped results as 20, 20 and 5, and 44 review rounds as 20, 20 and 4. [Browser test](../devlog/server/e2e/paging.spec.js) exercises loading and live reset. Pending reviews precede other assignments, then newest activity and DL key. The drawer puts the user's pending actions first. Only open reviewer IDs are returned for eligibility across pages. Signed continuations expire on membership, viewer or revision changes. Exact totals still require database work across matching rows. |
| Review, catch-up and handoff | The two-user exit test covers one reply reaching the requester live, concurrent unread changes, a second tab, revoked access and private counts. Handoff assertions resolve to source issues. The pilot remains a future product decision. |
| Recovery and continuity | Local clean restore followed by another review round, legacy archive checks, invalid relationships, 80% headroom warning and the unchanged 8 MiB cap. The separate queued worker restored 2,048 issues from 9,305,601 compressed bytes. The first worker attempt encountered an isolated Redis restart race. A fresh instance passed. |

Local checks passed using the commands above. The main run passed 43 server cases, followed by two additional focused regressions. The dedicated worker passed separately. All 25 browser cases passed along with lint, build, demo isolation and the mocked rollout and rollback. Today on the six-issue fixture recorded 19.7 ms p50 and 44.5 ms p95 over 30 serial requests.

## Milestone 2 · Teamwork and larger boards · 27 December 2026

Continued on `development/trustworthy-handoff` from `206f7b2`. Master and PR #11 remain separate. No production data, deployment, paid service, participant contact or external invitations were involved. See the [teamwork guide](teamwork.md) for browser evidence, before/after query plans, the permission matrix, measured limits, test paths and the two-account demonstration. Use the [operations guide](operations.md#teamwork-storage-and-recovery) before changing any stored data.

| Increment | Verified behavior |
| --- | --- |
| [Onboarding and access](https://github.com/Shubham-Padkonde/Devlog/commit/3d8cd795e4baaacf4c365da3a9fa698bea4648f3) | Empty and isolated fictional projects, title-only issue creation, Owner, Member and Viewer enforcement. Invitation acceptance, decline, expiry, revocation races, reassignment cleanup and review cancellation on access changes. |
| [Discovery and discussion](https://github.com/Shubham-Padkonde/Devlog/commit/b407a6691f66f0bd93149ed414e511db5cba9e19) | Permission-scoped command search, typed filters, opaque saved-view URLs, personal and shared views, pins, comment paging, direct mentions and project mute. An isolated 1,200-comment migration preserved IDs, authors, dates, text and order. A second apply moved zero comments. |
| [Recovery](https://github.com/Shubham-Padkonde/Devlog/commit/622e123f3f03283bdf69fa4415301a6c391e21ca) | Verified all nine collections and compatibility with v1 and v2. The reader rejects incomplete and inconsistent archives before creating a target. A restored copy expires pending invitations. Validate raw worker restores separately. |
| [Board, planning and regression coverage](https://github.com/Shubham-Padkonde/Devlog/commit/4c9b737c7ff389ec3320da931a98063b6edcd02d) | Independent lane cursors and complete totals. Stable neighbors, bounded rebalancing and partially loaded drag protection. Previewed bulk changes with per-item conflicts and guarded undo. Reporting categories, workflow configuration, multiple labels, four issue types, parent and child links, dependencies, blocker time, Today and handoff sources. Includes rapid typing and private filter regressions. |

The 10,000-issue API test visited every ID exactly once. Two browser users reordered work and reopened a shared high-priority view with 5,000 matches. All four populated lanes appeared immediately. A move to the top of Backlog went from 9,700 issue writes to one. Local p95 was 1,218.7 ms for a warm browser with nine simultaneous readers, 75.3 ms for indexed global DL search and 282.1 ms for ordinary moves under read load. The richer list substring filter was slower than baseline. Production latency and high-fan-out archival remain unmeasured.

### Milestone 2 verification

Used the same local Node 24, MongoDB, Redis, database tools and Chromium setup described under Milestone 1. All data was fictional. Commands start at `devlog/` after installing dependencies. Only the worker uses `TEST_BACKUP=1`.

| Check | Local result |
| --- | --- |
| `npm --prefix client run lint`, `npm run build`, [demo asset check](../.github/workflows/ci.yml), `bash ops/test-release.sh` | Passed including mocked rollout and rollback. No service was deployed. |
| `npm test` with disposable `TEST_REDIS_URL` | 69 passed. The only skipped test was the queued restore, run separately below. |
| `TEST_BACKUP=1 node --test test/backup.test.js` from `server/` with separate Redis | 1 passed. Restored 2,048 issues from a 9,306,020-byte compressed archive and verified authenticated access, indexes, paging and subsequent creation. |
| `npm --prefix server run e2e` | 39 passed. Includes both milestone exit scenarios, permission loss, multiple browser profiles, slow replies, conflicting edits, disconnected sockets, keyboard moves, narrow screens and saved links. |
| [Keyboard and zoom fixes](https://github.com/Shubham-Padkonde/Devlog/commit/187720c3f61c85baa3a7591f84215a213a7eca93) | Local axe-core 4.14.1 smoke checks reported zero violations across the light board, bulk selection, dark board, workflow, search and drawer. Checked 360, 768 and 1440 px. The list and workflow fit at 200% CSS zoom, including a right-to-left workflow check. Full assistive technology and localization reviews remain open. |

These 109 passing tests are local evidence. Check the branch’s GitHub Actions run separately. Staging, production, live backup destinations and the future five-team pilot were outside this run. Known limits include in-app invites for existing accounts only, exact totals that still require counting matches, and the [measured text-filter slowdown](teamwork.md#performance-rehearsal).

An additional [Today stress check](teamwork.md#today-under-unusually-concentrated-assignment) covered 9,950 waiting issues, 1,000 overlapping reviews and 10,000 rounds on one issue. Optimizing overlap counts reduced the first three waiting page times from 1,118–1,492 ms to 402–520 ms in a paired local run. The regression checks the same total on review-only, mixed and assignment-only pages. The raw restore invitation expiry command was also checked on a disposable replica set with pending and already-expired invitations.

**Next acceptance test for Milestone 3.** With an owner and a fictional Jira CSV, preview a mapping and its validation errors, then cancel. Assert that the database contains zero new projects, issues, invitations or notifications. Repeat as a Member and Viewer and verify that neither can begin the import.

## Milestone 2 corrections · 27 December 2026

Resumed on `development/trustworthy-handoff` at [70425df and its successful CI run](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52075121792). Master and draft PR #11 stayed separate. All exercises used fictional data.

| Correction | Evidence and decision |
| --- | --- |
| [Genuine completions](https://github.com/Shubham-Padkonde/Devlog/commit/4571b33dba6a7dc3831fa0df792f6fa504278416) | Reproduced an old Done card appearing newly completed after moving to Shipped. The shared transition records the previous reporting category. [Regression](../devlog/server/test/relations.test.js) covers two Done lanes, archival remapping, bulk changes, reopen and complete, and legacy records. The report checks the preceding event even outside the window for older custom moves. Ambiguous history stays out. A native creation in Done keeps its established meaning. No backfill. |
| [My issues](https://github.com/Shubham-Padkonde/Devlog/commit/4924161957f42547d7db0eb988191cf5de2183e4) | [Tests](../devlog/server/test/discovery.test.js) use the same custom ID with different meanings. Cross-project filters, manual ordering and counts use reporting categories. A single project still filters by its own columns. |
| [Today return](https://github.com/Shubham-Padkonde/Devlog/commit/8f452bc6c9597bc6d24215154b230574f872118b) | [Six browser regressions](../devlog/server/e2e/today-return.spec.js) cover three pages, mobile mentions, changed ordering, resolution, session loss and revocation during a delayed read. Restore fresh authorized pages and the exact item's previous viewport offset and focus. Check up to one extra boundary page. If unavailable, focus a heading. The return state is in memory and does not survive a full app restart. |
| [Substring performance](https://github.com/Shubham-Padkonde/Devlog/commit/67561445b7b70965321b6f591e782fa97e6521be) | [Paired timings and query plans](teamwork.md#follow-up-on-literal-searches). The integrated ten-reader run measured 325.2 ms p95 on the DL-shaped substring and 247.1 ms on exact global DL lookup. Broad substring still examines 10,000 records. |
| [Archive recovery](../devlog/server/test/backup.test.js) | The queued archive restored 2,048 issues, custom workflow, parent and blocker links, a 21-comment thread including a mention, private and shared saved views, invitations and review history. Verified access, invitation expiry, comment retry, review response, blocker completion and a fresh DL number. |
| [Concurrent writers](https://github.com/Shubham-Padkonde/Devlog/commit/949d0ec8a57c04e7c329002f6024a5f8b2f53145) | [Ten authenticated writers](../devlog/server/test/concurrent-writers.test.js) across two Express instances in one Node process. One wins the same gap or same title, nine receive conflicts. Re-reading allows safe retry. A move/edit race preserves both intents. All ten independent edits persist once on consecutive revisions. |

## Milestone 3 · Jira CSV rehearsal · 27 December 2026

Start with the [fictional sample](../devlog/server/samples/jira.csv), [walkthrough and screenshots](transfer.md) and [operator instructions](operations.md#jira-transfer-storage-and-recovery). No Jira login, production data, deployment, merge, paid service or pilot participants were involved.

| Increment | Verification |
| --- | --- |
| [Streaming parser and sample](https://github.com/Shubham-Padkonde/Devlog/commit/5abf6f19957baa81d3cced3b5183c7a6976b6837) | [Parser suite](../devlog/server/test/jira.test.js) covers malformed files, split UTF-8, BOM, repeated labels and comments, date formats, unsupported fields, visibility, duplicates, dependencies, cycles, timeout and row limits. |
| [Staging, worker, receipt and export](https://github.com/Shubham-Padkonde/Devlog/commit/ee8ace2e9325d8e4b22e28f1318e9d2544fd1209) | [Import API](../devlog/server/test/import.test.js) verifies private preview, zero-project cancellation, exact confirmation, stale retry protection, owner checks, two source sites, DL-123 collisions, concurrent workers, restart, replays after receipt expiry and conservative rollback. [Export round trip](../devlog/server/test/export.test.js) verifies permission, privacy, formula protection and discussion fidelity. |
| Recovery | [Version 4 tests](../devlog/server/test/snapshots.test.js) validate eleven collections, including import rows and jobs. Earlier archives still load. A restored staged job is paused. A published import can be reconciled again. The larger dump rehearsal compared every source mapping and all collection counts on an isolated restore. Project deletion removes both ledger collections' records for that project. |
| [Interactive transfer](https://github.com/Shubham-Padkonde/Devlog/commit/4e3a0fca07df66a7e538f26883c1dc3d5df9b713) | [Browser tests](../devlog/server/e2e/transfer.spec.js) exercise a real upload and sample download, owner mapping, exceptions, preview cancellation, repeated imports, alias links, comments, both exports and rollback. [Progress test](../devlog/server/e2e/transfer-progress.spec.js) drives the real worker in discrete batches, pauses at 500, returns through history on mobile and cancels another job without touching the first. |
| Exit rehearsal | [Benchmark and conditions](transfer.md#measured-migration-rehearsal). The 1,000 and 10,000 row files yielded 997 and 9,997 issues, two rejections and one exclusion each. Confirmation through receipt took 1.612 s and 8.882 s. Replays after restore added zero cards or comments. The separate interruption test restored both staged and completed snapshots, then removed 996 untouched issues while retaining one edited issue. |

### Verification and resumption

Node 24.24.0, disposable MongoDB 8.0.12 replica sets, separate loopback Redis databases, Database Tools, headless Chromium 158. Local commands below run from `devlog/` after installation. CI logs are available in [branch runs](https://github.com/Shubham-Padkonde/Devlog/actions/workflows/ci.yml?query=branch%3Adevelopment%2Ftrustworthy-handoff). Match the commit before using a run as evidence.

| Check | Local result |
| --- | --- |
| `npm --prefix client run lint`, `npm run build`, production asset check from [CI](../.github/workflows/ci.yml), `bash ops/test-release.sh` | Passed, including demo isolation and the mocked release and rollback. |
| `npm test` with disposable TEST_REDIS_URL | 98 passed, one worker check left to its dedicated job. |
| `TEST_BACKUP=1 node --test test/backup.test.js` from `server/` using a separate Redis database | 1 passed. The compressed archive was 9,307,985 bytes. |
| `npm --prefix server run e2e` and the added `npx playwright test e2e/transfer-progress.spec.js` from `server/` | 48 passed together in 5.1 minutes, plus the new progress test separately. Both automatic worker browser scenarios passed again with the updated test harness. 49 distinct browser tests. |

Local total across separate runs is 148. A desktop preview, tablet, phone, paused job, historical discussion and reconciliation are in the [transfer guide](transfer.md). The small archive size cap remains. Large imports require verified recovery headroom. The owner-only destination limits live mapping to the importer. Unrecognized visibility metadata cannot be inferred from CSV. Review source permissions before uploading. Comparisons flag new and changed rows for review. The final commit of a job must fit one database transaction. Hosted performance, production recovery, live Jira interoperability beyond these CSV fixtures and the five-team pilot remain unverified.

**Next acceptance test for Milestone 4.** Keep Kanban as the default. Opt one project into a sprint, commit eight items, add one, remove one, finish six and carry two to an explicit destination. After a reload, the report must reconcile all movements and link each item. Reopen a completed card and rename a workflow column mid-sprint without rewriting the earlier commitment or delivery facts. Exclude imported historical completions.

### Milestone 3 verification follow-up

[GitHub Actions on f04fe30](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52080330892) succeeded. The [main job](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52080330892/job/161035297363) passed 98 server cases and 49 browser cases, lint, production build, demo isolation and the mocked release. The one conditional worker test passed in its [dedicated restore job](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52080330892/job/161035296989) with 2,048 issues and a 9,307,897-byte compressed archive. Total 148. Five further local runs at each size returned identical counts after restore and replay. Median confirmation to receipt was 1,636 ms for 1,000 rows and 9,689 ms for 10,000. See [ranges](transfer.md#repeatability-on-the-published-implementation).

A follow-up layout check found that the sidebar could squeeze expanded row values to zero width at 200% CSS zoom. The updated Playwright assertion reproduced the failure before the fix. The report now responds to available panel width. [Expanded details at 200% with right-to-left direction](transfer/rtl-zoom.png). Local rerun passed the three migration browser cases, both text directions, lint, build and demo isolation. An additional axe-core 4.14.1 smoke check reported zero violations across the upload, mapping, preview, confirmation, receipt and historical issue states, including narrow and dark variants. This does not establish full screen-reader or translation coverage.

[The next CI run](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52080844489) passed the zoom check but exposed a race in the subsequent browser export scenario. Holding the comment POST before it reached the server reproduced the problem. The old check matched the text inside the draft while the issue still had two committed comments. Navigation could then interrupt the save. The test now waits for the successful POST, verifies three rendered entries and an empty editor, checks the local comment in JSON and CSV, and verifies all three entries after rollback. Three consecutive runs passed. A separate check with the actual POST delayed by 850 ms also passed. The export assertions remain in place. No application behavior changed in this follow-up.

## Migration corrections before sprint planning · 27 December 2026

Started at [58f3a98](https://github.com/Shubham-Padkonde/Devlog/commit/58f3a98063e47837743f005b75ac8ee0c7f3058e). Reproduced delayed recreation, two admissions against one recovery budget and a missing identity absent from comparison results. All three regressions passed after the fixes. See [transfer changes](transfer.md#corrections-after-the-first-migration-rehearsal), [account IDs](transfer/m4-identity.png) and [CSV warning](transfer/csv-warning.png).

- An expiring hashed record outlives destination deletion. An explicit fresh preview works. Concurrent confirmations serialize their recovery reservations. Resume and final publication reject insufficient capacity.
- Assignee ID and Reporter ID distinguish two Alex Singh accounts. Historical aliases survive mixed native and Jira exports independently of relationship keys. Both repeated and absent source identities are reconciled without edits. Exports check the same parser as uploads, including multiline content, 100 versus 101 comments, 128 versus 129 columns, 8 MiB versus one extra byte, and the separate 64 MiB download cap.
- The isolated [queued restore](../devlog/server/test/backup.test.js) recovered 2,048 native issues, 997 imported issues and 150 staged rows alongside comments, views, reviews and dependencies from 9,403,018 compressed bytes. The comparison preserved counts. The interrupted job resumed.
- Before Milestone 4, 39 focused server tests, one dedicated archive test and five transfer browser tests passed. Lint and build passed.

## Milestone 4 · Optional sprint planning and delivery · 27 December 2026

Continued on `development/trustworthy-handoff` from the [verified 58f3a98 baseline](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52081507427). No production access, release, merge or external pilot. Kanban remains the default. All evidence below uses disposable databases and fictional work.

| Change | Verification |
| --- | --- |
| [Migration corrections](https://github.com/Shubham-Padkonde/Devlog/commit/70a4acbc1ea1c4cb6f47b6e2a6adb200aa9109bf) | The seven corrections in the preceding section remain covered, including concurrent admission and a real large-archive restore. |
| [Planning and release transactions](https://github.com/Shubham-Padkonde/Devlog/commit/b5775814f108bf438b3712d41cc401023c0cf810) | [Planning tests](../devlog/server/test/planning.test.js) exercise two independent app instances, conflicting starts, identical closes, membership changes, imported history, workflow remapping, deletion, corrupted snapshots and a restored login. [Release tests](../devlog/server/test/releases.test.js) cover concurrent editing, ownership changes, external blockers and historical imports. |
| [Planning and analytics UI](https://github.com/Shubham-Padkonde/Devlog/commit/30514782a2abbef0348985e70ad10a940658414d) | [Backlog and sprint controls](planning.md), [metric definitions and observation boundaries](delivery.md), [release progress and private notes](releases.md). Browser scenarios cover keyboard and pointer input, small screens, stale selections, revocation, different time zones, zoom, chart inspection, linked issues and notes. |
| [Recovery and rollback](operations.md#sprint-and-release-storage) | Format 5 has fourteen collections. The legacy reader accepts formats 1–4. The [dedicated worker test](../devlog/server/test/backup.test.js) restored 9,414,406 compressed bytes locally. It recovered sprint and release links, closed the restored active sprint, compared a repeat upload and resumed the interrupted job. |

### Acceptance evidence

The project transaction saves the original issue keys, estimates, category and timing counters when a sprint starts. Later additions, removals, estimate changes, moves and deletions each record a separate fact. One project revision orders each change. A partial unique index also prevents two active sprints. Closing saves each remaining outcome before moving unfinished work to the selected destination. Retrying the same close returns the existing outcome. The issue's current title is separate from the measurements, so a deleted issue retains a count and key without retaining its text.

| Committed | Added | Removed | Completed | Carried to next sprint |
| ---: | ---: | ---: | ---: | ---: |
| 8 | 1 | 1 | 6 | 2 |

The acceptance test compares totals, chart samples, velocity and issue histories after reopening a card, renaming and archiving columns, deleting a delivered issue and reconnecting to an encrypted restore. It also renames a column during the sprint. The [browser scenario](../devlog/server/e2e/planning.spec.js) verifies the actual next sprint and reload. [Analytics](../devlog/server/e2e/sprint-report.spec.js) verifies drilldowns, two sprints of velocity and viewer access. [Release coverage](../devlog/server/e2e/releases.spec.js) exercises a Kanban project without sprints.

[Desktop backlog](planning/backlog.png) · [Mobile](planning/mobile.png) · [Closeout](planning/close.png) · [Burndown](planning/report.png) · [Burnup](planning/burnup.png) · [Cumulative flow](planning/flow-dark.png) · [Mobile report](planning/report-phone.png) · [Release](planning/release.png)

### Verification and reproduction

The final server run passed 123 tests and skipped the conditional worker test, which passed in the dedicated Redis and Database Tools job. Lint, production build, demo isolation and both mocked rollout branches passed. The local 56-case browser pass spanned an accessibility label change. It passed 54 and timed out on two older exact labels. A focused run also caught a stale bulk selection on the previous bundle. After rebuilding, all three planning cases passed together, including both label checks and the filter regression. This covers 56 distinct browser cases across runs. Use the [development branch Actions log](https://github.com/Shubham-Padkonde/Devlog/actions/workflows/ci.yml?query=branch%3Adevelopment%2Ftrustworthy-handoff+event%3Apush) to verify the clean checkout for this revision. The server and browser tests are defined in [CI](../.github/workflows/ci.yml).

An isolated axe-core 4.14.1 check reported zero violations in the rechecked planning, mobile, completion dialog and closed report views, and in six scoped chart views including dark mode and 200% CSS zoom. A wrapped two-digit tick and an estimate button missing its visible value from its accessible name were corrected.

### Local measurements

Run `node --test test/planning-load.test.js` from `devlog/server` with Node 24. The [load fixture](../devlog/server/test/planning-load.test.js) uses a single MongoDB 8.0.12 replica-set member, two application instances and ten signed-in users. The same initial position received ten concurrent requests. One won, nine returned a conflict, and a fresh read allowed a retry. The following numbers are local HTTP measurements on shared hardware. Timing varies with competing tests and includes no public network or production traffic.

| Operation | Observed |
| --- | --- |
| Enable planning for 10,000 issues including 50 Done | 761 ms |
| Read 50 pages of 50 issues in five waves of ten | p50 134 ms, p95 237 ms. The concurrent full suite measured 352 ms and 443 ms. |
| Fill a 1,000-issue sprint with twenty bulk operations | Issue 1,001 rejected. Start 964 ms, close with 1,000 carried over 1,075 ms, report 287 ms and 500,502 JSON bytes. |
| Release scope with 10,000 linked cards | Single reads of 186 ms for the summary, 540 ms for page 200 and 692 ms for literal search. Notes with 9,999 historical imports and one native issue took 511 ms. |

Before the index change, the isolated 50-page fixture measured p50 361 ms and p95 602 ms. MongoDB examined 10,000 documents to count the backlog. The revised compound index includes the two fields used to identify open issues. The count examined zero documents and 10,000 index keys. The normal page query selects ordered IDs and counts in one pass, then loads the requested issues. Grouping by epic still traverses the matching issue hierarchy before pagination. These runs are indicative and do not establish a production latency guarantee.

### Limits and next acceptance

The UI shows 50 planning or release issues at a time. A sprint holds up to 1,000 issues. Capacity is advisory and team-wide. Charts show at most 120 interior samples, and velocity covers the latest 12 completed sprints at the observation. Full facts for the selected sprint are loaded together. Measure very long sprints and high turnover separately. Release notes are private drafts. Epic children are scoped explicitly. No work before observation is invented. Accessibility checks are automated smoke tests. Manual assistive technology and production load verification remain open.

The next milestone starts with explicit GitHub pull request links. Verify exact issue-key matching, repository authorization, private metadata isolation, disconnection, expired credentials, duplicate and reordered deliveries and recovery from provider outages against a local fictional provider. Show an opt-in rule preview and execution history with bounded retries, permission rechecks and an off switch. A merge alone must never mark work deployed. Core flows must continue to work without external keys. No live provider work has started.

## Milestone 4 corrections · 27 December 2026

The starting point was `12d9389`. The following supersedes the export and reporting limits above. [Transfer](transfer.md), [planning](planning.md), [delivery](delivery.md) and [operations](operations.md) contain the walkthroughs and recovery steps.

| Finding | Change and repeatable check |
| --- | --- |
| Renamed statuses | CSV marker 2 carries reporting categories. The reader rejects contradictory values and retains inference for unmarked Jira and legacy files. `portable.test.js` transfers misleading names twice. |
| Only historical Done work | Preview and publication agree on an additional open backlog. At the 12-column limit, consolidate completed statuses first. `portable.test.js` creates and schedules new open work. `workflow.spec.js` exercises an existing all-Done project, including the owner repair. |
| Planning races | Reorder controls communicate when a write or refresh is pending. A response can close only the draft that submitted it. `planning.spec.js` delays responses, retries after a 503 and forces a competing revision. |
| Same-name sprints | Choosers disambiguate with dates and ID suffixes, expanding collisions. The owner can cancel an unused plan, returning its issues to the backlog atomically. Active, closed and referenced carryover destinations are protected. `planning.spec.js` checks the exact destination and `planning.test.js` verifies the transaction. |
| Large reports | Stream facts into the calculation, return 20 drilldown rows and request 25 historical events per page. A changed revision requires a refresh. `sprint-report-pages.test.js` exercises long single-issue history and revoked access. `sprint-turnover.spec.js` measures 1,000 issues and 52,000 facts. Summary generation still scans the selected sprint. |
| Export coverage | JSON format 2 includes scoped plans, release details and historical facts. CSV transfers estimates and priority order with reference-only sprint and release IDs. Inspect the disclosure before download. `portable.spec.js` checks the warning and preview. Use a verified archive for recovery. |
| Decimal estimates | Aggregate integer hundredths and convert once for display. Known zero and missing values have different meanings. `planning.test.js` and `planning.spec.js` check 0.10 + 0.20, capacity boundaries and report consistency. Recovery also validates precision. |

Phase A local checks passed 131 server cases with the separate large archive job excluded, seven planning browser cases, four transfer browser cases and both report browser cases. The lint and production UI build passed. An isolated axe-core scan of the same-name sprint overview, destination and cancellation dialogs found no automated violations or horizontal overflow at widths 360 and 1280. Manual assistive technology verification remains open.

## Milestone 5 · Optional GitHub integration and automation · 27 December 2026

Phase A is the preceding commit. Continue on `development/trustworthy-handoff`. No master change, production rollout, paid infrastructure or real GitHub App was part of this work.

- [Using GitHub](engineering.md) covers the [rule preview](engineering/automation.png), [desktop issue](engineering/development.png), [mobile dark mode](engineering/development-mobile.png) and [execution history](engineering/history.png). A regular project has at most one active repository and vice versa. Each reader needs their own authorized GitHub account. Owners manage the connection and rules. Members can manage links. Viewers can only read authorized details. Board functionality works without a configured provider.
- [Server configuration](github-app.md) describes the GitHub App user authorization flow, read permissions, signature validation and revocation. The server verifies access before returning private data and again before running automation. Each connection gets a new generation. A queued event for a previous connection cannot execute after reconnect. The browser discards development data on rechecks and avoids the persistent workspace cache.
- [Event processing and limits](engineering-engine.md) documents transactional automation, exact project-scoped aliases, order protection, retries and throughput. The five opt-in triggers use the current workflow. A successful deployment requires an independent match of status, revision and environment. Connected repositories receive no DevLog writes.
- [Operations](operations.md#github-integration-and-recovery) covers the 17-collection v6 manifest, initialization, rollback, raw dump isolation and disabling automation after recovery. Earlier archives remain readable. The local large archive rehearsal restored a 9,416,294-byte compressed dump with 2,048 native issues, 997 imported issues and 150 staged rows, plus a connection, link, completed execution and pending delivery. It verified the restored copy offline and protected the source.

### Verification and reproduction

Use Node 24, a built client and the isolated services described in the README. The new GitHub tests only contact a disposable loopback provider. No client secret or installation is needed. From `devlog/server` run the following.

```sh
node --test test/github-acceptance.test.js test/github-provider.test.js
node --test test/engineering-engine.test.js
node --test test/engineering-load.test.js
npm run e2e -- e2e/engineering.spec.js
npm test
npm run e2e
```

Use a separate empty disposable Redis database and MongoDB Database Tools for `TEST_BACKUP=1 node --test test/backup.test.js`. Set `TEST_REDIS_URL` to that database. Run the production client lint and build and the mock rollout test from the root as in the checks workflow. Use [branch Actions](https://github.com/Shubham-Padkonde/Devlog/actions?query=branch%3Adevelopment%2Ftrustworthy-handoff) to match the run to the commit under review.

1. The [acceptance test](../devlog/server/test/github-acceptance.test.js) connects via browser-bound OAuth, creates work, explicitly links a PR, previews and enables rules and delivers concurrent duplicates. One move commits. The test rejects an older conflicting state, checks failing then passing CI, merges without deployment, rejects a mismatched proof and accepts independently verified deployment. It recovers after a simulated outage while normal creation works. It revokes access, reconnects with rules disabled and ignores replay of the removal event.
2. The same suite verifies private data isolation, role changes, cross-project rejection, explicit unlink suppression, ambiguous identifiers, encrypted archive integrity, project deletion and a stale approval. [Worker tests](../devlog/server/test/engineering-engine.test.js) cover equal timestamps, human edits, duplicate consumers, expired leases, early CI, sprint facts, bounded retries and competing changes. [Provider tests](../devlog/server/test/github-provider.test.js) cover invalid signatures, expiry, session binding and encrypted Redis grants.
3. The local regression run passed 157 backend cases plus the separate large-archive job. Three additional worker cases were added during the run. All 19 final worker, load and HTTP acceptance cases passed in a separate run. The initial browser run passed 63 cases and exposed two failures in the new repository picker tests. After fixing the selector and handling the permission-change remount, both GitHub cases passed on a clean build. Four axe-core 4.14.1 scans passed at the rule preview, mobile issue, desktop issue and execution history. Lint, production UI build and mocked rollout/rollback passed. The complete CI run on the pushed revision is the authoritative combined count.
4. The [load test](../devlog/server/test/engineering-load.test.js) includes 25,000 historical deliveries, 1,000 pull requests and 200 issues. Across 20 warm local requests, median/p95 were 63.6/125.2 ms for the panel, 43.9/253.1 ms for history and 35.5/45.8 ms for signed CI through commit. That last timing starts the consumer immediately. It excludes polling delay. Provider access is loopback. These are reproducible measurements on shared hardware.

### Remaining validation

A live GitHub App, provider-side event availability, organization access policies, real-world rate limits and manual screen-reader navigation remain unverified. The server retains grants for at most eight hours. Reauthorize after expiry and review missed work manually. No historical GitHub backfill is attempted. Limits include 20 visible PRs per issue, 20 activities per page and a 100-record CI reconciliation window. Reconcile a pre-link deployment only with a fresh, independently verified success. Monitor ledger growth, backup capacity and history latency. Keep live installation, deployment, user testing and any later milestone separate from this development checkpoint.

### Verification follow-up · Mobile pagination

[First GitHub Actions run](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52123456931) on `f4391bf` passed all 160 server tests and the separate recovery job. One of 65 browser cases failed. On the narrow layout, moving issue 51 into a sprint left the old second page empty and the first page did not render after navigation. Eight local repetitions of the original test passed. The precise CI timing was not reproducible locally.

The planner now uses the new backlog and sprint totals when choosing pages for the new revision. It no longer requests a page beyond the end of either unfiltered list. Search-specific empty results retain their return control. The mobile regression separately exercises explicit first-page navigation and verifies that removing the last issue from page two automatically restores 50 ordered rows, keeps the 0.25-hour effort and allows a subsequent cross-column drag. The server tests also passed on a clean local run, with the large archive job run separately. Use the [branch checks](https://github.com/Shubham-Padkonde/Devlog/actions?query=branch%3Adevelopment%2Ftrustworthy-handoff) for the rerun on this revision.

### Verification follow-up · Independent browser scenarios

[The next run](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52124416674) passed the revised mobile pagination case, all server cases and the archive rehearsal. The final decimal scenario could not create a sprint in CI. Instrumenting the original suite locally reproduced the failure. All seven scenarios shared a loopback IP and one Express app. The 100th write in the rate window enabled planning and the 101st, sprint creation, returned HTTP 429 with six seconds until reset. On slower runs the same quota reset before the final scenario.

The planning scenarios now each start a new test app and close it after their browser contexts. They retain the normal per-IP limit and real API requests. A browser HTTP 429 in this mode is recorded as a test failure. No application limits, runtime configuration or decimal assertions changed. Reproduce from `devlog/server` with `npm run e2e -- e2e/planning.spec.js e2e/engineering.spec.js --workers=1`.

This focused command passed all nine scenarios on the corrected fixture in 1.5 minutes. The fresh local backend run passed 160 tests, plus the standalone recovery job. The [latest branch workflow](https://github.com/Shubham-Padkonde/Devlog/actions?query=branch%3Adevelopment%2Ftrustworthy-handoff) is the combined acceptance record.

## Review of 99e4be7 · GitHub evidence and sprint corrections

The [reviewed build](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52125324086) passed 160 server, 65 Chromium and one separate recovery case. Its tests left gaps. The following regressions were first exercised against the reviewed implementation. They use disposable project data and a local GitHub provider.

| Finding | Observed failure and correction | Reproduction under devlog/server |
| --- | --- | --- |
| CI identity | Two build jobs under the same app and SHA could appear green when one failed. Group by app, suite, workflow when supplied and name. Mark conflicting unscoped results incomplete. | node --test test/engineering-engine.test.js test/github-acceptance.test.js test/github-sync.test.js |
| Tied PR updates | The old SHA could stay green when a push shared the opening second. Invalidate the evidence on signed admission and inside the worker. Read the authorized head twice around the checks, then publish only if the connection, project owner and serial still match. Failed verification leaves a visible pending state. | node --test test/engineering-head.test.js |
| Reviews | An ordinary comment could clear changes requested. Reduce decisions per reviewer and head, distinguish dismissals, then compute the overall decision. | node --test test/engineering-engine.test.js test/github-sync.test.js |
| Overlapping runs | Last finish time could select a superseded result. Use attempt then check ID within a context for snapshots, live signals and bounded replay. | node --test test/engineering-engine.test.js test/github-sync.test.js |
| Reconciliation | The owner had no way to see or repair stale snapshots. Show health and refresh up to three distinct linked PRs per request. No historical rule execution, issue movement or inferred deployment. | node --test test/github-sync.test.js and npm run e2e -- e2e/engineering.spec.js |
| Zero carryover | An unused destination prevented cancelling a planned sprint. Resolve from immutable finish records for retries and legacy references. An explicit choice remains mandatory for unfinished work. | node --test test/planning.test.js and npm run e2e -- e2e/planning.spec.js |
| Filtered pages | Moving the last matching issue left page two blank. Each lane uses its own current revision and filtered total, including grouped mobile and remote edits. | npm run e2e -- e2e/planning.spec.js |

Existing archives remain valid. Startup creates the additional pull-link indexes. Prior link evidence has no verification time, so owners should reconcile it. No new access grant is inferred from restoration. For rollback keep a fresh snapshot and use a build that understands the current archive format. Returning to the old consumer also restores its incorrect evidence ordering.

Screenshots from the fictional test provider and test board cover [owner sync](engineering/sync.png), [sync on a phone](engineering/sync-mobile.png), [closure with no unfinished work](planning/zero-carryover.png) and [mobile grouping after a remote change](planning/filtered-mobile.png).

Before starting Milestone 6, all 187 server cases passed and the separate 9,416,710-byte recovery test passed. Chromium covered 68 distinct cases across two runs. The first non-engineering run passed 63 of 65 with timeouts in bulk undo and mobile deletion on the loaded shared host. Both passed on a single worker with unchanged assertions, together with the duplicate-name, all-Done and mobile filter regressions. All three engineering cases passed on a fresh production build with axe-core. Rechecked the 42 targeted provider and worker cases after final edits. Lint, production build and the mock rollout and rollback passed. The 52,000-record sprint report returned 23,850 bytes and rendered in 39 ms after data arrival on this run.

## Milestone 6 · Usability and pilot readiness · 27 December 2026

[Measured rehearsal, screenshots and commands](pilot-results.md) · [Five-team protocol and blank feedback form](pilot-guide.md) · [Operations](operations.md#milestone-6-rollout-and-recovery) · [Branch checks](https://github.com/Shubham-Padkonde/Devlog/actions?query=branch%3Adevelopment%2Ftrustworthy-handoff)

### Audit and implementation

| Surface | Already working at the review | Delivered here |
| --- | --- | --- |
| Entry, Projects and Team | Project creation, invitation acceptance, private sample and Jira workflow | [First-login guidance](inbox.md), join path, dismissible checklist based on real work, Kanban by default and optional sprint setup |
| Today and handoff | Assignment and review queue, mentions, activity and position restoration | [Priority filters](today.md), due and blocker context, active sprint links, recent issues checked against current permissions and reduced first-page activity lookups |
| Notifications | Separate discussions, invitation records and per-project catch-up cursors | Transactional personal Inbox, assignment changes, decisions, mentions, comments, blocking changes, due alerts and owner-only automation failures, per-account preferences, cursor pages, grouped read controls, cross-tab counts and revocation |
| Creation, navigation and commands | Global create shortcut, project picker, search, field conflicts and version checks | [Command palette](productivity.md), confirmation for changes, saved views, mobile focus, shortcut opt-out, recent project, per-project drafts and explicit recovery from disconnection, lost replies and stale sessions |
| Recovery | Format 6 and isolated archive verification | Format 7 stores recipient records and private preferences, keeps older snapshots readable, expires restored invitations and supports optional offline initialization of existing active tasks |

A notification records who should be told, its source and when it becomes visible. The issue and event commit together. Reads resolve a title under the current membership. Stable recipient and source keys prevent a retried event from producing a second message. Marking it read has no effect on whether a review is still required. Drafts stay in the authenticated tab's memory. Reloading clears them. A disconnected client cannot learn about a remote revocation until contact resumes.

### Verification and limits

The local server suite passed 197 cases. The separate MongoDB Database Tools job passed with 9,416,747 compressed bytes. It compared populated inbox rows and checked access after restoration. The combined Chromium run passed 81 cases, including the pilot. The same 279 distinct checks passed on [GitHub Actions at 7fb2268](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52153295153). Repeated targeted tests and the extra timing fixture are excluded from the total. Lint, production build and mock rollout and rollback passed. Rechecked the project-switch command race on a fresh build and the post-restore Member and Viewer roster assertions separately.

First project creation and a visible saved issue took 3.055 seconds on a scripted run. The integrated Today endpoint returned its first page at 161.7 ms p95 across ten concurrent readers. Inbox page 1,201 examined 21 documents. The exact count scanned 25,001 index keys. The sprint summary still reached 1,149 ms p95 on the high-turnover fixture. See the [results](pilot-results.md) for baseline changes, outliers and the distinction between loopback automation and human task times.

An extra audit found that the Dashboard extended 22 pixels beyond the viewport at 200% content zoom with the sidebar expanded. The new regression failed on 7fb2268 and passed after the totals, heading and toolbar started responding to available workspace width. At `62a1908` the regular suite contained 197 server, one archive and 82 Chromium cases. Check the [branch runs](https://github.com/Shubham-Padkonde/Devlog/actions?query=branch%3Adevelopment%2Ftrustworthy-handoff) for the latest result.

On a local repeat the first-login journey saved and reloaded its issue but the test timed out during server shutdown. The registration browser was outside the fixture that closed the team browsers. The fixture now also owns that browser and closes it before Socket.IO shuts down. All six repeats passed with two workers, unchanged timeouts and the same product assertions. Scripted registration through the saved board took 1.755 to 3.480 seconds in those repeats.

Axe-core found no violations in the 18 selected states or the separate 22 checks of narrow and magnified screens. Manual assistive-technology testing, physical devices, a live provider, production performance, human onboarding time, satisfaction and adoption remain unverified. No teams were contacted. Validate these separately before any broader rollout. No later milestone was started.
