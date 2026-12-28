# DevLog teamwork verification

27 December 2026 · Isolated development branch · Fictional accounts and projects

## Try it with two accounts

1. Start the regular single-origin development application against a disposable replica set. Use two browser profiles. Register Priya and Alex with separate fictional addresses. The [local demo](../README.md#run-the-disposable-demo) is useful for a quick tour but shares a demo identity. Use ordinary accounts for permission tests.
2. In Priya's empty workspace, try the sample, then delete that project. Create an empty project and enter just a title. Press **C** again and expand **Details** to create a Story with two labels. Create a third issue for a bulk change. Search with **/**, or use **Ctrl/Cmd K** across projects. Press **?** to review shortcuts.
3. Invite Alex by the full existing account email. Open **Team** as Alex. Check that Alex cannot read the board before accepting. Have Priya revoke the invitation and verify that it disappears. Invite Alex again as a Viewer. Accept, check read-only access and have Priya change the role to Member.
4. Add a column in **Workflow**, set a work limit, then move a card using the keyboard or drawer. Filter by the second label, save a shared view and open its link in Alex's browser. A private view stays private. A saved link resolves the current filter from the server. Unsaved text and label filters stay in browser history state for this account. Save a view to share those filters.
5. Clear the filters. Choose three issues using **Select issues**, preview a tag change and have Alex edit one card. Apply the batch. Newer edits should be reported individually. Undo the successful rows. Assignment and label undo recheck the write version and current membership. A status move can reorder cards and change blocker clocks, so it has no one-click undo.
6. Attach a child, then add a separate dependency. Assign the blocked issue to Alex. Open Today and follow the blocker to its source. Finish and reopen the blocker. Check that the waiting issue and the linked handoff follow the change. Have Priya mention Alex in a comment. Add 21 follow-ups to move it off the first page, or run the [discussion scenario](../devlog/server/e2e/discussion.spec.js) to automate this. As Alex, open the mention from Today, load earlier comments and try muting project mentions.

![DevLog with 9,700 Backlog cards, 150 in progress, 100 in review and 50 done](teamwork/board-desktop.png)

| Accept an invitation | Filtered mobile list |
| --- | --- |
| ![Pending private invitation and empty workspace](teamwork/invitation-mobile.png) | ![A mobile list with 5,000 matching cards](teamwork/board-mobile.png) |

![The preview presents the three explicitly selected issues and the label that would be added](teamwork/bulk-preview.png)

## Access rules

| Operation | Owner | Member | Viewer |
| --- | :---: | :---: | :---: |
| Read accessible projects, issues, reviews and discussions | Yes | Yes | Yes |
| Manage own seen position, mutes, pins and personal views | Yes | Yes | Yes |
| Create or change issues, request reviews, comment, link, reorder and bulk edit | Yes | Yes | No |
| Create project-shared views | Yes | Yes | No |
| Delete project-shared views | Any | Own | No |
| Configure the workflow, invite, change roles or remove members | Yes | No | No |
| Delete issues or the project | Yes | No | No |

Invitations are account-bound, in-app only and expire after seven days. A lookup is available to the owner by exact account email. No directory or delivery service is required. Accept and revoke compete for the same project document. Only one transaction can succeed. A downgrade clears assignments and open review obligations. Past authors remain part of history. A removed member loses their personal views and pins in that project. Other members can keep using previously shared views. A sample is private to its creator and can be removed like any other project.

## What the tests prove

| Area | Evidence |
| --- | --- |
| Setup, invitation consent and access loss | [API and race tests](../devlog/server/test/roles.test.js), [browser profiles](../devlog/server/e2e/roles.spec.js) |
| Search, saved links, browser history, long labels and privacy | [API](../devlog/server/test/discovery.test.js), [keyboard and links](../devlog/server/e2e/discovery.spec.js) |
| Selected operations, stale versions and retries | [Server](../devlog/server/test/bulk.test.js), [browser](../devlog/server/e2e/bulk.spec.js) |
| Lane ordering and pagination | [10,000 unique cards and a bounded rebalance](../devlog/server/test/lanes.test.js), [65-card partial drag](../devlog/server/e2e/collaboration.spec.js), [two users sharing a 10,000-issue board](../devlog/server/e2e/large-board.spec.js) |
| Workflow settings, types and multiple labels | [Owner changes, mapping and WIP warnings](../devlog/server/e2e/workflow.spec.js), [secondary label and type after reload](../devlog/server/e2e/issue-types.spec.js) |
| Parent and child issues, dependencies and handoff | [Concurrent cycle prevention](../devlog/server/test/relations.test.js), [links, reopening and handoff](../devlog/server/e2e/relations.spec.js) |
| Discussions, mentions and migration | [Server and migration](../devlog/server/test/discussion.test.js), [mobile deep link and mute](../devlog/server/e2e/discussion.spec.js) |
| Recovery | [Legacy and current snapshots](../devlog/server/test/snapshots.test.js), [larger worker drill](../devlog/server/test/backup.test.js), [upgrade and rollback procedure](operations.md#teamwork-storage-and-recovery) |

## Performance rehearsal

All times below are milliseconds. The [fixture](../devlog/server/scripts/board-fixture.js) gives one project 9,700 Backlog, 150 In progress, 100 In review and 50 Done issues. Every second issue is high priority. The HTTP benchmark uses ten signed-in fictional users against one Express process and a disposable MongoDB 8.0.12 single-node replica set with Redis disabled. Debian 13 x86-64 sandbox, AMD EPYC 9V74, nine visible CPUs, Node 24.24.0, loopback with no artificial delay. Shared host load varies.

| Measured work | Samples | Previous p50 / p95 | Current p50 / p95 |
| --- | ---: | ---: | ---: |
| Board HTTP response | 50 | 606.4 / 1,329.0 | 282.0 / 614.5 |
| List text filter using DL-shaped queries | 50 | 107.9 / 214.0 | 192.8 / 418.8 |
| Indexed global DL lookup | 50 | Unavailable | 44.5 / 75.3 |
| One rank move with nine concurrent board reads | 30 | Unmeasured | 111.6 / 282.1 |
| Chromium reload to all four populated lanes with nine simultaneous HTTP readers | 20 | Unavailable | 451.1 / 1,218.7 |

Percentiles use nearest rank. HTTP runs use five batches of ten readers. Board timing follows the first read. Move timing rotates the writer. The browser timing uses one Chromium 158 page and nine independent authenticated HTTP clients. It measures until all 80 first-page cards and the four correct totals exist. The first browser navigation with assertions took 1,457 ms in this run. An earlier run under heavier concurrent testing took 3,607 ms. Neither measures a sleeping hosting service or a real internet connection.

The previous first response contained 60 Backlog cards. The new response contains 20 cards in each lane. In the paired run, moving the final Backlog card to the top took 2,650.6 ms and wrote 9,700 issues on the previous branch, then 44.5 ms and one issue on this branch. Database command monitoring counted 31 issue writes across 31 ordinary moves. The order-and-ID query plan changed from 9,700 examined keys, 9,700 documents and a blocking sort to 21 keys, zero documents and no sort for the projected first rank window. Fetching full cards, computing totals, authorization, activity and receipts require additional work. A zero-document plan applies only to that covered projection.

The measured warm board, indexed search and ordinary move p95 values met the local targets. The broader substring filter was slower in this paired run. It now checks more fields, including secondary labels and original keys, and can scan the match set. The global exact DL lookup uses the unique index. Avoid relying on substring performance at larger scales without further profiling.

### Follow-up on literal searches

The earlier list regression measured 214.0 to 418.8 ms p95. A new execution plan on the same shape tested five candidate indexes, including an unrelated multikey blocker index. The list now asks MongoDB for the existing project and descending ID index for a broad single-project substring. Queries with a lane, assignee, reviewer or blocker restriction still let MongoDB choose. The comparison still looks inside titles, keys and all labels. Dropping those matches to speed up a DL-shaped search would give a different answer.

Run `node scripts/board-benchmark.js --search` in the server directory. For comparison, use this script in a separate checkout of `70425df` with dependencies installed. The script reports the winning plans for the unhinted, project/ID and lane/order alternatives. Each examined 10,000 keys and 10,000 documents in this fixture. The broad list hint avoids four rejected plans. Exact global DL lookup uses separate native and alias indexes. With a collision each examined one key and one document.

The following measurements alternate baseline A, revised B, B, A with a new disposable database each time. Each cell is p50 / p95 in ms for 50 loopback requests, five rounds of ten users after a warm board read. The revised trials use the search and filter changes on the same Milestone 2 code. The complete Milestone 3 rerun is shown separately.

| Query | A1 | B1 | B2 | A2 | Integrated rerun |
| --- | ---: | ---: | ---: | ---: | ---: |
| List, DL-5000 through DL-5049 | 286.3 / 987.3 | 207.6 / 311.3 | 139.9 / 176.4 | 166.7 / 406.4 | 167.2 / 325.2 |
| List, change 5000 through change 5049 | 164.0 / 298.7 | 156.3 / 218.2 | 115.4 / 166.2 | 126.2 / 203.7 | 144.2 / 259.7 |
| Global exact DL lookup | 98.4 / 165.6 | 95.6 / 198.5 | 122.7 / 169.3 | 75.3 / 188.7 | 75.3 / 247.1 |

Both paired DL substring trials improved. Phrase and exact-key ranges overlap. Host contention matters. During parallel QA the revised DL p95 reached 730.9 and 479.8 ms, and one revised phrase trial slowed from 306.7 to 544.4 ms. This change reduces planning work. Arbitrary substring latency still grows with project size. A word or prefix index alone loses legitimate matches. Test a separate substring index with its storage, write and Unicode costs if representative workloads require it.

### Today under unusually concentrated assignment

A separate stress check assigned all 10,000 issues to one fictional member. That person had 9,950 unfinished assignments, including 1,000 open reviews. One issue had 10,000 review rounds. No activity events were seeded for this check. Both endpoints returned 20 entries per page, 60 distinct IDs over three pages, and correct totals throughout. Each waiting response was under 11 KB. Each review response was under 8 KB.

A first test during other QA took 2.1 to 2.5 seconds per waiting page. In a separate paired run, the first three requests took 1,492, 1,118 and 1,232 ms before the count change and 520, 500 and 402 ms after it. Review history took 107, 77 and 95 ms in the latter run. These are three serial page observations per endpoint on loopback. They are too few to estimate tail latency.

When pending reviews fill the page, the database now counts the overlap using the same issues it reads for those reviews. It subtracts that overlap from unfinished assignments. This avoids a separate review lookup per assignment. Once a page needs assignment rows, the server still checks for open requests before ranking and paging those rows. That later path and projects with extensive activity can cost more. The small mixed-page regression verifies equal totals across the transition.

### Reproduce

With Node 24, client and server dependencies installed, Chromium available and the production client built, run from `devlog/server` in a disposable development checkout.

```sh
node --test test/lanes.test.js
node scripts/board-benchmark.js
node scripts/board-benchmark.js --today
BOARD_TIMINGS=1 npx playwright test e2e/large-board.spec.js
```

Set `BOARD_EVIDENCE` to a local directory to capture new browser images. For the previous baseline, copy only the two benchmark scripts to the corresponding scripts directory in a separate checkout at `206f7b2` with dependencies installed. Run `node scripts/board-benchmark.js --legacy` there. To compare Today, run the current benchmark script with `--today` in this branch and a separate checkout of `4c9b737` with the same dependencies. Both scripts start with fictional data. No staging or production credentials are needed.

## Design tradeoffs and remaining limits

- A project revision protects a board snapshot. An issue write version protects edits. A separate content counter identifies what was reviewed. Moving a card in one lane changes ordering without invalidating its review. A status change counts as content.
- A normal drag sends both neighbor IDs. The server checks that they really are adjacent under the same project revision. It inserts a rank between them. If no number fits, it can spread at most 64 neighboring ranks and the moved issue. If that window cannot be spread safely the move is rejected. A partial column end is ambiguous. Load more or use the status selector. Bulk changes are capped at 50 explicit cards.
- Up to 12 active lanes map to the original reporting categories. A category stays fixed for an existing status. Map occupied lanes or saved filters before archiving. WIP limits warn. They do not prohibit work. Archiving a heavily populated column can be slow because every affected issue and dependency is migrated in one transaction. Mass archival has yet to be benchmarked.
- Dependency time starts with observed blocking events. The final active blocker stops the interval. Reopening starts another one. Parent links and dependency links each form a separate acyclic graph. Relationship lists and status changes on very high fan-out graphs can still be expensive.
- Direct project and issue URLs are unchanged. Membership is checked again when opening a saved view or a mention. Unshared browser history can retain local search terms. Use separate browser profiles on shared machines.
- Owners can [rehearse a CSV migration](transfer.md) into a private project without connecting to Jira. The [five-team pilot](handoff.md#five-team-pilot-script) remains a future validation activity.
