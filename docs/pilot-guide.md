# DevLog pilot field guide

**Status** — A rehearsal protocol for five future sessions. No teams have been contacted. All current evidence comes from isolated fictional accounts. Targets below are proposed decision thresholds, not observed human performance.

## Prepare one session per setting

Reserve 40 minutes plus an optional 10-minute migration task. One observer keeps time, another person can play the fictional teammate. Obtain separate approval before scheduling any outside session. Explain the purpose, let participants decline or stop and ask permission before recording anything. Default to written notes without names, issue text, addresses, screenshots, clipboard contents or links. Ask participants to work normally and point out unexpected behavior. Avoid demonstrating the controls first.

Use a fresh local build and disposable database per session. Do not connect an existing organization or upload a real archive. Record the commit, browser, device, language, time zone, zoom, input method and network profile. Prepare isolated browser profiles for owner Priya, member Alex and viewer Kai using fictional DevLog accounts. Use an empty profile for the first login. Keep setup time separate from task time.

Use comparable fictional projects for each setting. Record which tasks have seeded prerequisites. Run the first-use task in an empty workspace before showing seeded fixtures. For the return visit, prepare a separate **Storefront** project with these facts.

- Alex has an overdue assignment, a task due two UTC dates from now and a third task blocked by Priya's unfinished **Retry policy** issue.
- Priya has requested Alex’s review of **Preserve order history**. A different review is already resolved. Add a comment after the open review request.
- Add **Storefront** and **Catalog** issues with a similar title to check project selection. Keep one additional project private to Priya.
- For planning, create two planned sprints. Start the first with two open issues and complete both. Leave the second untouched.
- Download the [fictional Jira sample](../devlog/server/samples/jira.csv). Use a unique fictional hostname for the first import in each session, then reuse that same hostname for the repeat.

