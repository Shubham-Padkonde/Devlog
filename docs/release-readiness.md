# DevLog release readiness

**28 December 2026 · Frozen for review.** Milestone 6 is the final feature set. Opening a PR, merging and deploying each await approval.

[Application and test commit `e3c0b1aada6a6832886918d53aab241d31a50cfc`](https://github.com/Shubham-Padkonde/Devlog/commit/e3c0b1aada6a6832886918d53aab241d31a50cfc) · [Actions run](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52237909779) · [Branch checks including documentation](https://github.com/Shubham-Padkonde/Devlog/actions?query=branch%3Adevelopment%2Ftrustworthy-handoff) · [Proposed PR](final-pull-request.md) · [Interview walkthrough](interview-walkthrough.md)

The final handover commit changes documentation only. Its application and tests must match the commit above. Verify with `git diff --exit-code e3c0b1a HEAD -- devlog .github` and match the branch run to the exact SHA under review.

## Verification

| Check | Evidence |
| --- | --- |
| Server and integration | [203 passed](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52237909779/job/161540415568), including transactions, role changes, competing writes, sprint facts, GitHub ordering, notifications and six new checkpoint cases |
| Chromium | [85 passed](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52237909779/job/161540415568), including three new creation cases, two-tab access loss, network recovery and the [pilot rehearsal](../devlog/server/e2e/pilot.spec.js) |
| Independent archive | [1 passed](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52237909779/job/161540415896) with MongoDB Database Tools and Redis. The 9,416,693-byte archive contained 2,048 native issues, 997 imported issues and 150 staging rows. This is the case skipped in the main server job. |
| Build and operations | Production UI build, ESLint, demo exclusion and simulated rollout and rollback passed. Kubernetes was mocked. |
| Accessibility | Locally, 86 browser cases include the 85 above plus an opt-in reflow and axe sweep. Axe reported no violations in 18 selected states or the additional 22 narrow and magnified checks. [Setup and scope](pilot-results.md#repeat-the-checks) |

**289 distinct CI tests** compared with [280 at the reviewed checkpoint](https://github.com/Shubham-Padkonde/Devlog/actions/runs/52154689313). Repeat runs and optional audits are excluded. Use the [same CI commands](../.github/workflows/ci.yml) with isolated data. To reproduce only the two fixes after building the UI, run these commands in `devlog/server`.

```sh
node --test test/worker-snapshots.test.js
npm run e2e -- e2e/drafts.spec.js --workers=1
```

## How the application keeps changes consistent

React and TanStack Query use a same-origin Express API. MongoDB transactions bind issue changes to revisions, activity, applicable notifications and retry receipts. Socket.IO signals clients to refresh authorized state. Project roles and version checks protect writes. [Architecture diagram](../README.md#architecture)

- **Delayed issue creation.** Holding a real HTTP 201 across Back and reopen produced two issues, two creation events and two assignment alerts on the original build. The [draft hook](../devlog/client/src/hooks/useDraft.js) now shares the pending request within one signed-in project draft. [Browser assertions](../devlog/server/e2e/drafts.spec.js) verify one of each, preserve newer edits, retire edits that were undone, reuse a lost reply’s key and allow a deliberate second creation with the same title.
- **Checkpoint freshness.** After a webhook was acknowledged, the worker could finish while the backup still showed pending work. Acknowledged background changes now mark the next capture due. The [regression](../devlog/server/test/worker-snapshots.test.js) restores the newer checkpoint with no intervening HTTP write and verifies Done, move and unblock history, one unblocked notice and the completed delivery. Aborted transactions leave no partial issue changes. Confirmed heads and separately committed failure records are captured independently.

## Before any release

1. Review the [master comparison](https://github.com/Shubham-Padkonde/Devlog/compare/master...development/trustworthy-handoff) and verify the intended head and both CI jobs. PR #11 uses an earlier branch. Verify whether the host deploys automatically from master and separate that trigger from merge approval.
2. Prepare a WebSocket-capable HTTPS origin, Node 24, a dedicated MongoDB replica set, protected secrets and recovery storage. Release the matched client and API together. Configure Redis for multiple web processes or the archive worker. Keep the disposable demo isolated.
3. **No schema change from `62a1908`.** From master, pause writers, take a verified backup and restore it in isolation. Rehearse [initialization and legacy versions](operations.md#migration-and-rollback), [discussion migration](operations.md#teamwork-storage-and-recovery) and [optional Inbox initialization](operations.md#milestone-6-rollout-and-recovery). Check indexes, memberships, sequence and all 18 collection counts. Run a normal restart with migration flags removed.
4. For a [small encrypted snapshot](operations.md#recover-a-snapshot), load the original key privately. From the repository root, run `node devlog/server/restore-snapshot.js --dry-run /private/path/backup.dlbk`. Set `RESTORE_URI` to a fresh empty `devlog_restore_*` database and repeat without `--dry-run`. The format 7 reader accepts older payloads. Check expired invitations, paused imports, disabled GitHub connections and intact history. For larger data use a [paused-write dump with separate isolation steps](operations.md#worker-for-a-dedicated-backup-host).
5. Rehearse on staging and obtain release approval before switching traffic. Run the smoke checks below in isolation. At cutover verify SHA, health, access and backup age.

### Environment names

| Scope | Variables |
| --- | --- |
| Web | `NODE_ENV`, `CLIENT_URL`, `MONGO_URI`, `JWT_SECRET`, `PORT`, `WEB_REPLICAS`, `TRUST_PROXY_HOPS`, `REDIS_URL` |
| Build and observability | `DEVLOG_BUILD_CLIENT`, `LOG_LEVEL`, `METRICS_TOKEN`, `OTEL_EXPORTER_OTLP_ENDPOINT` |
| Migration | `MONGO_EXISTING_DB`, `ALLOW_LEGACY_BACKFILL`, `DISCUSSION_MIGRATION_URI`, `INBOX_MIGRATION_URI`, `DEVLOG_IMPORT_CAPACITY_BYTES`, `DEVLOG_IMPORT_VERIFIED_AT` |
| Recovery | `DEVLOG_BACKUP_KEY`, `RESTORE_URI`, `BACKUP_MONGO_URI`, `BACKUP_DIR`, `DEVLOG_GITHUB_BACKUP_TARGET` |
| Optional GitHub App | `DEVLOG_GITHUB_APP_ID`, `DEVLOG_GITHUB_CLIENT_ID`, `DEVLOG_GITHUB_CLIENT_SECRET`, `DEVLOG_GITHUB_WEBHOOK_SECRET` |

See [configuration](operations.md#configuration) and [GitHub setup](github-app.md#server-configuration-for-a-future-authorized-rollout) for conditions. No live App is needed.

### Manual smoke checklist

- [ ] Health returns 200. Sign in, refresh a direct issue URL and check Live in two profiles. Confirm unauthenticated requests are rejected.
- [ ] Invite a Member and Viewer. Verify edit restrictions, assignment, review, cross-tab unread counts and removal of access.
- [ ] Delay a successful save, go Back and reopen. Verify one issue and alert. Interrupt an edit and explicitly resolve a competing change.
- [ ] Preview the fictional Jira sample. Close a completed sprint without carryover and check the report after reopening a card.
- [ ] Inspect keyboard focus, mobile layout, zoom and a screen reader. Exercise local provider downtime. Restore a new checkpoint and compare the saved work.

### Rollback and limits

On a failed check, halt the rollout, drain writers, preserve the current verified backup and keep its matching reader. Before new writes, switch back to a tested matching application and database pair. After writes, prefer a forward fix or reconcile changes on a fresh copy before switching. An image rollback cannot reverse data changes. An older writer can omit Inbox and history. [Full procedure](operations.md#milestone-6-rollout-and-recovery)

Drafts clear on reload and sign-out. Offline access changes become visible on reconnect. Snapshots are periodic and capped at 8 MiB before compression. A same-cluster copy shares the cluster’s failure risk. [Large sprint report latency and deep-page costs](pilot-results.md#integrated-performance-rehearsal) remain workload dependent. Physical devices, manual assistive technology, human onboarding time, real provider authorization, production performance and live recovery are unverified.
