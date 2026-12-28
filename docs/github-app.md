# Connect GitHub to a DevLog project

GitHub is optional. Boards, discussions, planning and exports work without it. The development build was tested against a fictional GitHub App on loopback. No live app was installed or authorized.

## Use a connection

1. In a regular project, open an issue and expand **Development → GitHub settings**. As project owner, select **Authorize GitHub**. Select the account with access to the intended installation. DevLog returns to your project after authorization.
2. Select **Choose repository** if the picker is closed. Review the owner, name and visibility before choosing **Connect repository**. Each project can have one connected repository, and a repository can be connected to one project at a time. Sample projects cannot connect.
3. Each teammate authorizes their own GitHub account. DevLog checks both project membership and that person's current repository access. Viewers can read authorized development details. Owners and Members can also link and unlink.
4. In **Development**, enter a pull request number from the connected repository. Check the author, branch, review, CI and recent activity. A link reflects the last successful read or processed event. Refresh checks access and reloads DevLog's recorded activity. Unlinking suppresses automatic linking of that pair until someone links it again.
5. For automatic matching, use the complete key in a pull request or branch, such as `feature/DL-012-retry`. Pushes can also identify keys in commit messages. Keep leading zeros. `DL-12` never matches `DL-123`. When a historical Jira alias could identify several issues, link the intended issue explicitly.

The panel shows up to 20 linked pull requests and 20 recent events. Very large review or CI lists can prevent manual linking. DevLog reports this limit so you can inspect the original pull request directly.

## Enable only the rules you need

All rules start off. The owner opens **GitHub → Automation**, chooses a trigger, optionally selects the current column and picks a destination when required. Preview the effect, then enable it. Previewing changes no issues. A new rule for a trigger replaces its previous configuration.

| Trigger | Example in a custom workflow |
| --- | --- |
| Pull request opened | Move an eligible issue from In progress to In review. |
| Changes requested | Send the issue back to In progress. |
| Pull request merged | Move it to Ready for testing. A merge makes no deployment claim. |
| CI failed | Display a warning for a failing check. |
| Deployment verified | Show deployment only after checking the deployment, commit, environment and latest successful status against GitHub. |

The **Execution history** tab lists decisions, attempts and failure reasons. Use **Disable** to stop a rule. Existing issue changes remain. If a column disappears or access changes, review the result, refresh the workflow and preview again. See [engineering event handling](engineering-engine.md) for ordering, trust and retry details.

## Reauthorize, disconnect or recover

- If the repository list is empty, confirm that the GitHub App installation includes that repository and that your selected account has access. Where organizational SSO is required, start an active session before authorizing again. Selection covers the first 100 visible installations and up to 1,000 repositories per installation, in pages of 100. Administrators can narrow the selected repositories.
- GitHub grants last at most eight hours. When a grant expires, select **Authorize GitHub** again. The owner's grant also authorizes background processing. An unavailable owner grant can stop processing even when another team member can read the repository. A personal grant is tied to the DevLog account across projects, not to a particular browser window.
- During an outage or rate limit, keep using DevLog and retry **Refresh** later. Temporary failures have bounded retries. A failed event is visible in history. Do not infer success from a missing check or replay a delivery expecting a second transition.
- The owner can choose **Disconnect → Confirm disconnect** during an outage. This stops automation and hides private repository data. Committed issue changes remain. Connecting the same repository again requires a fresh access check. Review the rules before enabling them again. To revoke personal GitHub authorization as well, revoke the authorized GitHub App in your GitHub account settings.

## Server configuration for a future authorized rollout

The app targets GitHub.com. Use the existing HTTPS `CLIENT_URL` origin. Configure the GitHub App callback at `/api/github/callback` and the JSON webhook at `/api/github/webhook`. Preserve raw bytes and the signature, delivery and event headers through the reverse proxy. Compressed bodies and payloads larger than 1 MiB are rejected. Exclude callback queries and authorization headers from access logs and traces.

