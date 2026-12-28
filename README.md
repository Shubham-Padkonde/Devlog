# DevLog

DevLog is an issue tracker for engineering teams working across shifts. A board shows what moved. **Today** shows who needs your review, which dependency blocks your work and what changed while you were away. **Prepare handoff** turns those changes into an editable update with links back to the issues.

[Run the demo](#run-the-disposable-demo) · [Five-minute interview walkthrough](docs/interview-walkthrough.md) · [Release readiness and test results](docs/release-readiness.md) · [Implementation history](docs/implementation-progress.md)

| Desktop · Today | Mobile · Inbox |
| --- | --- |
| [<img src="docs/handoff/today-focus-desktop.png" width="680" alt="Today with a review request, overdue work, a blocker and a sprint deadline">](docs/handoff/today-focus-desktop.png) | [<img src="docs/inbox/inbox-mobile.png" width="220" alt="Phone showing grouped assignments, a mention and a review request in dark mode">](docs/inbox/inbox-mobile.png) |

[10,000-issue test board](docs/teamwork/board-desktop.png) · [Closed sprint report](docs/planning/report.png) · [Mobile issue creation](docs/productivity/quick-mobile.png)

## What to try

- **Review across time zones.** Reading an [Inbox](docs/inbox.md#work-through-notifications) update leaves the request open in [Today](docs/today.md). Each decision records the content version reviewed. [Replay a handoff](docs/handoff.md).
- **Start with Kanban.** [Create or join a project](docs/inbox.md), customize columns, link blockers and save views. [Project permissions](docs/teamwork.md) apply to shared links.
- **Plan when needed.** [Sprint reports](docs/delivery.md) preserve commitment, scope changes, delivery and carryover even after reopening issues. [Releases](docs/releases.md) also work without [sprints](docs/planning.md).
- **Rehearse Jira migration.** Open **Projects → Preview Jira CSV** with the [sample](devlog/server/samples/jira.csv) and `orbit.example.test`. Inspect mappings and exceptions before confirming. [Rollback preserves later edits](docs/transfer.md).
- **Optionally connect GitHub.** See authorized PRs, reviews and CI. Owners preview and enable [automation rules](docs/engineering.md). Deployments require independent evidence.

## Run the disposable demo

Use Node.js 24 and npm. Start at the repository root.

```sh
cd devlog
npm run install:all
npm run demo
```

Open [127.0.0.1:3000](http://127.0.0.1:3000). A fresh browser signs in as Alex Morgan. After signing out, choose **Open demo workspace** to return.

Once the **DevLog Platform** board loads, press **C**, enter a title, expand **Details**, assign the issue to Alex Morgan and save. Find it in **Today**. Back on the board, focus the card and use **Space**, the arrow keys and **Space** to move it. Reload to check persistence. Press **Ctrl/Cmd K** for [search and commands](docs/productivity.md).

Keep the demo on loopback. Anyone who can reach it can act as the demo owner. It builds a separate client and downloads MongoDB 8.0.12 on first use for a temporary single-node replica set. Set `MONGOMS_SYSTEM_BINARY` to an existing compatible `mongod` executable to skip the download. Stop with **Ctrl+C** to discard the database. The standard build excludes demo access.

## Architecture

```mermaid
flowchart TD
  UI["React 19 · Vite · TanStack Query"] -->|HTTP| API["Node.js 24 · Express 5"]
  API -->|Socket.IO refresh signals| UI
  API -->|Mongoose transactions| DB[(MongoDB replica set)]
  API -->|Wakes| Jobs["Import and GitHub workers"]
  Jobs -->|Commit results| DB
  API <-->|Optional shared limits and events| Cache[(Redis)]
```

- **Access.** Argon2id protects new passwords. An eight-hour HttpOnly cookie identifies the session. Express checks project membership and role. Only owners can delete a project and its history.
- **Writes.** A [transaction](devlog/server/services/write.js) commits an issue change, activity, eligible alerts and retry receipt together. Version checks reject stale edits. Retrying a submission reuses its key.
- **Synchronization.** Clients fetch authorized state after commit and reconnect. HTTP saves work during socket outages. Multiple web replicas and the separate BullMQ backup worker require Redis.

## Local development

Use a dedicated MongoDB replica set. From `devlog/`, run `npm run install:all` once and copy `server/.env.example` to `server/.env` for a fresh setup. Set `MONGO_URI` to the named development database, generate a private `JWT_SECRET` of at least 32 characters and keep `CLIENT_URL=http://localhost:5173`.

Run `npm run dev:server` and `npm run dev:client` in separate terminals from `devlog/`. Open [localhost:5173](http://localhost:5173) and register a fictional account. Vite forwards API and socket traffic to port 5000. See [single-origin setup](docs/operations.md#one-origin-for-an-interview) for serving the built app from Express.

## Test

Run these checks from `devlog/` with development dependencies installed.

```sh
npm --prefix client run lint
npm run build
npm test
bash ops/test-release.sh
cd server
npx playwright install chromium
npm run e2e
```

Tests use temporary MongoDB databases. Set `CHROMIUM_PATH` for an existing browser. The rollout test uses a mock Kubernetes client. For cross-server and disconnection tests, set `TEST_REDIS_URL` to a fresh, isolated `redis://` instance before `npm test`. The [separate archive job](.github/workflows/ci.yml) runs `TEST_BACKUP=1 node --test test/backup.test.js` from `devlog/server/` with its own test Redis and MongoDB Database Tools on PATH.

## Performance and limits

In a [controlled local comparison](docs/today.md#local-measurements) with 10,000 fictional issues, four projects and ten concurrent readers, Today’s first-page API p95 fell from 458 to 209 ms across 50 reads. Ranking by urgency first reduced activity lookups from 1,001 to 32. Page 41 median rose from 173 to 203 ms and the browser rendered more slowly in that run. [Test conditions and additional workloads](docs/pilot-results.md) include a 50,000-change sprint with a 1,149 ms summary p95.

Drafts live in the signed-in tab and disappear on reload. Offline clients learn about revoked access on reconnect. The small encrypted snapshot path is capped at 8 MiB before compression. Portable exports can contain names and Jira identifiers. They omit credentials and access settings. Human onboarding times, assistive technology, production latency and live GitHub behavior still need validation.

## Engineering references

[Design review](docs/review.md) · [Pilot guide and feedback form](docs/pilot-guide.md) · [GitHub App setup](docs/github-app.md) · [Event processing](docs/engineering-engine.md) · [Operations and rollback](docs/operations.md)

[Review history storage](docs/operations.md#review-and-activity-storage) · [Teamwork](docs/operations.md#teamwork-storage-and-recovery) · [Jira recovery limits](docs/operations.md#jira-transfer-storage-and-recovery) · [Planning](docs/operations.md#sprint-and-release-storage) · [GitHub recovery](docs/operations.md#github-integration-and-recovery)
