# DevLog redesign review

This is the original redesign record. Its immediate invitations, two-role policy, embedded discussions and draft dismissal behavior describe that earlier build. See [current onboarding and Inbox](inbox.md) and [draft recovery](productivity.md) for the release behavior. For the subsequent permission model, ordering, discussion storage and measurements, see the [teamwork guide](teamwork.md) and [current progress](implementation-progress.md).

The starting point was master at `2eac10a9995e5d71998ebdcdb266f0075f6454b1`. The main thing a team needs to do is open a project, find a task and move it without losing the change. I made the most recently created accessible project the default destination. New accounts start on the empty dashboard.

## What changed

The original board could create issues. Other pages had disconnected controls or callbacks that closed without saving. The old dashboard and My issues downloaded every project's issues separately. Dragging could store duplicate ranks, issue numbers depended on the current document count, and several detail routes and live rooms lacked membership checks. The sign-in screen exposed a global role choice, while the README described a different session design.

The new interface uses one project form and one issue form. It separates the project title and team from issue controls. One prominent New issue button works from every screen. The drawer holds the description, editable fields and discussion. A member can use the status selector without dragging. Search matches title, issue number or label. Filter by assignee or priority, or change to List when comparing many titles. The project star pins it in this browser's sidebar. Invite looks up one existing account by exact email and adds the account immediately. Only the owner can perform this lookup. No email is sent.

## Five GitHub references ranked for this project

This ranking reflects how directly the repository helped with DevLog. It is independent of GitHub star counts. The references informed design decisions. Their installers and agent configurations are not dependencies of this project.

