# First project and Inbox

## Set up work

1. Register with fictional details when evaluating a disposable workspace. From the Dashboard choose **Start empty** and name the project. The default Kanban board shows issues moving between columns as work progresses. To plan work in periods with a shared goal, check **Use sprint planning**. You can change this later from Planning.
2. Name the first issue and select **Create issue**. Only the title is required in a new project. **Open board** on the Dashboard shows the saved issue. If you closed the issue form, select **Add first issue** to return to it.
3. For teamwork, choose **Invite teammate**. The owner enters an existing DevLog account email and selects Member or Viewer. Invitations are in-app only. The recipient can open the invitation from Inbox or Team. Accepting adds them to the project. Members can edit and review work. Viewers can follow it.
4. The Dashboard checklist reflects current issue counts and project membership. Dismiss it with the close button. Choose **Show getting started checklist** to restore it. Visibility is a per-account preference in this browser. Teammates see their own checklist.

For a trial, **Try a sample project** creates a private project with four fictional issues. You can delete the sample separately in Projects. For migration, **Preview Jira CSV** opens the existing [transfer workflow](transfer.md). Previewing creates no project.

## Work through notifications

Inbox opens on **All**. Choose **Unread** for outstanding updates. Counts refer to individual messages. Results are grouped by issue within each page of 20 messages, so the same issue can appear on successive pages. **Older** continues from a signed cursor scoped to your account and filter. **Newer** returns to the preceding page. An expired or invalid cursor can be reset to the newest results.

Select an issue title to open the linked work. A mention or comment opens the exact comment. Escape or browser Back returns to the filtered page and focuses the link, or the Inbox heading if the link disappeared. Read state changes explicitly. **Mark as read** applies to the visible group. Envelope buttons on a multi-message group toggle individual messages. **Mark all as read** applies across pages to all currently visible notifications. It does not clear future reminders.

**Notification settings** controls future assignments and reassignments, mentions, reviews, comments, blockers, invitations, reminders and automation failures. Saving changes only the selected topics. Read state and preferences synchronize across signed-in tabs. Editing a preference does not alter existing messages, membership or pending invitations. Project mention mutes also apply. In-app notifications require no paid messaging service.

The Inbox uses existing project membership checks. Revocation removes project information from open lists. A pending invitation only links to Team. It does not grant access to a board. Automation failures direct the project owner to GitHub settings. Private repository details require the normal live authorization check. No comment bodies or repository metadata are placed in the notification list.

## Verification and walkthrough

The reference run used Chromium against a local production build, Express and a disposable single-member MongoDB replica set. Playwright registered a fictional account, created a project with default Kanban settings, entered an issue title and opened its board. It reloaded the board to verify persistence. This is a scripted timing sample. It measures browser and application work and excludes human reading, typing and decision time. The three-minute target still needs human validation.

| Interval in the same run | Wall time |
| --- | ---: |
| Navigation to registration through first issue visible on board | 1,783 ms |
| Signed-in checklist visible through issue visible on board | 977 ms |
| Empty issue title field ready through confirmed issue on Dashboard | 439 ms |

All four cases in `onboarding-inbox.spec.js` passed with one Chromium worker. The other cases covered sprint selection at creation, re-opening the guide, inviting and joining, notification grouping, multi-tab read and preference updates, failed network writes, revocation, pagination, direct comment links, restored keyboard focus and deletion. Axe-core 4.14.1 reported no violations in the six captured states. Automated checks and visual inspection of the captures do not establish WCAG conformance. Manual screen-reader and device testing remains open.

| Workflow | Captures from fictional accounts |
| --- | --- |
| New owner | [Desktop](inbox/welcome.png) · [Mobile](inbox/welcome-mobile.png) · [Sprint option](inbox/sprint-choice-mobile.png) |
| Inbox | [Desktop](inbox/inbox.png) · [Mobile dark theme](inbox/inbox-mobile.png) · [Preferences](inbox/inbox-settings.png) |

With the project test prerequisites installed, run the commands below from the repository root. Set `PILOT_AXE_PATH` to the absolute path of an installed axe-core script to include automated accessibility checks. Set `PILOT_EVIDENCE` to a local output directory to capture new screenshots.

```sh
cd devlog/client
npm run build
cd ../server
npm run e2e -- e2e/onboarding-inbox.spec.js --workers=1
```

To test one onboarding change without overwriting your normal build, pass `-- --outDir /absolute/test/build` to `npm run build` and set `DEVLOG_E2E_DIST` to the same path when running this suite. The server uses that directory only for these test fixtures.
