# Reading a sprint report

Open **Planning → Reports** and select an active or closed sprint. A report answers two questions. What did the team commit to at the start, and what did it actually finish? The report compares team outcomes. It never scores or ranks individuals.

Select a count or a timing measure to inspect its issues. In a chart, move the observation slider with the arrow keys, Home or End, then select a legend value. The list uses that observation's scope, status and points. Type a key or part of a current title to narrow it down. Open **History** for the full sequence of changes to an issue, including estimates. Its title links to the current board item if it still exists. The **Velocity** bars open the delivered issues for each sprint. If two sprints share a name, check the date range and short ID in the selector and velocity labels.

## Sources and boundaries

The server checks project membership and reads the report in a MongoDB snapshot transaction. The URL is `GET /api/projects/:id/sprints/:sprint/report`. Owners, members and viewers can read it. Planned sprints have no report. Disabling sprint planning leaves closed reports intact. Changes to a project refresh its queries. A visible active report also refreshes every minute so ongoing block times can advance.

* `sprints` stores the actual start and close instants. Planned dates are inclusive calendar dates in UTC. A missed target date does not close a sprint. Measurement starts on the actual start action and stops on close, or at the current read for an active sprint.
* `sprintfacts` stores one snapshot per affected issue per project revision. The write that changes scope, status or estimate records the snapshot in the same transaction. A project revision orders changes even when their timestamps match. Each snapshot records the reporting category at the time. Renaming or archiving a workflow column cannot move an earlier measurement into a different category.
* Each issue has a stable database ID and a readable key. Current titles come from `issues` and are never copied into history. After deletion, the row retains its key and measured values, with no title or board link. Reopening or re-estimating an issue after close cannot change a closed sprint. Deleting the entire project removes its history too.
* Only open issues may enter a sprint. This prevents a Jira completion, or any earlier Done state, from contributing to delivery on entry. If someone reopens an issue and completes it again in a sprint, its new delivery is observable. No historical sprints are synthesized from an import.

## Scope and delivery

| Measure | How DevLog calculates it |
| --- | --- |
| Committed | Count distinct issues in the start transaction's `commit` snapshots. Select this count for the starting categories and estimates. |
| Added | Count every `add` after the start, including an issue returning to this sprint. |
| Removed | Count each `remove` or `delete` while in scope. Moving unfinished work on closure is carryover. |
| Scope | Start with commitment, add entries and subtract removals up to the observation. The drilldown lists each issue once. Its history shows repeated departures and returns. |
| Completed and throughput | Count distinct issues still in scope with category Done. Throughput is issues per sprint, provisional until close. A reopen before close reverses a completion. Repeated Done moves count once. |
| Remaining | Scope less completed at the current observation. |
| Carryover | At close, count all in-scope issues outside Done. Only positive carryover requires a destination. An active sprint has no carryover value. |
| Completed points | Sum the known story points of completed issues at the observation. An explicit zero is a known estimate. The report flags issues lacking a point estimate and excludes them from the sum. |
| Velocity | For each of up to 12 closed sprints ending at or before the report observation, sum known points on Done `finish` snapshots. Include zero-delivery sprints. Each bar shows the completed issue count and any missing estimates. |

Both the summary and velocity sum integer hundredths before converting to points. Two completed issues with 0.10 and 0.20 points give 0.30 points. An unestimated issue increases the missing count, while an issue estimated at zero does not.

For example, eight commitments, one addition and one removal leave eight issues in scope. If six are Done at close, two carry over. A later reopen changes the board and leaves all five counts unchanged.

When all issues are Done, or the current scope is empty, the server stores a null destination even if an older client supplied a planned sprint. When work remains, a null destination means the owner explicitly chose the backlog. Use the finish snapshots to distinguish these cases. Repeating a close with a different destination conflicts only if work actually carried over. The planning summary ignores older unused destinations. Cancelling such a plan clears the unused references in the same transaction, leaving finish snapshots intact. No database migration is required.

## Time measures

Durations use elapsed milliseconds, including weekends and waiting. The UI converts to minutes, hours or 24-hour days. It marks positive durations below a minute as **&lt;1 min**. Duration summaries for lead and cycle use the median. Sort the observed values and take the center, averaging the two center values for an even sample. The UI shows the number of observations. Missing history is excluded. A measure with no observations is unavailable.

| Measure | Source and calculation |
| --- | --- |
| Lead time | For each completed issue, subtract the first observed DevLog creation from its last genuine entry into Done. |
| Cycle time | For each completed issue, subtract its first observed In progress state from that last entry into Done. A direct Backlog to Done move can yield a lead time with no cycle time. |
| Blocked duration | For each in-scope interval, subtract the issue's lifetime blocked time at entry from that at removal, deletion or close. Add those deltas over all issues. Include the elapsed portion of an ongoing block at each boundary. For an active sprint use the live clock up to the report read. |

Creation and category transitions come from DevLog's recorded issue creation and movement events. The server stores the resulting time measures in sprint facts. Earlier observed work can predate sprint start. An imported date alone supplies neither a creation event nor a transition. Multiple unresolved dependencies block an open issue once until the last blocker clears or the issue reaches Done. Concurrent blocks on different issues each contribute time, so the sum can exceed the sprint's duration.

