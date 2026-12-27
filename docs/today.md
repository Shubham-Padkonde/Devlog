# Find your work in Today

Open **Today** and select **Start here on this device** to return here on sign-in. Choose a project and focus to narrow **Waiting on you**. A filter applies to the whole queue before pagination, including work beyond the first 20 rows. The two selections are in the URL. Open a card and use Escape, Close or Back to return to your place.

[Desktop queue](handoff/today-focus-desktop.png) · [Blocked work and recent activity on a phone](handoff/today-focus-mobile.png) · [Review and handoff walkthrough](handoff.md)

| Focus | What appears |
| --- | --- |
| All waiting work | Open review requests first. Then overdue assignments, blocked assignments, work due over the next seven UTC dates in date order, other active sprint work and remaining assignments. Within a group the latest recorded change wins, with the issue key breaking ties. |
| Needs attention | Open reviews plus assigned work that is overdue, blocked or due within seven days. |
| Assigned to me | Unfinished assignments. An open review on the same issue appears once, with both reasons. |
| Review requests | Only open requests for your decision. An issue can still need a review after moving to Done. |
| Overdue and Due in 7 days | Overdue means a date before today. The seven-day window includes today through six days ahead. Both use UTC like reminders. Missing dates stay out of these filters. |
| Blocked | Your unfinished issues with an active blocker. Follow the named blocking issue to see the source. |
| In active sprints | Your open work in a started sprint. The sprint link opens planning with that sprint selected. |

The queue describes current responsibilities. **Inbox** records notifications. Marking notifications read does not remove a review request. **Since you left** has a separate per-project read position. **Mark shown as seen** moves that position through the last visible event. **Mentions** links to the relevant comments. These sections remain available across all your projects when you narrow the waiting queue.

**Recently viewed** shows up to six issues opened in the signed-in tab. Only the viewer, project and issue IDs are remembered in memory. Every Today load resolves current titles and membership again. A deleted issue or inaccessible project disappears on refresh. Sign-out or a reload clears the in-memory list. An offline device learns about a permission change when it can reach the service again.

## What changed

The previous queue already combined assignments and pending reviews and restored focus using issue identities. This update keeps those paths and the handoff and mention workflows. It adds assignment priority groups, filters, sprint and deadline context and recent issue links.

The server reads projects, active sprints, waiting work and recent links in one MongoDB snapshot. The signed continuation binds the viewer, scope, selected filters, UTC date and project revisions. A changed scope requires a fresh first page. Existing clients can still call `GET /api/today` without parameters. Older open pages may need a refresh. There is no schema migration, new worker or new index. Rolling back the client and server together leaves stored history unchanged.

The original assignment query joined the latest activity on every match before sorting. The new first page ranks urgency groups first. MongoDB uses the position of each group's first member to exclude groups that cannot reach the first 21 rows. The extra row determines whether more work exists. All ties stay eligible because only the activity lookup can order them. Later pages exclude earlier groups while keeping the cursor's entire group. A queue of equal urgency can still require an activity lookup per match. Exact counts scan the matching assignments. Existing project updates are bounded to 20 events per project, so the response still grows with the number of projects.

## Local measurements

These are single runs on a shared test host, with Node, an isolated MongoDB 8.0.12 replica set and headless Chromium. Both runs used the [same fixture](../devlog/server/e2e/today-load.spec.js). Compare the Phase A commit [78edb03](https://github.com/Shubham-Padkonde/Devlog/commit/78edb039d2ebf8d346a1306874c49eaab78a9530) with the Today code in an isolated copy of that commit. The second client included only the required recent-issue hooks alongside Today changes. This isolates the queue from concurrent changes to the shell and Inbox. Final integrated UI screenshots are above.

| Observation | Baseline | Revised |
| --- | ---: | ---: |
| First API page, p50 / p95 ms | 344.4 / 457.8 | 139.9 / 209.1 |
| First decoded JSON body, bytes | 43,929 | 44,303 |
| Serial page 41, p50 / p95 ms | 173.3 / 285.5 | 202.8 / 276.3 |
| Page 40 decoded JSON body, bytes | 10,749 | 10,949 |
| Assignment index keys / issue documents examined | 1,002 / 1,001 | 1,002 / 1,001 |
| Activity keys / documents examined in the assignment join | 1,001 / 1,001 | 32 / 32 |
| Warm navigation through first 20 rows, p50 / p95 ms | 452.8 / 492.0 | 454.0 / 740.0 |
| Response end to rendered rows, p50 / p95 ms | 60.4 / 73.9 | 100.9 / 122.4 |
| Retained browser JS heap, p50 / p95 MiB | 4.9 / 5.0 | 5.0 / 5.0 |
| Slow navigation through first 20 rows, p50 / p95 ms | 1,395.3 / 1,465.8 | 1,492.1 / 1,702.7 |
| Slow response end to rendered rows, p50 / p95 ms | 56.0 / 84.2 | 72.9 / 352.2 |
| Slow retained JS heap, p50 / p95 MiB | 5.0 / 5.0 | 5.1 / 5.1 |

Four fictional projects hold 10,000 issues divided across ten signed-in readers. Each seeded issue has an activity. Every seventeenth seeded issue gets a deadline. The workload stresses assignments, with no open review queue or active sprints. The separate functional tests cover those cases. The index in both assignment plans was `assignee_1_project_1__id_-1`. The plan counts above cover the assignment aggregate, excluding the separate project, review, active sprint and blocker reads.

Five batches of ten simultaneous initial reads produce 50 timings. After traversing 40 pages, the same member fetches page 41 twenty times. Times include the client reading the body. Browser measurements use five warm reloads per profile and two animation frames after 20 rows appear. Slow mode adds 200 ms latency and sets download and upload limits of 500,000 and 200,000 bytes/s. Heap is Chromium JavaScript in use after garbage collection, excluding other browser processes and MongoDB. Percentiles use nearest rank, making each five-sample p95 the maximum.

The first API page improved. The initial response grew by 374 bytes, deep-page median increased and the browser runs showed slower rendering, especially at the high end. Five navigations are too few to separate UI overhead from scheduling noise. These results do not establish a hosted latency target.

## Reproduce

Follow [local setup](handoff.md#replay-the-flow-locally), build the client and run from `devlog/server`. For the baseline, copy only the opt-in load spec to a separate built checkout of [78edb03](https://github.com/Shubham-Padkonde/Devlog/commit/78edb039d2ebf8d346a1306874c49eaab78a9530) and run the final command. Run both measurements serially. Use a fresh test database each time, as supplied by the Playwright harness.

```sh
node --test --test-concurrency=1 test/today-focus.test.js test/continuation.test.js test/handoff.test.js
npx playwright test --workers=1 e2e/today-focus.spec.js e2e/today-return.spec.js e2e/paging.spec.js
TODAY_TIMINGS=1 npx playwright test --workers=1 e2e/today-load.spec.js
```

Set `TODAY_EVIDENCE` to an absolute directory to capture both screenshots. Set `TODAY_AXE_PATH` to a local axe-core script to run automated checks on the focused desktop and phone states. In this run axe-core 4.14.1 reported zero violations in those two states. This does not establish WCAG conformance or test real screen-reader behavior.