The server reads `DEVLOG_GITHUB_APP_ID` (numeric), `DEVLOG_GITHUB_CLIENT_ID`, `DEVLOG_GITHUB_CLIENT_SECRET` and `DEVLOG_GITHUB_WEBHOOK_SECRET`. Keep a distinct, randomly generated webhook secret. Both secrets must be at least 32 characters. Use the same values on all replicas. Missing settings leave GitHub off. These settings are independent of the optional private backup workflow. No GitHub App private key, personal access token, write permissions or browser environment variables are needed.

| Read-only repository permission | Use |
| --- | --- |
| Metadata | Verify the installation and authorized repository. |
| Pull requests | Read pull requests and reviews. Subscribe to `pull_request` and `pull_request_review`. |
| Contents | Subscribe to `push` for branch names and commit references. This permission can grant access to code. Restrict installation to selected repositories. |
| Checks and Commit statuses | Read check runs and statuses. Subscribe to `check_run` and `status`. |
| Deployments | Read deployment records and statuses. Subscribe to `deployment_status`. |

Keep installation and repository removal notifications enabled. Use a dedicated webhook secret for each environment. Do not expose this settings page to infrastructure credentials.

DevLog uses the GitHub App user authorization flow with PKCE. The single-use state expires in ten minutes and is tied to the initiating DevLog session and project. Server-side access credentials are encrypted, expire automatically and never enter project exports or MongoDB. Refresh tokens are discarded. Without Redis, restarting loses authorizations. With the existing dedicated Redis 7 service, replicas share encrypted grants and consume pending states atomically. Changing the app secret invalidates existing grants. Protect Redis storage and network access as sensitive.

Each provider operation has a 4.5 second deadline and a 2 MiB decompressed response limit, reduced to 16 KiB for the token exchange. Responses never follow redirects. Repository names come from the authenticated installation inventory. A later access check never reuses a completed permission decision.

## Synchronization and recovery

An owner can submit `POST /api/projects/:id/engineering/reconcile` with `{"cursor":0}` and then the cursor from `GET /api/projects/:id/engineering` while `sync.state` is `partial`. The cursor belongs to the active connection and cannot skip ahead. Authorized responses include `sync.lastSuccessAt` for the last complete pass. A pass older than 15 minutes from its start is stale even if the owner recently finished the last group. An unavailable provider, a rate limit or missing authorization temporarily hides all repository details, including private progress. The owner's **Disconnect** action remains available. Reauthorize expired grants and recheck installation membership after a 403. Respect GitHub’s retry delay after a 429.

Each requested group reads at most three distinct linked PRs using an indexed numeric cursor. Each PR may have up to 100 linked issues. DevLog reads the head before and after collecting up to 99 reviews and 100 combined check runs and statuses. It requests all check attempts so same-name workflows remain distinguishable. The review endpoint has no total count, so a full page of 100 is inconclusive. Oversized, incomplete, inconsistent or older results abort that group without marking it successful. Inspect affected PRs in GitHub. If the limit persists, the group cannot advance until the evidence fits or the owner deliberately unlinks the affected PR.

A second provider permission check and a transaction guard against changed connection, membership, competing syncs, webhook delivery, manual edits to links and issue deletion. No provider calls run inside the transaction. A stale group returns a conflict so the owner can refresh and retry. A successful pass writes only synchronization progress and pull metadata, preserving the execution ledger. It does not enumerate unknown PRs, backfill deployments or run missed automation. Changes on GitHub between API requests can still require another pass.

Existing links without synchronization fields remain readable and can be refreshed. The pull link indexes on project, repository, visibility and either PR number or synchronization generation are additive. Follow the normal database index initialization procedure before enabling traffic. A reconnect starts a new pass. A restored backup keeps connections and rules disabled until explicitly reauthorized and configured.

## Reproduce locally

From `devlog/server`, install the repository dependencies, then run `node --test test/github-provider.test.js test/github-sync.test.js`. Set `TEST_REDIS_URL` to a disposable Redis 7 database for the cross-replica case. The other tests require neither Redis nor a GitHub account. The fixture listens only on loopback and is accepted only in test mode. It exercises OAuth redirects, token exchange, invalid signatures, changed access, outages and limits.

GitHub references for administrators include [user access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app), [installation inventory](https://docs.github.com/en/rest/apps/installations), [webhook events and permissions](https://docs.github.com/en/webhooks/webhook-events-and-payloads), [signature verification](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) and [REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).
