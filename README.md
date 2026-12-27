# DevLog

A project board for engineering teams. Start with four columns, tailor a workflow, link issues and resolve reviews. Board and list views use the same data. The separate My issues view follows the signed-in person across projects.

## Start a project and find your work

Follow the [first-project walkthrough](docs/inbox.md) to create a board, accept an invitation or try fictional data. [Today](docs/today.md) prioritizes work and reviews. [Inbox](docs/inbox.md#work-through-notifications) holds read and unread notifications. Use [Ctrl/Cmd K](docs/productivity.md) to find an issue, open a saved view or make a confirmed change. The [pilot guide](docs/pilot-guide.md) includes tasks and a blank observation form. See [the simulated results](docs/pilot-results.md) for measured timings, limitations and verification instructions.

## Review work across time zones

Open an issue, choose a teammate and select **Request review**. The reviewer can open **Today**, read new activity and respond to the current issue version. Marking an update seen leaves the request open. **Prepare handoff** creates an editable, linked project summary to preview and copy. The original board remains the default unless you choose **Start here on this device** in Today.

[90-second local walkthrough and pilot script](docs/handoff.md) · [Implementation progress](docs/implementation-progress.md) · [Recovery and rollback](docs/operations.md#review-and-activity-storage)

## Rehearse a Jira transfer

Open **Projects → Preview Jira CSV** as an owner. Try the [fictional Orbit sample](devlog/server/samples/jira.csv) using `orbit.example.test`. Review fields, people, workflow, the proposed board and downloadable exceptions before confirming. A completed transfer creates a private project. Repeat uploads compare existing work. Owners can download JSON or CSV and roll back untouched issues.

[Walkthrough, screenshots, compatibility and benchmarks](docs/transfer.md) · [Recovery and capacity limits](docs/operations.md#jira-transfer-storage-and-recovery)

## Plan a sprint or a release

Kanban stays on by default. A project owner can open **Planning → Enable sprints** to order a backlog, estimate work and set a team capacity. Use **Reports** to trace commitment, delivery and carryover back to individual issues. **Releases** works independently of sprints. A release shows the current scope, blockers, target date and linked draft notes.

[Planning guide](docs/planning.md) · [Metric definitions](docs/delivery.md) · [Release milestones](docs/releases.md) · [Migration and rollback](docs/operations.md#sprint-and-release-storage)

![Closed sprint with eight commitments and two items carried over](docs/planning/report.png)

## Connect GitHub when useful

Open **GitHub** on a regular project board to manage its repository. The **Development** section in an issue shows authorized pull requests, reviews and checks. Automation starts disabled. Preview each workflow change before enabling it. A deployment requires independent evidence. DevLog runs without GitHub credentials.

[User guide](docs/engineering.md) · [Server setup](docs/github-app.md) · [Events and benchmarks](docs/engineering-engine.md) · [Recovery](docs/operations.md#github-integration-and-recovery)

## Working with a team

Start empty or try a removable private sample. Press **C** and enter a title. Expand **Details** for type, status, assignment, labels, priority and deadline. Use **Ctrl/Cmd K** to find work or run a command. Use **/** for the current board. Pin a personal view or save a filter for the project and copy its link. Everyone opening that link still needs access.

Owners can open **Workflow** to rename, reorder or add columns, set work limits and define labels. Link parent and child issues or identify blockers in the drawer. Select up to 50 issues to preview assignment, label or status changes. Explicit comment mentions appear in Today, with a per-project mute option.

[Teamwork guide, local measurements and verification](docs/teamwork.md) · [Upgrade and rollback](docs/operations.md#teamwork-storage-and-recovery)

![A fictional DevLog project with 10,000 issues and all four columns visible](docs/teamwork/board-desktop.png)

[Design decisions and delivery checklist](docs/review.md) · [Setup, migration and operations](docs/operations.md)

## Run the disposable demo

Use Node.js 24 and npm. Start in the repository root.

```sh
cd devlog
npm run install:all
npm run demo
```

Open http://127.0.0.1:3000. The demo binds to IPv4 loopback. It uses a separate client build in `client/dist-demo`. The first start downloads MongoDB 8.0.12 for a temporary single-node replica set. If MongoDB is already installed, export `MONGOMS_SYSTEM_BINARY` with its absolute executable path. The sample accounts, projects and activity disappear when the process stops. Run this on a trusted development machine. Anyone who can connect can act as the demo project owner. The standard client build and production server exclude demo access. For an interview over HTTPS, use the [single-origin setup](docs/operations.md#one-origin-for-an-interview).

## Test

From the devlog directory, with dependencies installed, run the following commands.

```sh
npm --prefix client run lint
npm run build
npm test
cd server
npx playwright install chromium
npm run e2e
```

To use an existing Chromium installation, set `CHROMIUM_PATH` instead of downloading the browser. Tests create their own temporary MongoDB databases. Set `TEST_REDIS_URL` to an isolated Redis instance to exercise cross-server events and shared limits. Use a fresh Redis database for each test run. To include the queued backup and restore test, also set `TEST_BACKUP=1` and install MongoDB Database Tools on PATH. GitHub Actions runs this in a separate job with its own Redis service. The local Redis disconnection test uses a TCP proxy with a `redis://` test URL.

## How work is shared

- A project creator owns the project and can edit its details, manage membership and delete issues. Only the creator can delete the project. On Dashboard or Projects, use the trash button beside the pencil or open the pencil beside the board title and choose Delete project. Confirmation permanently removes the project, its issues, comments, reviews and activity for all members. Members can read, create, comment, edit, assign and move issues. Only owners can look up one existing account by full email and invite it as Member or Viewer. The recipient accepts or declines inside DevLog. Viewers can read and manage their own views, read position and mutes. Member lists show names and avatars.
- HTTP saves changes. MongoDB transactions serialize changes to a project with its revision. A normal move checks its neighbors and changes one rank. A small local rebalance handles exhausted gaps. A stale move returns a conflict and the client reloads current order. Issue and project editors patch changed fields and ask the user to resolve competing edits. Deletion checks the version from confirmation time.
- Socket.IO sends refresh signals to authenticated members. The server decides which rooms a connection joins. The client reconciles on connection, focus and successful writes. Live requires an open connection and synchronized active queries. Lost updates, reconnects and failed reads trigger fresh snapshots. Saving works over HTTP without a socket.
- The dashboard summarizes current status. A comment on a completed issue does not change completion counts. The board and My issues use cursor pagination. The server sorts before paging and counts all matches. In unfiltered manual order, drag between visible neighbors. Load more cards to place one at an uncertain page boundary or use the status selector to append. A changed project revision invalidates the cursor.
- New passwords use Argon2id. Successful legacy bcrypt sign-in upgrades the hash. An eight-hour HttpOnly session cookie is shared across tabs. Sign out everywhere invalidates the user's sessions.

## Try a workflow

1. On DevLog Platform, press **C**, enter a title, expand **Details**, assign it to Alex and choose a date.
2. Press **/** to find its ID. Open it, leave a comment and copy its link. Clear the search.
3. Focus the card, press **Space**, move with the arrow keys and press **Space** again. Reload to verify the move. The drawer also offers a status selector.
4. Check My issues and the dashboard. Switch to a narrow screen and use List to scan issues across columns.

Stack — React 19, Vite, Express 5, MongoDB, Mongoose and Socket.IO. Redis is optional on a single web server. Use Redis for distributed rate limits, caching, cross-instance notifications and the backup worker.
