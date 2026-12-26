# DevLog redesign review

The starting point was master at `2eac10a9995e5d71998ebdcdb266f0075f6454b1`. The main thing a team needs to do is open a project, find a task and move it without losing the change. I made the most recently created accessible project the default destination. New accounts start on the empty dashboard.

## What changed

The original board could create issues. Other pages had disconnected controls or callbacks that closed without saving. The old dashboard and My issues downloaded every project's issues separately. Dragging could store duplicate ranks, issue numbers depended on the current document count, and several detail routes and live rooms lacked membership checks. The sign-in screen exposed a global role choice, while the README described a different session design.

The new interface uses one project form and one issue form. It separates the project title and team from issue controls. One prominent New issue button works from every screen. The drawer holds the description, editable fields and discussion. A member can use the status selector without dragging. Search matches title, issue number or label. Filter by assignee or priority, or change to List when comparing many titles. The project star pins it in this browser's sidebar. Invite adds an existing DevLog account, without sending email.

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

The server suite exercised ten scenarios, including a real dump and restore, a local OTLP receiver, concurrent issue creation, session revocation and cross-server notifications. The four Playwright workflows cover the five issue entry points, failed-save recovery, two-browser drag and reconnect, mobile navigation and editing, and creating and deleting an issue with sockets unavailable. The light board, dark board and open drawer were checked with axe. These targeted automated checks do not establish complete WCAG conformance.

An isolated serial run with one small project, tracing enabled and no Redis cache measured a local dashboard p95 of 109.6 ms across 30 requests. A concurrent run during builds and browser testing measured 1,217.9 ms. These machine-specific checks show variability and cannot predict production latency. The live cluster, ingress, autoscaling, production alert delivery and rollback under traffic remain unverified.

The [asset credits](../devlog/client/public/licenses/avatars.txt) and font licenses are bundled with the client.
