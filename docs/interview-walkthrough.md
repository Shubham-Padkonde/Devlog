# DevLog interview walkthrough

[Run locally](../README.md#run-the-disposable-demo) · [Architecture](../README.md#architecture) · [Release evidence](release-readiness.md)

## 60-second introduction

> DevLog is an issue tracker for engineering teams who hand work from one person to another. Imagine you return to a project after a day away. You have a page of updates, but which ones need a decision? Today puts your open reviews and urgent assignments first. You can read a notification, return later and still see the request. When you approve something, the team can see exactly which version you reviewed.
>
> The frontend uses React. Express saves changes in MongoDB transactions, and Socket.IO tells other browsers when to refresh. One regression test simulates a server saving an issue while the browser is still waiting for the response. Reopening the form must preserve that submission’s identity. Otherwise a single issue can turn into two tickets and two assignment alerts. I’ll use two accounts to show how a review moves through the system.

## Five-minute demo

Run the [disposable demo](../README.md#run-the-disposable-demo) first. Use two browser profiles because ordinary tabs share a session.

1. In the first profile open [the demo](http://127.0.0.1:3000). It signs in as Alex Morgan. Choose **Sign out everywhere**, then **Create account**. Register Priya with a fictional address such as `priya@example.test`. Open **Team**.
2. Now open the demo in a fresh second profile to sign in as Alex. Choose **DevLog Platform → Invite** and invite Priya as a Member.
3. As Priya, accept the invitation in **Team**. Leave Alex’s board and Priya’s Inbox side by side.

| Time | Show | What to point out |
| --- | --- | --- |
| 0:00–0:45 | As Alex, press **C**, title the issue **Retry interrupted checkout**, expand **Details**, assign Priya and create it. | Priya’s Inbox receives the assignment. The issue has a stable DL key. |
| 0:45–1:30 | Open the issue as Alex. Choose Priya under **DevLog reviews**, click **Request review**, then comment “Check the second attempt.” | The comment changes the content after the request. |
| 1:30–2:30 | As Priya, choose **Mark all as read** in Inbox. Open **Today → Review issue**. Read the warning, check the new comment and select **Approve version**. | Reading leaves the request open. Approval identifies the version. Alex sees the decision without a manual reload. |
| 2:30–3:20 | As Alex, set **Status** to **Done**. Open **Today → Prepare handoff**. Choose **DevLog Platform**, then **Preview**. | Completion is a separate decision. The update links back to the issue and stays private until the user shares it. |
| 3:20–4:15 | Open the [closed sprint report](planning/report.png). Trace the numbers using the [metric definitions](delivery.md). | The team started with eight, added one and removed one. Six finished and two carried over. This is a separate test project. |
| 4:15–5:00 | Show the [acceptance test](../devlog/server/e2e/pilot.spec.js) and [release evidence](release-readiness.md). | Explain how the test interrupts a save, resolves a competing edit and checks the restored issue, review and membership. |

## Engineering questions

**How do you decide who gets access?** New passwords use Argon2id. An eight-hour HttpOnly cookie carries a signed token. The [session check](../devlog/server/middleware/verifyToken.js) also compares the account’s session version, which logout increments. [Project checks](../devlog/server/services/access.js) enforce membership and the allowed role. Only the owner manages access. A Viewer can inspect work without editing issues.

**What happens when a save succeeds?** A [MongoDB transaction](../devlog/server/services/write.js) writes the issue, project revision, activity, eligible notifications and retry receipt together. After commit, Socket.IO signals personal rooms. [TanStack Query](../devlog/client/src/utils/api.js) fetches current authorized data and rejects older revisions. HTTP remains usable during a socket outage.

**How do you handle two editors?** The server compares the submitted write version with the stored one. A stale change can return HTTP 409. The editor shows competing values so the user can resolve them. A separate content version keeps a card reorder from invalidating a review. [Concurrent writer tests](../devlog/server/test/concurrent-writers.test.js)

**What if the reply is lost?** The [in-memory draft](../devlog/client/src/hooks/useDraft.js) keeps a pending request key even when Back closes the form. A retry with that key and the same request can recover the existing resource. A different request with the same key conflicts. The server scopes [receipts](../devlog/server/services/db.js) to the user with a 24-hour expiry. An intentional second issue gets a fresh key even with the same title.

**How does Inbox avoid duplicate alerts?** The [notification service](../devlog/server/services/notify.js) checks recipients and preferences, gives mentions priority over ordinary comments and enforces a unique recipient and source pair. Reads check current access. Marking an alert read is independent of the review decision.

**How does a Jira transfer survive retries?** [Preview](transfer.md) validates mappings and relationships before any project exists. Confirmation stages rows and publishes the private project in a transaction. Source site, project and issue identities still identify duplicates after retry receipts expire. Repeated uploads produce comparisons. Rollback preserves subsequent work.

**Why can I trust an old sprint report?** [Sprint facts](delivery.md) record scope, estimates and reporting category at each change. Closure records the final state. Reopening a card or renaming its column later leaves those facts intact.

**How do GitHub events move issues?** The [webhook handler](../devlog/server/routes/githubWebhook.js) verifies the raw request signature and repository, then deduplicates deliveries. A worker claims the event, rechecks authorization and applies enabled rules transactionally. [CI follows the exact head](engineering-engine.md). Conflicting heads require verification. Deployment needs separate evidence.

**What makes a backup useful?** A successful webhook response can precede a later worker commit. The [checkpoint test](../devlog/server/test/worker-snapshots.test.js) restores that later change without another HTTP write. Format 7 covers 18 application collections. [Restore](operations.md#recover-a-snapshot) validates the encrypted snapshot in isolation. Check the data and permissions before any cutover. GitHub connections and rules stay disabled.

**What did you measure?** On [10,000 synthetic issues and ten readers](today.md#local-measurements), ranking by urgency before joining activity reduced first-page activity lookups from 1,001 to 32. First-page API p95 fell from 458 to 209 ms. Deep-page median and browser rendering got slower in that comparison. Equal priorities can still require a lookup per match.