| Rank | Reference | Decision |
| --- | --- | --- |
| 1 | [Interface Design](https://github.com/dammyjay93/interface-design) | Keep layout, depth and action hierarchy consistent across the board, team directory and forms. |
| 2 | [Impeccable](https://github.com/pbakaus/impeccable) | Remove dead controls and repeated card frames, then audit contrast and spacing on the actual app. |
| 3 | [Anti-Slop Design](https://github.com/Ferousco-dev/anti-slop-design) | Give DevLog a distinct mark and illustrated project header. Use the existing violet identity for one primary action and active navigation. |
| 4 | [Taste Skill](https://github.com/Leonxlnx/taste-skill) | Compare realistic populated layouts at laptop and phone widths. Use plain task names, deadlines and owner photos. |
| 5 | [Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines) | Make focus visible, preserve failed drafts, give drawers URLs, and respect reduced motion. |

## Visual iterations

1. The compact experiment used 14 px Jakarta card titles, pill buttons and a filled active tab. Removing the illustrated area let more cards fit above the fold. It also removed team context and the invite shortcut.
2. The selected design uses an original mountain panorama with the team and invite control in the left foreground. Plus Jakarta Sans sets project headings, Geist sets the issue titles and controls, and Geist Mono aligns issue IDs. The primary button has an 8 px radius, a clear edge and a keyboard hint. An underline distinguishes the selected view. Dark mode keeps the same structure.
3. A Chromium scan found a 4.4:1 contrast ratio for some secondary text. Darkening the light-theme token to #696E80 addressed it. The 375 px dashboard search moved to a full row. The board scrolls horizontally within its own region and the drawer fits the screen. Keyboard testing also exposed and resolved a Space-key conflict during drops.

[Desktop board](board.png) · [Dark theme](dark.png) · [Mobile board](mobile.png) · [Issue drawer](drawer.png) · [Compact experiment](compact.png)

## Data model and consistency

| Collection | Relationship and indexes |
| --- | --- |
| Users | Unique normalized email, hidden password hash and a session version. The account owner sees their own email. Rosters and lookup results expose only ID, name and avatar. |
| Projects | `createdBy` references the Owner. The indexed `members` array includes the owner and all Members. A revision advances with each project, issue or membership write. |
| Issues | One project, reporter and optional assignee reference users or projects by ID. Comments are embedded and reference their authors. Unique `issueId`, plus compound indexes for project/status/order, project/ID and assignee/project/ID. |
| Sequences and receipts | A shared DL counter allocates issue numbers inside the transaction. Receipts use the user and request UUID as their unique key. They hold a request digest and resource ID with a 24-hour TTL. MongoDB expires entries asynchronously. |

Project membership is checked in Express for reads, writes and member discovery. The two roles come from project data. Removing a member unassigns their issues in the same transaction. An owner cannot remove themselves. Only the creator can delete an issue or the entire project. The trash button and the Delete project action in the editor are visible to that person. The server checks the stored creator ID against the signed-in account even when a caller bypasses the UI. Invited members receive HTTP 403 and outsiders receive 404.

Each mutation uses a snapshot transaction with majority write concern. It checks access, updates the affected records and increments the project revision together. Stale versions return HTTP 409. Issue updates and deletion check `__v`. The confirmation captures this value when it opens. Reorder, project edits and project deletion check `expectedRevision`. The delete dialog shows the project name and issue count. A change to the project while the dialog is open requires another review. `DELETE /api/projects/:id` deletes the project and all associated issues, including embedded comments, in a single transaction. After commit, all connected project members receive a revocation event that removes the project from their views. A successful request with an idempotency key can be retried without repeating its effects. Resource reads still check current access. A successful delete retry returns an empty acknowledgement.

An editor records the original value when a field is first changed, keeps the draft in memory and follows remote changes to other fields. Save submits a patch with the latest version. A competing field shows both values and requires a choice. A newer edit after choosing Keep mine can trigger another conflict. A failed save leaves the draft in the open form. Closing the form, reloading, signing out or losing access discards it.

### Reading a board

The dashboard reads membership, project revisions and aggregate counts from one snapshot. A short Redis cache is keyed by viewer and the project revision list. Detail and list queries also use snapshots. Issue pages are sorted before the limit. Manual order uses column and rank, priority runs from critical to low, due dates sort ascending with empty dates last, and newest uses creation time. Every sort breaks ties by document ID. The cursor includes the last sort values and a fingerprint of viewer, scope, filters and revisions. A changed snapshot requires a refresh. Column counts cover all matching issues. Dragging requires unfiltered, complete manual order.

This favors small and medium boards. Computed sort keys, aggregate counts and escaped substring searches may scan the matching set. Large projects also increase the cost of embedded comments, roster loading, lane renumbering and broad invalidations. Measure these workloads before increasing team size.

### Reconnecting and privacy

The API authenticates a signed HttpOnly cookie against the current user session version. Socket.IO joins only that user's personal room. Changes publish IDs and revisions after commit. Older notices are ignored, gaps invalidate old pages and the client rejects responses below the latest known revision. Revocation removes the affected project and cached detail, resets My issues and closes dependent forms. No browser can receive revocation while fully offline. A connected client reconciles against authorized data after reconnect.

Connecting, Syncing, Live, Reconnecting and Offline distinguish transport state from data freshness. The Live indicator requires successful, idle active queries with matching revisions. Failed reads and disconnected sockets trigger retries about every four seconds while the browser is online and idle. A quiet connected client also refreshes about every 30 seconds. Timers may be throttled in background tabs. HTTP mutations work without WebSockets. This does not provide offline writes.

## Engineering checklist

“Implemented” means code exists in the branch. “Configured” identifies infrastructure that still needs a target environment. The [runbook](operations.md) explains deployment, dependencies and recovery.

| # | Request | Implementation and limits |
| --- | --- | --- |
| 1 | Redis caching | Optional 45-second summary cache. Membership is checked before reading the revision-based key. |
| 2 | Debounce | 230 ms search delay. Query changes pass cancellation signals to Axios. |
| 3 | Lazy images | Native lazy loading with reserved dimensions on avatar photos. The above-the-fold illustration loads immediately. |
| 4 | WebP | WebP avatars and project landscape. Vector icons stay sharp at any size. |
| 5 | Pagination | Cursor-based issue and My issues endpoints, default 60, maximum 100. Project navigation still loads the project list and member rosters together. |
| 6 | N+1 | One aggregation for dashboard counts, batched membership lookup and one paged My issues endpoint. |
| 7 | Brotli | Express negotiates Brotli for eligible responses above 768 bytes. Integration test verifies the header. |
| 8 | Loading | Skeletons for lists, boards and detail views. |
| 9 | Optimistic UI | Dragging updates immediately. Failed or stale moves reconcile against saved data. |
| 10 | Layout stability | Local fonts, sized avatars, reserved header space and skeletons. No field CLS claim. |
| 11 | Responsive layouts | Mobile navigation, scrollable board, list mode, responsive forms. Checked widths from 320 to 1440 px. |
| 12 | Empty states | First project, empty column, no assignments, no results and request errors have recovery actions. |
| 13 | Transitions | Short opacity and drawer transitions with reduced-motion handling. |
| 14 | Argon2id | 19 MiB memory, two iterations and one lane. Legacy bcrypt users upgrade on successful login. |
| 15 | Server secrets | The client uses relative URLs. Signing keys, database credentials and telemetry settings remain server-side. |
| 16 | RBAC | Owner/member checks for reads and writes. Removing a member unassigns issues and invalidates their view. |
| 17 | Injection prevention | The app has no SQL layer. Strict schemas, allowlisted updates, validated IDs and escaped search terms protect MongoDB queries. |
| 18 | Rate limiting | Login and registration, lookups and writes are limited. Redis shares limits across replicas. |
| 19 | Cookies | Host-only, HttpOnly, SameSite=Lax, Secure in production, plus origin checks, custom write header and sign-out revocation. |
| 20 | Horizontal scaling | Configured Kubernetes deployment and CPU autoscaling from 2 to 8 instances. Cross-process events tested locally. |
| 21 | Job queue | BullMQ schedules and retries database backups in a separate worker. |
| 22 | Stateless servers | Session version and idempotency receipts live in MongoDB. Redis handles shared cache, rate limits and event distribution. |
| 23 | Load balancing | Configured ClusterIP Service. Provide a TLS ingress with WebSocket support. |
| 24 | Circuit breaker | Three cache failures bypass cache calls for 15 seconds. The breaker applies only to the optional cache. |
| 25 | Idempotency | Issue and project mutations reuse a UUID on retries of an unchanged form. Payload mismatches fail. Receipts expire after 24 hours. |
| 26 | Automated backups | Scheduled worker, private gzip archive and isolated restore test. Configure real storage, retention and disaster recovery. |
| 27 | Structured logging | Pino logs method, route template, status and time without request bodies or cookies. |
| 28 | OpenTelemetry | OTLP export behind configuration, verified with a local receiver. |
| 29 | Timeouts | Browser, HTTP, MongoDB, Redis and dump deadlines. Ambiguous writes can be retried with the original key. |
| 30 | Integration tests | Node tests with a real temporary MongoDB replica set, Redis, two servers, Socket.IO and Chromium. |
| 31 | Automated rollbacks | Release script uses Kubernetes rollout status and the previous deployment revision. Tested with a mock kubectl. |
| 32 | p95 latency | Authenticated Prometheus histogram, five-minute p95 calculation and alert rule. Connect a scraper and notification routing before release. |

## Evidence and limits

Tests used a disposable MongoDB 8.0.12 replica set, Redis 7.4.2, Node.js 24.22.3 and headless Chromium 156 on Linux. The user and project names shown are sample data. The original accounts, production database and existing deployment were not used.

The server tests cover configuration, a local OTLP receiver, optimistic concurrency, duplicate requests, global sorting across 65 issues, session revocation, Redis recovery and cross-server notifications. A separate CI job runs the real database dump and restore. The Playwright suite covers five issue entry points, field conflicts, reconnect failures, out-of-order responses, three independent accounts, removal with open forms, direct links, logout and expiry, mobile navigation, keyboard drag and HTTP-only changes. A full axe scan identified skipped heading levels, unlabeled navigation landmarks and card names that omitted visible text. The column and drawer headings now follow the document hierarchy. Navigation groups have distinct names. Card names include their visible metadata. The checks cover the light board, dark board, open drawer and narrow issue editor. These targeted automated checks do not establish complete WCAG conformance.

An isolated serial run with one small project, tracing enabled and no Redis cache measured a local dashboard p95 of 109.6 ms across 30 requests. A concurrent run during builds and browser testing measured 1,217.9 ms. These machine-specific checks show variability and cannot predict production latency. The live cluster, ingress, autoscaling, production alert delivery and rollback under traffic remain unverified.

The [asset credits](../devlog/client/public/licenses/avatars.txt) and font licenses are bundled with the client.
