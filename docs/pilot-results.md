# DevLog · Pilot rehearsal

27 December 2026 • Development branch • Fictional local accounts only

[First project](inbox.md) · [Today and measurements](today.md) · [Keyboard and recovery](productivity.md) · [Five-team observation guide](pilot-guide.md) · [Restore and rollback](operations.md#milestone-6-rollout-and-recovery)

## What a person can try

1. Start on the [welcome screen](inbox/welcome.png) or [phone layout](inbox/welcome-mobile.png). Pick a new board or a private sample. [Sprint planning](inbox/sprint-choice-mobile.png) is optional. Open **Team** to accept an invitation.
2. As owner, invite another local account. From **Today**, press C. Select a project and enter a title. Expand Details and choose an assignee. [Quick creation on mobile](productivity/quick-mobile.png) shows the draft controls.
3. Switch to that member's browser. Compare [Today](handoff/today-focus-desktop.png) with [Inbox](inbox/inbox.png). The first shows outstanding work, the second records personal notifications. Follow a comment link. Mark the group read in another tab. Try [preferences](inbox/inbox-settings.png).
4. Request a review and have the member approve the current version. Turn off connectivity in the test browser, edit the title and try to save. Reconnect and reopen the editor. Change the same title in the owner window. Review [the two competing values](productivity/conflict.png) before choosing which to save.
5. Open Planning, put the issue into a sprint, start it and finish the issue. [Close the sprint](planning/zero-carryover.png) and reload the report. Removing the member from Team should remove their project data from connected tabs. Repeat the [recovery procedure](operations.md#milestone-6-rollout-and-recovery) on an isolated copy.
6. Try the [dark command palette](productivity/commands-dark.png), [mobile navigation](productivity/sidebar-mobile.png), [blocked work on a phone](handoff/today-focus-mobile.png) and [mobile Inbox](inbox/inbox-mobile.png). Use the [GitHub reconciliation walkthrough](engineering.md) with the local provider.

## Automated task timings

These are elapsed times from scripted Chromium runs. The scripts drive controls immediately, with no human reading, consideration, typing or coordination time. One pass can verify an outcome. It cannot establish a three-minute human onboarding target, satisfaction, help requests or adoption.

| Task and exact stopping point | Observed time | Fixture |
| --- | ---: | --- |
| Open registration through a saved issue on the board | 3.055 s, including 0.992 s after sign-in | onboarding-inbox |
| Fill the first title through confirmed creation | 0.311 s | onboarding-inbox |
| Open quick creation from Today, assign and receive the saved issue | 0.593 s | pilot |
| Navigate to Today until the assigned title is visible | 0.523 s | pilot |
| Select a reviewer until the request increases the other tab's count | 0.668 s | pilot |
| Open review and approve until the requester sees the decision | 3.044 s | pilot |
| Navigate to Today until the blocking issue link and assignee are verified | 3.013 s | relations |
| Complete a one-issue sprint through the historical report | 1.463 s | pilot |
| Upload the sample through the receipt, including preview, width and zoom checks | 3.365 s | transfer |

The full pilot used the real registration and project APIs to set up three new accounts and a project. The UI exercised Member and Viewer invitations and acceptance, global creation, assignment, two-tab counts of 1, 2, 3 then 0, mention, review, interrupted edit, draft recovery, explicit resolution of conflicting titles, planning and revocation. The refreshed report showed one committed, one delivered and zero carried. The encrypted restore into a new database retained the exact title, approved round, closed sprint, finish category, null destination, owner and viewer membership, and the owner's receipt. The removed member had no project notices. Separate cases cover the registration UI and migration from the fictional Orbit CSV.

The software cases inject errors on purpose. The pilot's failed offline save and the conflicting edit required explicit recovery. A first test attempt selected an Assignee control by the wrong locator and was corrected to use its accessible role. There were no participant sessions. Leave real error and help counts blank until observation.

## What the checks cover

| Surface | Checked directly | Open verification |
| --- | --- | --- |
| Login, dashboard, projects, Team and import | First use, join, viewer limits, sample deletion, checklist, import and rollback | Real onboarding comprehension |
| Board, My issues and drawer | Searching, filtering, paging, keyboard movement, concurrent edits, review, lost response, deletion | Physical touchscreen use |
| Today, Inbox and commands | Focus return, browser history, cross-tab changes, deep links, mute settings and revocation | Manual assistive-technology sessions |
| Planning, reports and releases | Mobile lanes, deadlines, historic facts, blockers, releases, zero carryover | Production-scale latency and concurrent team behavior |
| GitHub | Local provider, evidence ordering, stale information, owner refresh and limits | Real installation and provider policies |

Axe-core 4.14.1 reported zero violations across 18 captured states on this local pass. Six cover onboarding and Inbox, two cover Today, four cover commands, drafts and navigation, and six cover GitHub and issue development. Separate browser checks cover keyboard commands, focus, narrow screens, high zoom, conflict recovery and access loss. Screenshots were visually inspected. This is not WCAG certification. Real keyboard-only task observation, screen readers, physical devices and other browser engines remain untested.

A follow-up pass covered Dashboard, Projects, Team, Today, My issues, Inbox, imports, board, issue details, planning and engineering at 320 CSS pixels and at 1440 pixels with 200% CSS content zoom. After fixing 22 pixels of horizontal overflow on Dashboard, all 22 checks passed the selected WCAG A and AA rules with no page or open-dialog overflow. These checks supplement the 18 states above. CSS magnification exercises a wide viewport with less usable space. It does not simulate every browser zoom or text setting.

## Integrated performance rehearsal

Local Node 24, MongoDB 8.0.12 disposable replica sets, loopback HTTP and headless Chromium. Measurements below use fresh fixtures sequentially on the same shared runner. The 20-sample series exclude one warm-up. Percentiles use the nearest rank, with the middle pair averaged for the engineering test's median. Bytes are decoded JSON sizes unless otherwise stated. The engineering fixture uses a loopback provider.

| Workload | p50 ms | p95 ms | Response bytes |
| --- | ---: | ---: | ---: |
| Inbox first page, 25,000 unread across four projects | 41.9 | 47.4 | 5,786 |
| Inbox page 1,201 | 44.5 | 55.8 | 5,786 |
| Unread counter | 34.5 | 43.4 | 16 |
| Issue development panel, 1,000 PRs and 25,000 deliveries | 22.5 | 54.6 | 5,206 maximum |
| Engineering history page 1 | 30.9 | 53.2 | 5,388 maximum |
| Signed CI event to worker commit | 37.8 | 44.9 | No JSON measured |
| Sprint summary, 1,000 issues and 50,000 changes | 499 | 1,149 | 23,850 |

The deep Inbox query started at a server-signed key after record 24,000. MongoDB examined 21 keys and 21 documents for 20 records and lookahead. The exact count still examined 25,001 index keys and zero documents. The server groups no unbounded history in memory. The first implementation measured 48.9/59.1 ms on page one and 56.3/92.6 ms on the deep page. Under simultaneous regression tests deep-page p95 reached 486.2 ms. These runs have different contention and do not establish a speedup. A single throttled deep navigation at 150 ms latency, 200,000 bytes/s down and 90,000 up took 2,986 ms, with 583 ms from the page response to two animation frames after the rows appeared. Encoded document and resources totaled 225,901 bytes. Chromium retained 3.8 MiB of JS heap after collection. The Node runner's RSS went from 368.4 to 378.4 MiB.

The sprint rehearsal used 52,000 immutable facts including the initial and final snapshots. The response included 20 of 1,000 issue rows and no embedded event history. The test traversed history independently and verified 600 completions and 400 carried. One navigation took 1,635 ms with 80 ms from response to rendered rows. The encoded response was 1,956 bytes. Chromium retained 4.2 MiB. Sampled Node heap peaked at 243 MiB and RSS at 472.9 MiB, including the test harness. The slowest of 20 API requests took 1,882 ms. This remains a latency risk for large reports.

### Today under ten simultaneous readers

The [controlled Today comparison](today.md#local-measurements) uses the same assignment fixture on both sides of the optimization. First-page p95 changed from 457.8 to 209.1 ms. Page 41 median rose from 173.3 to 202.8 ms, first-page bytes rose by 374 and browser rendering regressed on that run.

A separate integrated repeat with 10,000 issues across four projects measured 138.2/161.7 ms p50/p95 on 50 first-page HTTP requests, 44,303 bytes and 155.5/187.3 ms on 20 serial reads of page 41. The assignment plan examined 1,002 keys and 1,001 issues but joined only 32 activity records. Tied priorities may still require all matching records. Five warm Chromium loads per profile produced the following results. Each p95 here is the maximum of five samples.

| Profile | Navigation p50 / p95 ms | After-response render p50 / p95 ms | Retained JS heap p50 / p95 MiB |
| --- | ---: | ---: | ---: |
| Local | 305.2 / 357.5 | 66.0 / 83.9 | 5.2 / 5.2 |
| 200 ms latency, 500,000 bytes/s down | 1,423 / 1,505.4 | 60.2 / 117.3 | 5.2 / 5.3 |

### Repeat the checks

Follow the [local setup](handoff.md#replay-the-flow-locally) and [operations guide](operations.md). Use only a disposable Redis instance. Keep live App credentials and real database URIs out of the environment. For local accessibility checks set the four paths to the same trusted axe-core 4.14.1 script before invoking the browser suite. Standard CI does not need this optional local script.

```sh
cd devlog
npm run build
npm --prefix client run lint
cd server
export TEST_REDIS_URL=redis://127.0.0.1:6379/3
node --test --test-concurrency=2 test/*.test.js
# Separate job with Database Tools and a fresh test Redis.
TEST_REDIS_URL=redis://127.0.0.1:6379/4 TEST_BACKUP=1 node --test test/backup.test.js
export M6_AXE_PATH=/absolute/path/to/axe.min.js
export TODAY_AXE_PATH="$M6_AXE_PATH" ENGINEERING_AXE_PATH="$M6_AXE_PATH" PILOT_AXE_PATH="$M6_AXE_PATH"
npm run e2e -- --workers=2
# Repeat the Dashboard regression and add the optional 22-screen audit.
REFLOW_AXE_PATH="$M6_AXE_PATH" npm run e2e -- e2e/reflow.spec.js --workers=1
bash ../ops/test-release.sh
node --test test/engineering-load.test.js
TODAY_TIMINGS=1 PILOT_LOAD=1 npm run e2e -- e2e/inbox-load.spec.js e2e/sprint-turnover.spec.js e2e/today-load.spec.js --workers=1
```

For a shorter walkthrough run `npm run e2e -- e2e/pilot.spec.js --workers=1`. The harness creates fictional accounts, mounts the production client on loopback and uses isolated databases. The setup and timing tests do not send invitations outside the app or contact real teams.