A facilitator can run the [local test scripts](#repeatable-software-checks) separately. They start and destroy their own fixtures. They cannot seed a persistent participant session.

## Task cards

Read only the quoted task. Keep expected outcomes out of view. Start each task on an agreed landing page with the required account signed in. The facilitator may provide the next prerequisite after recording a failed task so one mistake does not end a session.

| Setting | Task to read aloud | What the observer verifies |
| --- | --- | --- |
| Individual developer | “Track a checkout bug in a new project. Make yourself responsible. Later, find it again without opening the full board.” | A first real issue is saved in the intended project and visible in Today. Kanban works without planning. On a fresh profile, try the private sample separately. Dismissing the checklist can be reversed. |
| Small startup | “Set up a shared board. Let Alex edit and Kai observe. Create an urgent issue while outside the board. Ask Alex for a review and confirm the response.” | Both accept in-app invitations. Kai has no write controls. Exactly one issue is assigned, the reviewer can identify the correct version and Priya sees the decision. Marking a notification read leaves pending work intact. |
| Student development team | “Find the work you can finish this week. Identify who must act first on blocked work and tell them in a comment. Show what changed after that task was done.” | Verify the open dependency, its assignee, an actual mention and blocker resolution. Repeat with keyboard only or a narrow viewport. Check for focus loss and accidental shortcuts in the editor. |
| Engineering manager | “Finish the current sprint, explain delivery and reopen a completed issue. Then try bringing over this fictional Jira project.” | No destination is required for zero carryover. Both original deliveries remain in history after reopening. The unrelated plan remains cancellable. Review exclusions and rejected rows before confirming the import. |
| Distributed software team | “You are returning from another shift. Find the open review and explain what changed. Respond, prepare a verified handoff, then recover a draft after a brief connection loss.” | Use separate time zones and two tabs. Check the review source, the unresolved blocker, a linked handoff preview without sending it, and synchronized read counts. While disconnected let another editor change the same field. Recovery must avoid silent overwrites. Remove membership and check both tabs. |

Repeat the common project, creation, assignment and review tasks in each applicable session before specialization. For a solo participant the observer can act as Alex. Identify that assistance as scripted role play. If a later comparison is authorized, follow the [matched-tool protocol](handoff.md#five-team-pilot-script) and record task order. Keep manual testing on a separate sheet from automation.

## Time and score

Use a monotonic stopwatch. Start at the defined cue, stop when the outcome is verified, and include ordinary loading and recovery. Record wall time, any scripted teammate delay and the reason for each pause separately. For a timeout at twice the proposed target, record elapsed time and failure. A participant may continue afterwards to diagnose the obstacle. An unavailable prerequisite gets **not attempted** with its reason. Never enter zero for missing data.

| Metric | Start | Stop | Proposed target |
| --- | --- | --- | --- |
| First useful project | First signed-in guidance visible in an empty workspace | New, non-sample board has one issue the user can reopen | 180 s |
| Create an issue | Cue on a page outside the board | One saved issue in the requested project with correct assignee | 45 s |
| Find assigned work | Returning user receives cue on another page | Correct assigned issue opens | 30 s |
| Request a review | Requester sees issue details | Named reviewer sees the open request | 60 s |
| Complete a review | Reviewer starts on Today | Requester verifies one decision for the intended issue | 90 s |
| Identify the blocker | Cue on Today | Participant opens the correct dependency and identifies the assignee | 45 s |
| Complete sprint | Owner sees active sprint with all work Done | Report confirms two delivered, zero carried | 60 s |
| Migrate Jira sample | File ready, owner sees Projects | Receipt reconciles eight rows and participant opens the imported issue | 300 s |
| Verify a handoff | Cue on Today | Participant checks the source links in the draft preview | 90 s |

Count an error for each wrong issue, project or role, rejected submission, unexpected result or abandoned navigation that requires correction. Separate product failures from navigation mistakes. Count each explicit help request, record each hint and mark the outcome **assisted** after any hint. A neutral request to think aloud is not a hint. Preserve unsuccessful attempts in the denominator. Report per-task counts, unassisted success, assisted success, failures, unavailable cases, median and range for successful times, errors and help requests. Keep the sample size beside every result.

**Decision rules** — Aim for at least four of five independent first-use attempts within three minutes, at least 80% unassisted success within target for repeated tasks, at most one recoverable error per completed task and no more than one help request per session. Report tasks with fewer than five eligible attempts individually and repeat them before drawing conclusions. Any access leak, unintended external action, duplicate committed write, data loss or silent conflict is a stop condition. Isolate the fixture and document reproduction steps. Five sessions cannot establish adoption or market preference.

## Observer sheet

Copy one row for each attempt. Keep a separate chronological note of issue codes used during the exercise, then discard it with the disposable workspace.

| Session code | Setting and role | Task and order | Start, stop and elapsed s | Scripted delay s | Outcome | Errors | Help requests and hints | Evidence or unexpected behavior |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| | | | | | | | | |

- [ ] Consent and stop option explained. Test environment, account roles and device verified.
- [ ] Recorded first navigation choice and any terminology that required an explanation.
- [ ] Checked focus, keyboard operation, touch targets, zoom and dark mode where applicable.
- [ ] Observed whether the user distinguished assignment, review, notification and workflow state.
- [ ] Verified changes on the second account or tab after refresh. Checked retry count and stale edits.
- [ ] Checked revoked access, private project isolation and historical totals.
- [ ] Counted errors, hints, requests for help, abandonments and elapsed seconds.
- [ ] Collected voluntary feedback, closed test profiles and removed only the disposable fixture.

## Participant feedback form

Leave any question unanswered. Do not include names, credentials, private links or issue contents.

1. Which task, if any, was easiest to complete? What made it easy?
2. Where did you hesitate? What did you expect next?
3. What did you think would happen when you marked an update read or answered a review?
4. Could you tell whether your last change had saved? What evidence did you use?
5. Which task required help, and what would have made the answer clearer?
6. Did any keyboard, screen reader, zoom, language or mobile behavior get in your way?
7. Which part of your normal workflow could this replace? What would prevent you from trying it again?

## Repeatable software checks

From `devlog/` with installed dependencies, Node 24, Chromium and an isolated MongoDB test binary, run the following. The Playwright harness creates the fictional users locally. See [installation and environment details](handoff.md#replay-the-flow-locally).

```sh
npm run build
cd server
node --test --test-concurrency=1 test/today-focus.test.js test/continuation.test.js test/planning.test.js
npx playwright test --workers=1 e2e/pilot.spec.js e2e/today-focus.spec.js e2e/today-return.spec.js e2e/handoff.spec.js e2e/relations.spec.js e2e/planning.spec.js e2e/transfer.spec.js
```

For a guided rehearsal, follow the [review walkthrough](handoff.md#90-second-walkthrough), [sprint closeout](planning.md#start-adjust-and-close) and [Jira transfer](transfer.md#try-the-fictional-orbit-catalog). The sample should yield six ready rows, one excluded and one rejected. Inspect ORBIT-2's two comments and parent, then repeat the import to check for duplicates. Keep the [simulated workflow results](pilot-results.md) and [Today measurements](today.md) separate from task timings. Automated runtime cannot predict how long a person takes to understand these controls.
