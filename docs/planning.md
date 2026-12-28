# Plan a sprint in DevLog

Open **Planning** on a project board. The owner can choose **Enable sprints**. An existing Kanban team can continue using its board, filters and workflow with sprints turned off. [Releases](releases.md) work in either mode.

| Project role | What you can do |
| --- | --- |
| Owner | Enable and disable planning, manage sprints, change estimates and order, inspect reports |
| Member | Change estimates and order, move issues into or out of sprints, inspect reports |
| Viewer | See plans, open issue details and inspect reports |

## Prioritize the backlog

The backlog lists open issues that are outside a sprint. It includes unscheduled work already in progress. Completing an issue removes it from this list. Reopening brings it back unless it still belongs to a sprint. Moving an issue in the plan preserves its Kanban column and card order.

* Drag the grip beside an issue to reorder it or move it across the two lists. With the grip focused, press Space, use the arrow keys and press Space again. Escape cancels. On narrow screens switch between **Backlog** and **Sprint issues**.
* Select an issue title for full details, including its workflow status. Select its estimate or **Unestimated** to choose a destination or change its story points and effort in hours. The position menu can move an issue to the top or bottom of the entire destination, including across pages.
* **Find issues** matches a title, DevLog key or historical Jira key. **Group by epic** groups an epic and its descendants by the nearest epic in their parent chain. A child can be scheduled independently. Clear the search and grouping before dragging to preserve the meaning of the visible order.
* To move or estimate several issues, check rows in one list or use **Select page** and choose **Plan** with the selected count. In bulk mode, check the estimates you want to replace. Each selected issue gets the entered amount. Unchecked estimates stay intact. Leaving a checked estimate blank clears it.
* A page holds up to 50 issues. Use **First page** to jump back to the top. When you or a teammate move the last match off a page, the planner shows the last page with matches. This works with search and epic grouping, including on a phone. Backlog and sprint keep independent positions. Changing search or grouping resets both lists to page one.

A single issue can have 0–1,000 story points and 0–10,000 hours. Both accept two decimal places. Zero is an explicit estimate. A blank value is unknown. Totals and capacity differences use integer hundredths. For example, 0.10 and 0.20 points fit a 0.30 budget exactly. Estimates remain on the issue when it moves between sprints.

## Set a goal and check capacity

Choose **New sprint**. Enter the name and goal. Description and point capacity are optional. Choose the start and end dates or edit the duration. The window is 1–90 days inclusive, using UTC calendar dates so people in different time zones see the same plan. Owners start and complete sprints manually. Planned dates never trigger an automatic transition. The pencil edits these fields until closure.

Use the **Sprint** selector to switch between the active sprint and future plans. When names repeat, compare the UTC dates and the short reference beginning with #. The reference stays visible even in a narrow selector and distinguishes plans with the same dates. DevLog uses the full ID to assign work. Each holds up to 1,000 issues. The overview always covers the entire selected sprint, including issues outside a filter or page.

| Indicator | How to read it |
| --- | --- |
| Progress | Current Done-category issues divided by all issues in the sprint. The bar starts empty for a new sprint. |
| Points and capacity | Sum of known story points and the optional team budget, up to 1,000,000 points. The warning shows the amount over budget. This is advisory. |
| Hours | Sum of known effort estimates. Hours are separate from points. |
| Unestimated | Issues without story points, even when their effort is known. Missing estimates can understate the planned load. |
| Unassigned | Issues without an assignee. |

## Start, adjust and close

**Start sprint** records the original commitment. A sprint needs at least one open issue and no completed issues to start. If an issue was completed early, remove it from the sprint or reopen it when more work is needed. Only one sprint can run per project.

An in-progress sprint can gain or lose scope. An addition, removal or deletion records a separate change. Reopening an issue during the sprint reduces the current completed count. **View report** shows the evidence behind these changes.

Choose **Complete sprint**. If work remains, select the backlog or a planned sprint for those issues. With zero unfinished issues you can confirm right away. Completed issues stay on the board. The [sprint report](delivery.md) opens after closure. Later edits to the board or workflow leave this result intact. **Settings → Turn off sprints** is available after the active sprint ends. Future plans, order and historical reports survive. Turn sprints back on to resume planning.

### Cancel an accidental plan

The owner can select an unstarted sprint and choose **Cancel sprint**. Review the selected sprint and number of open issues. **Keep sprint** dismisses the confirmation. Confirming cancellation removes the plan and appends its open issues to the backlog in their existing order. Estimates and board statuses stay intact. Completed issues stay on the board, outside the open backlog. Active and closed sprints cannot be cancelled. A planned sprint that received carryover stays protected even if those issues move again. A previous selection with zero carryover leaves the plan cancellable.

## When several people edit

The planning API at `/api/projects/:id/planning` checks membership, project revision and each selected issue's write version. One stale issue rejects the entire bulk operation. Close a stale dialog and review the refreshed plan before applying a new change. If loading fails, use **Try again**. Losing edit access removes the planning controls. Losing membership removes the project.

During **Saving plan** or **Refreshing plan**, drag handles keep keyboard focus and are temporarily disabled. Wait for the update to finish before reordering again. If another edit interrupts a move, check the refreshed order and retry. A failed save does not move the issue on the server. If the connection drops before confirmation, check the order before retrying. An owner can begin drafting a new sprint while a move saves. The move's reply leaves that draft open.

The backlog and selected sprint each load at most 50 rows at a time. A drag places the issue relative to a neighboring issue's ID. The server usually updates just the moving issue's numeric rank, leaving gaps for future insertions. It can redistribute nearby ranks if the gap becomes too small. Planning updates preserve the separate content version used by reviews.

See the [planning browser tests](../devlog/server/e2e/planning.spec.js) for the eight-issue commitment, keyboard and pointer movement, mobile pagination, stale edits and permission changes. Run `npx playwright test e2e/planning.spec.js` from `devlog/server` after building the client. Use an isolated test environment. To capture the duplicate-name carryover and cancellation confirmations, set `PLANNING_EVIDENCE` to an absolute directory outside the checkout.

## Browser evidence

The [desktop backlog](planning/backlog.png), [mobile plan](planning/mobile.png) and [close dialog](planning/close.png) show a fictional checkout sprint. The [report](planning/report.png), [burnup](planning/burnup.png), [dark cumulative flow](planning/flow-dark.png) and [mobile report](planning/report-phone.png) show the separate two-sprint analytics fixture. Both end with six delivered and two carried over. [Release scope](planning/release.png) uses another Kanban project.

See the [duplicate-name destination](planning/carryover.png) and [cancellation confirmation](planning/cancel.png). The owner must confirm cancellation. A plan that received carryover remains linked from the completed sprint.
