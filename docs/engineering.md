# GitHub in DevLog

A project can use a single GitHub repository to show pull requests, reviews and CI on its issues. Work on boards, comments, planning and DevLog reviews continues independently when GitHub is unavailable.

## Connect your project

1. Open a regular project board and choose **GitHub**. Sample projects stay isolated. If the app is unavailable on this server, ask the administrator about [GitHub App setup](github-app.md).
2. As the project owner, choose **Authorize GitHub**. Return from GitHub, select a repository from the app installations you can access and choose **Connect repository**. If already authorized, use **Choose repository**. A repository can belong to only one connected project at a time.
3. Each teammate must authorize their own GitHub account to read development details. Project membership alone does not grant access to a private repository. The owner manages the connection and automation. Owners and members can link and unlink pull requests. Viewers have read-only access.

DevLog requests read access. Connecting does not invite collaborators, post to GitHub or enable rules.

## Follow work from an issue

Open **Development** inside an issue. Enter a pull request number and choose **Link pull request**. The number is looked up in this project’s repository. Expand **Checks and reviews** to see up to five individual checks and five reviewers, with failures and changes requested first. Select the title for full details in GitHub. **Unlink** removes that association and suppresses automatic relinking until you explicitly link the same pull request again. Unlinking leaves committed activity and issue changes intact.

For automatic discovery, put the exact key in a pull request title, description or same-repository branch, such as `feature/DL-012-map`. Leading zeroes matter. `DL-12` never selects `DL-123`. A branch or commit message in a push can also register activity. If a historical Jira key could mean two issues in this project, use the explicit pull request number on the intended issue. Fork activity cannot move work.

The panel shows up to 20 linked pull requests and the 20 most recent activity entries. Pull request state, GitHub review, CI and deployment are separate. **CI unknown** means DevLog lacks a conclusive check result. **Deployment unverified** means there is no verified deployment recorded for that revision. A merge or passing checks cannot establish deployment. DevLog review requests still live under **DevLog reviews**.

[Desktop issue with activity](engineering/development.png) · [Phone issue with failed CI](engineering/development-mobile.png)

## Automate a transition

On **GitHub → Automation**, choose the event and, optionally, a source column. Specifying the source helps avoid moving work a teammate has already advanced. For a move, choose a different destination from the current workflow. Choose **Preview rule** and check the sentence before selecting **Enable rule**. Changing the form invalidates the preview. One rule can be stored per trigger. Editing an existing rule requires another preview.

| Event | Result when enabled and conditions match |
| --- | --- |
| Pull request opened | Move to a chosen column such as In review |
| Changes requested | Move to a chosen column such as In progress |
| Pull request merged | Move to a chosen column such as Ready for testing |
| CI failed | Add a warning on the issue until CI recovers |
| Deployment verified | Record a successful deployment after checking the revision, environment and latest deployment status with GitHub |

Choose **Disable** under **Project rules** to stop future actions. Existing changes remain. An owner can inspect **Execution history** for attempts, skipped events, affected issue keys and failure explanations. Temporary failures retry automatically, up to four attempts. If a target has been archived, edit the rule and preview a replacement. Resolve newer human edits manually.

[Preview before enabling](engineering/automation.png) · [Execution history](engineering/history.png)

## Check synchronization

**Refresh** checks your repository access and reloads the activity already recorded in DevLog. **Sync pull requests** on the project’s **GitHub** page lets the owner fetch current pull request details, checks, statuses and reviews directly from GitHub. Select **Continue sync** for each subsequent group of up to three different linked pull requests. A failed group leaves its previous data intact. Fix the reported problem and try again. You can leave the page and resume later.

The project shows the last time all groups finished successfully. The issue shows the time each pull request was checked. Data may be stale after 15 minutes, after reconnection or when the head commit changes. A webhook can still supply recent activity between syncs. If **Head verification pending** appears, DevLog has conflicting commit information and withholds checks, reviews and deployment claims until GitHub confirms the revision.

Sync only checks existing visible links. It never moves cards, runs missed rules, links previously unknown work or infers deployment. Compare any missing work with GitHub and make the appropriate board changes yourself. Independent check suites can have the same job name. Their suite or workflow numbers distinguish them. When check evidence conflicts without a reliable identity, inspect **CI unknown** in GitHub. A review comment by itself cannot resolve an earlier request for changes.

[Desktop sync controls](engineering/sync.png) · [Phone sync controls](engineering/sync-mobile.png)

## Recover access or disconnect

- Use **Refresh** to recheck access. If the grant has expired, choose **Authorize GitHub** again. If access is denied, check your repository permissions and that the installation still includes the repository.
- During an outage or rate limit, development details are hidden. Retry later. Project owners can still disconnect without the provider.
- **Disconnect → Confirm disconnect** stops automation and hides repository details for the project. Connecting the same repository again can restore its known links and history after authorization. Review and enable any rules you still want. There is no automatic backfill of missed events.

## Verify locally

The [browser tests](../devlog/server/e2e/engineering.spec.js) use a disposable loopback GitHub App and an isolated MongoDB replica set. They require no live keys or installation. Build the client from `devlog`, then run `npm run e2e -- e2e/engineering.spec.js` from `devlog/server` using the browser setup in [the repository README](../README.md). To reproduce the screenshots, set `ENGINEERING_EVIDENCE` to an absolute output directory. To run the additional accessibility checks, set `ENGINEERING_AXE_PATH` to a trusted local copy of axe-core’s `axe.min.js`.
