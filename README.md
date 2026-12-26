# DevLog

A project board for engineering teams. Plan issues in four columns, assign work, discuss a change and share a direct link. Board and list views use the same data. The separate My issues view follows the signed-in person across projects.

![DevLog project board with sample issues](docs/board.png)

[Design decisions and delivery checklist](docs/review.md) · [Setup, migration and operations](docs/operations.md)

## Run the disposable demo

Use Node.js 24 and npm. Start in the repository root.

```sh
cd devlog
npm run install:all
npm run demo
```

Open http://localhost:3000. The first start downloads MongoDB 8.0.12 for a temporary single-node replica set. If MongoDB is already installed, export `MONGOMS_SYSTEM_BINARY` with its absolute executable path. The sample accounts, projects and activity disappear when the process stops. Run this on a trusted development machine. Anyone who can connect can act as the demo project owner. The production entry point has no demo route.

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

To use an existing Chromium installation, set `CHROMIUM_PATH` instead of downloading the browser. Tests create their own temporary MongoDB databases. Set `TEST_REDIS_URL` to an isolated Redis instance to exercise cross-server events and shared limits. Use a fresh Redis database for each test run. To include the queued backup and restore test, set `TEST_BACKUP=1` and install MongoDB Database Tools on PATH.

## How work is shared

- A project creator owns the project and can edit its details, manage membership and delete issues. Members can read, create, comment, edit, assign and move issues. Invitations add existing accounts immediately.
- HTTP saves changes. MongoDB transactions serialize changes to a project with its revision. A move rewrites affected ranks, which suits small team boards. A stale move returns a conflict and the client reloads current order.
- Socket.IO sends refresh signals to authenticated members. The server decides which rooms a connection joins. The client reconciles on connection, focus and successful writes. When disconnected, it also polls.
- The dashboard summarizes current status. A comment on a completed issue does not change completion counts. The board and My issues use cursor pagination. Sorting applies to loaded issues. Load all pages to enable drag.
- New passwords use Argon2id. Successful legacy bcrypt sign-in upgrades the hash. An eight-hour HttpOnly session cookie is shared across tabs. Sign out everywhere invalidates the user's sessions.

## Try a workflow

1. On DevLog Platform, press **C**, create an issue, assign it to Alex and choose a date.
2. Press **/** to find its ID. Open it, leave a comment and copy its link. Clear the search.
3. Focus the card, press **Space**, move with the arrow keys and press **Space** again. Reload to verify the move. The drawer also offers a status selector.
4. Check My issues and the dashboard. Switch to a narrow screen and use List to scan issues across columns.

Stack — React 19, Vite, Express 5, MongoDB, Mongoose and Socket.IO. Redis is optional on a single web server. Use Redis for distributed rate limits, caching, cross-instance notifications and the backup worker.
