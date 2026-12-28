# A review across time zones

Priya asks Alex to check a change. Alex can read the discussion without losing the request. Once Alex answers, Priya sees the decision and can prepare a linked update for the next shift.

[Desktop Today](handoff/today.png) · [Phone Today](handoff/today-phone.png) · [Phone review](handoff/review-phone.png) · [Handoff preview](handoff/handoff.png)

## Replay the flow locally

Use Node 24 and a trusted local machine. Start at the repository root. These tests run their own loopback application, MongoDB replica set and separate Chromium contexts. They register fictional accounts through the real HTTP routes. The tests handle local in-app invitations. No hosted database, external invitations, provider tokens or paid services are needed. The database is discarded at shutdown.

```sh
cd devlog
npm run install:all
npm run build
cd server
npx playwright install chromium
npx playwright test e2e/handoff.spec.js e2e/preview.spec.js --headed
```

Use `CHROMIUM_PATH` for a local Chromium binary. Omit `--headed` for automation. Use Playwright's `--debug` option to step through one scenario at a time. The preview test writes four screenshots under the ignored test-results directory. For the recovery replay, run `node --test test/handoff.test.js` from the same server directory.

### 90-second walkthrough

| Time | Show | What to look for |
| --- | --- | --- |
| 0–15 s | Priya opens Checkout retry, chooses Alex and clicks **Request review**. | The request names the reviewer and records the version. The issue stays in its current column. |
| 15–30 s | Alex opens **Today** on two tabs. | One waiting card links to the source. A separate group contains recent updates. |
| 30–45 s | In the first browser test, pause Alex’s **Mark shown as seen** request. Priya adds a comment. Let the request finish. | The older updates disappear. The comment remains unread and the review stays open. |
| 45–60 s | Alex opens **Review issue**, reads the comment and approves the displayed version. | The version warning explains what changed. The other tab clears the review. Priya receives a single entry without reloading. |
| 60–75 s | Priya moves the accepted work to Done and opens **Prepare handoff**. | Check observed completions, pending reviews and any active blockers. Each line has a source. |
| 75–90 s | Edit one line and preview. Copy only if desired. | Check the project name, time zone and source link. Nothing posts automatically. |

The two browser scenarios use independent projects. The preview fixture includes both completed work and a separate open request. The timings are a presentation script. User completion time remains unmeasured.

## How it works

- **Save once.** The signed-in tab tracks the submission for each project’s issue draft across Back and reopen. An unchanged retry after a lost reply uses the original request key. A late success retires only the submitted draft. Newer edits remain available. A separate creation can reuse the title. Reload, sign-out and lost edit access clear the affected drafts. See [draft recovery](productivity.md#create-and-resume-an-issue).
- **Commit together.** MongoDB writes the project revision, issue or review, activity and optional retry receipt in one transaction. If any part fails, none takes effect. Socket.IO only signals after commit. HTTP and reconciliation remain usable if the socket drops. A full network outage prevents saves.
- **Separate requests from reading.** The partial unique index allows one open round per issue and reviewer. Only its requester cancels and only its reviewer answers. A new request gets a different ID, so an older tab cannot answer it accidentally. The displayed review version is the content counter plus one. Comments, edits and status changes advance it. Reordering within a column leaves that counter alone. A separate write version still rejects stale edits. Approval alone never moves an issue or approves a GitHub pull request.
- **Remember an exact position.** The project revision orders writes. A sequence orders events from one write, such as removing someone and cancelling their open reviews. A private per-member cursor advances only within the oldest displayed page of up to 20 other people's events. A later event stays unread. Old tabs cannot move the cursor back. New members start at admission. Older projects begin recording at their first observed change.
- **Build the queue from current state.** Open requests come first, followed by [unfinished assignments grouped by urgency](today.md). Each group sorts by newest recorded change and then issue key. A single issue may have both reasons. Closing a review leaves an independent assignment intact. The waiting queue and the review history each load up to 20 rows per page. A changed project revision requires a fresh first page. My issues still includes completed assignments.
- **Generate the handoff.** A snapshot joins observed completions in the last 24 or 168 hours with issues still Done and includes all current open reviews. A reopened item drops out. The user edits the wording, while each link stays attached to its source. Copy fetches current permission and project data again. Changing project or interval starts a new draft. A blocker entry names the waiting issue and links to the unfinished dependency. Completing the dependency removes that entry. Reopening it brings the entry back.
- **Respect access.** Project membership scopes every query. Today loads names from the authorized roster and titles from current issues. Events retain IDs and change metadata, never comment bodies. Removing a member cancels their open rounds, unassigns work and deletes their read marker. Removing an issue erases its events and reviews. Deleting a project erases all three. An offline browser can learn of revocation only when it reconnects. Already copied text is outside the application's control.

## Five-team pilot script

Use the [field guide](pilot-guide.md) for the five settings, timing rubric, observation checklist and feedback form.

The project owner chooses whether to invite five consenting small engineering teams. No participants have been contacted. Explain what will be measured and let anyone stop. Use fictional, equivalent Jira and DevLog projects with matched permissions. Alternate the first tool by team. Reverse the order for the next pair of users. Avoid coaching until someone asks for assistance.

1. Ask each pair to create and assign one issue. Time from opening the project until the second user sees the assignment. The initial goal is two minutes.
2. Give the returning member a day of seeded changes, including one open request, one resolved request and a new comment. Ask who needs them, what changed and where to verify it. The initial goal is one minute to identify a correct next action.
3. Ask them to respond, then ask the requester to verify the decision. Record confusion between seeing an update, answering a review and completing work. Resolve a linked blocker and check whether the pair can explain what became unblocked.
4. Ask the requester to draft and verify a linked handoff for another time zone. The initial goal is 90 seconds. Ask which claim, if any, they would remove or change.
5. Run the [fictional import rehearsal](transfer.md) separately. Track a second participant and voluntary return the following week only with consent.

For each attempt record a team code, tool order, matched role, task, elapsed seconds, outcome, mistakes, assistance and whether the person could explain the next action. Leave issue text, account details, URLs and clipboard contents out of the notes. Record unavailable tasks separately. Report sample size, task setup, limitations and errors with timings. Five teams provide directional feedback only. No comparative result has been established.

Reference documentation for later comparisons includes Jira's [For you](https://support.atlassian.com/jira-software-cloud/docs/what-is-the-for-you-page/), [CSV export](https://support.atlassian.com/jira-software-cloud/docs/export-search-results/), [reports](https://support.atlassian.com/jira-software-cloud/docs/generate-a-report/) and [GitHub links](https://support.atlassian.com/jira-cloud-administration/docs/use-the-github-for-jira-app/).
