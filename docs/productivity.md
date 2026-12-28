# Everyday work in DevLog

## Find work without leaving the keyboard

Use **Search** or **Ctrl / ⌘ + K** in the workspace. Type an issue key, title, label, person or project. Arrow keys choose a result and Enter opens it. A native issue and imported alias with the same key stay separate. Check the project and title before choosing.

- **Open Inbox**, **Go to Today**, **Open My issues** and **Switch project** move between workspaces. **Open saved view** starts with the current project or lets you choose one.
- **Create an issue** opens the same form as **New issue**. **Find an issue** limits results to issues.
- **Assign an issue to me** and **Change issue status** require edit access. Search for the issue, inspect the current assignee or status and confirm the change. If someone else edited it, reload and review the new version before retrying.
- **View keyboard shortcuts** opens the in-app reference. **C** creates work, **/** focuses a local search field where available, **[** toggles the desktop sidebar and **?** shows shortcuts. Disable single-key commands in the shortcut reference when they conflict with assistive software. Global commands pause while typing and inside modal dialogs.
- On a board, Space picks up or drops a card, arrows move it and Escape cancels. The **Status** selector in issue details provides a direct alternative. On a phone, **Open menu** focuses its close control and Escape returns focus to the opener.

[Dark command palette](productivity/commands-dark.png) · [Phone navigation](productivity/sidebar-mobile.png)

## Create and resume an issue

Choose **New issue** and enter a title. The current editable project takes priority. Elsewhere DevLog prefers the last successful creation in a still-editable project. **Details** exposes the description, workflow status, priority, assignee, type, due date and labels. In a workspace with no projects, create a project first. Viewers cannot create issues in that project.

Close or press Escape to keep a draft. Open **New issue** and choose the same project to resume it. Each project has a separate draft. Reopen an existing issue and choose **Edit** to resume its unfinished changes. **Cancel** discards the current draft.

Draft content stays in the signed-in tab's memory. A page reload, tab close, sign-out, session expiry or loss of edit access clears it. Only preferences such as the last project ID and shortcut setting go to browser storage. There is no background draft upload or durable offline queue.

[Phone quick creation](productivity/quick-mobile.png) · [Resolve an edit conflict](productivity/conflict.png)

## Recover from interruptions

- **Offline** means the browser reports no network. Continue editing in the same tab. Reconnect, wait for **Live** and review the latest fields before saving. A disconnected browser cannot receive membership changes until it reconnects.
- **Syncing** means the current workspace views still need confirmation. **Reconnecting** indicates the live connection is unavailable. DevLog periodically refreshes read snapshots and checks them again after reconnecting.
- A slow save locks the submitting form. If Back takes you away, reopening that project’s draft shows the pending submission. Wait for confirmation before submitting again. A late success clears the submitted fields while preserving newer changes. To create another issue with the same title, fill out a fresh form.
- If the reply is lost, retry the unchanged submission to reuse its request key. The server scopes receipts to your account and expires them after 24 hours. Check the board before changing the content, after a reload or if the receipt may have expired. The client never automatically resubmits an issue write.
- Other editors' untouched fields update in place. When both editors change the same field, **Use server** accepts their value and **Keep mine** preserves yours against the latest version. Saving requires explicit resolution. The server checks the revision again.
- A session failure returns to sign-in. Switching accounts clears the previously signed-in workspace across tabs. The inbox refetches its authorized unread count and pages after socket notices, permission changes and reconnection.

## Reproduce the checks

Build the client from `devlog` with `npm run build`. Run `npm run e2e -- e2e/productivity.spec.js e2e/drafts.spec.js --workers=1` from `devlog/server` with the repository's Chromium and disposable MongoDB setup. Set `M6_AXE_PATH` to a trusted local axe-core script and `M6_EVIDENCE` to an absolute screenshot directory to repeat automated accessibility checks and capture the four illustrated states. The scenarios use fictional accounts, real loopback API calls, request interception for a lost reply, browser offline mode and two tabs. These checks do not establish full WCAG conformance. Manual screen reader and physical touch-device testing remain outstanding.