## Charts

All three charts use counts of issues and the same snapshots. **Burndown** shows remaining work. **Burnup** shows total scope alongside completed work. **Cumulative flow** stacks Done, In review, In progress and Backlog. Their sum equals scope at every observation. An increase in remaining work may reflect added scope or a reopen. Inspect the affected issues before drawing conclusions.

The first observation is the commitment. For multi-day sprints the intermediate observations are UTC day ends, independent of local timezone or daylight saving. Overruns use wider intervals when needed. Within one UTC day the chart uses ordered revisions so short sprints still expose changes. Intermediate samples are limited to 120. The final observation is always the actual close or latest read. Spacing represents ordered observations. The graph never projects future work. Sampled charts may omit a short-lived change. Issue histories retain the individual changes.

## Verification and limits

Run the following with the usual isolated server test setup and a built client. The browser scenario creates a fictional project and two sprints through the application API. It checks viewer access from a different timezone, a real dependency, the 8/1/1/6/2 counts, reopening, keyboard chart inspection, mobile width, reload and revocation. To save screenshots set `REPORT_EVIDENCE` to an absolute directory outside the checkout.

```sh
cd devlog/server
node --test test/sprintMetrics.test.js test/sprint-report-pages.test.js
npm run e2e -- e2e/sprint-report.spec.js e2e/sprint-turnover.spec.js
```

A sprint can hold up to 1,000 issues at a time. The server streams facts in revision order in batches of 2,000, retaining a running summary per distinct issue and a bounded chart. It samples same-day revisions at progressively wider intervals as the series grows. The totals and history use every change. A summary or filtered page still takes time proportional to the number of facts. Memory grows with distinct issues, including those removed, which can exceed 1,000 across the life of a sprint. Recovery requires the sprint and sprint-fact collections in the same snapshot as the board. There is no historical backfill for pre-planning work.

Each response includes the project revision. The summary includes at most 20 matching issues and their total count. Use `field`, optional observation revision `at`, search text `q` and one-based `page` to inspect a subset. Pass the response's `projectRevision` as `revision` for continuations and observation queries. Opening **History** requests `?issue=<id>&revision=<projectRevision>` from the same endpoint. It returns at most 25 events in order. Supply the returned `next` as `after` until it is null. The index on project, sprint, issue and revision lets the server read just 26 facts to establish the next page. Each request rechecks membership. Refresh after a 409 to avoid combining data from different project revisions.

### High-turnover benchmark

[View the 1,000-issue report in Chromium](planning/turnover.png). The turnover test writes 1,000 commitment snapshots, 50,000 changes in separate revisions and 1,000 closing snapshots in a disposable database. It checks 600 completed issues, 400 carryovers, 596.30 points, one missing estimate, the 80,000-byte response budget, all three history pages for an issue, stale requests and access restrictions. The server test separately exercises a single issue with 50,002 facts and revocation between pages.

| Local measurement | Reviewed 12d9389 | Paged report |
| --- | ---: | ---: |
| API times in ms, three warm reads | 1,937 / 2,097 / 1,336 | 2,479 / 4,344 / 3,381 |
| JSON body, bytes | 6,097,560 | 23,850 |
| Encoded browser response body, bytes | 137,461 | 1,957 |
| Navigation through first page render, ms | 6,381 | 3,889 |
| Response end through first page render, ms | 353 | 65 |
| Chromium JS heap after garbage collection, MiB | 10.4 | 4.0 |
| Node worker JS heap at start / sampled peak, MiB | 186.4 / 372.1 | 151.0 / 210.8 |
| Node worker sampled peak RSS, MiB | 630.6 | 417.8 |

Read the `52k report` line from the browser command above. For the baseline, run the same fixture and measurement function in a separate built checkout of 12d9389, stopping before assertions about the new response format. Each variant ran on the same shared machine, baseline first. The worker sampled memory every 20 ms during one warm-up and three serial uncompressed requests. It includes Express, the test harness and HTTP client. MongoDB and Chromium run separately. Browser timing uses two animation frames after the first 20 rows appear. The heap measurement covers the page's JavaScript, excluding native browser allocations.

The initial JSON shrank by 99.6%. Median API time rose from 1,937 to 3,381 ms in this run. A smaller response helps browser memory and rendering, while a full replay on every summary and filtered issue page remains costly. The three samples and one navigation per build are sensitive to concurrent activity on the host. These are local observations only.

The paired run used 500 facts per batch. Increasing to 2,000 reduces database round trips. A separate run on the final setting measured 1,187, 934 and 1,234 ms for API reads, 23,850 bytes of JSON, 1,960 compressed bytes, 3,389 ms navigation, 141 ms rendering after response, 4.0 MiB retained browser JS heap, 215.2 MiB peak worker JS heap and 418.2 MiB peak worker RSS. The host had fewer competing jobs in this run. The difference cannot be attributed solely to batch size.
