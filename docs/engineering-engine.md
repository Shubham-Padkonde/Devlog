# How engineering events affect an issue

Start with [GitHub setup and controls](github-app.md). The project owner chooses a repository, previews each rule and decides which rules to enable. A rule can require an exact source column. Move rules target a workflow column ID. If a column disappears, execution history explains why DevLog skipped the move. Preview the revised rule before enabling it.

## From delivery to decision

1. The webhook route verifies the signature over the exact request bytes. It checks installation and repository IDs against one active connection. A unique delivery ID and a separate digest of the signed body protect against both redelivery and a changed transport ID.
2. The normalizer keeps a bounded selection of values. PR bodies and commit messages supply issue keys but are discarded. Titles, branches, authors, commit IDs and execution history remain private repository data. A branch or commit reference on a push records activity only. It never changes the board.
3. A consumer claims a delivery for 60 seconds. It checks the owner's current GitHub access. External calls happen outside MongoDB transactions. At commit, DevLog checks the connection generation, owner, membership, lease token, enabled rule, activation time, optional source and workflow again. Configuration changes, disconnects and competing workers serialize through the connection record.
4. MongoDB commits the links, results, issue moves and ordinary issue history together. A real move follows the same ranking, concurrency, blocker and sprint accounting paths as a manual move. The project revision advances once per delivery with moves. Sockets carry only invalidations. An authorized user must fetch the panel with their own GitHub grant.
5. If the worker stops after claiming a job, another consumer can reclaim it when the lease expires. The old token can no longer commit. There are at most four attempts. Temporary failures wait at least 2, 4 and 8 seconds respectively, with longer waits for provider rate limits. A worker checks for due jobs at startup and every five seconds when idle. Access failures stop execution. Reauthorize and inspect the resulting history before reconciling any missed work manually.

## Matching and ordering

- Keys in PR branch names, titles and bodies match complete tokens in the connected project. Case is normalized and leading zeroes are retained. `DL-12`, `DL-012` and `DL-123` are distinct. Checks include native keys, original Jira aliases and import relationship keys with a surviving issue. If one token identifies more than one issue, DevLog skips that token. Link the desired PR explicitly. An explicit unlink suppresses later automatic relinking until a person links it again.
- A push on a branch checks the branch and supplied commit messages. The activity refers to the pushed head. DevLog does not download omitted commits or reconstruct historical branches. A push has no mutable PR state to overwrite. Manually linked forks are informational. An explicit external reviewer association or a mismatched review commit prevents the review from moving work.
- A lifecycle event carries the PR update time. A newer lifecycle record can suppress a delayed open even if a later title contains no issue key. A close wins a timestamp tie over an open. Two different heads within the same provider second require a fresh authorized read. While verification is pending, the issue withholds checks, reviews and deployment state and skips rules. A strictly newer PR update can also resolve the pending state.
- Review payloads cannot reopen a closed link. For each reviewer, DevLog keeps the latest decision by submission time and review ID. An ordinary comment appears only if the reviewer has no decision. A dismissal cancels that review, including when the dismissal arrives before the original delivery. A late dismissal of an older review leaves a more recent approval intact. An outstanding request for changes takes precedence over approvals from other reviewers. An explicit review commit must match the current head. A new head clears old decisions. If a review omits its commit ID, DevLog relies on the enclosing PR head.
- GitHub times can have one-second precision. A same-PR review or merge can advance an open from the same second. A different PR cannot win an automation move tied on time. For delayed moves, DevLog compares the issue's last edit with the event and queue time, and checks the version resulting from the last automated move. Review intervening human changes manually. DevLog writes no GitHub mutations, so its own board transitions cannot trigger another provider event.
- CI uses the exact head SHA, app, suite, explicit workflow ID when supplied and job name. Commit status contexts have a separate namespace. Two suites with a job called `build` retain separate results. A rerun replaces only its own context. Manual linking, reconciliation, live updates and historical replay use one comparison. Within a context, DevLog orders by explicit attempt number (default 1), then numeric provider run ID. A slow previous run can finish last without replacing its successor. This policy assumes increasing IDs when the provider supplies no attempt number. A final result wins over pending for the same run. Conflicting final results for that run produce `unknown`.
- Several same-name runs with neither suite nor workflow identity cannot establish a pass. A known failure in any context takes priority, followed by unknown, pending and finally success. Once no known failure remains the warning clears. Older stored checks lack suite IDs. Reconcile the connection to refresh them from GitHub. DevLog does not infer missing identities from old delivery times.
- A different head resets the old state. If CI arrived before the link or new head, automatic matching examines up to 100 previously processed CI records for this SHA and connection generation. It never runs a past rule retroactively. More records than the replay window or more than 100 live contexts make coverage incomplete. The panel can show a known failure, otherwise it reports unknown. Check GitHub for the complete outcome.
- A deployment rule requires a separate signed success event. The worker reads the deployment and its latest status through the authorized provider. The deployment ID, successful status ID, commit and environment must agree, and the SHA must match the linked head or actual merge commit. A merge alone makes no deployment claim. A deployment delivered before a link exists cannot mark that later link deployed. Another independently verified success is required. The panel records that successful deployment, without making a claim about current service health.

## Bounds and recovery

One event may reference up to 40 distinct issue keys. One issue can show up to 20 PR links. The worker processes at most 100 visible links for a PR or commit and at most 100 distinct check contexts or reviewers per link. If limits are exceeded, inspect execution history and GitHub. The issue panel returns the 20 latest activities. Owner history pages contain 20 deliveries with an exact total. Deep history uses offsets, so late pages and large totals can cost more. The delivery ledger is durable and grows over time. Monitor backup capacity and queue delays.

Disconnect disables rules and makes pending deliveries ineligible. Restoring a backup also disables connections and rules and stops uncommitted work. Committed history survives. A new connection needs fresh authorization and explicit rule activation. Credentials stay outside the recovery archive. Owner reconciliation reads current evidence for already linked pull requests. It cannot trigger a missed automation, create a deployment, or change the issue's workflow column.

The webhook receipt can reach a checkpoint before the worker runs. [Scheduled snapshots](operations.md#small-render-workspace) also observe the later transaction and any independent head confirmation. The [restore regression](../devlog/server/test/worker-snapshots.test.js) checks a committed transition, history, an unblocked dependency alert and its delivery result without another HTTP write.

## Local verification

From `devlog/server` with the standard test dependencies installed, run the isolated worker, API and benchmark cases.

```sh
node --test test/engineering-engine.test.js test/github-acceptance.test.js test/engineering-head.test.js test/github-sync.test.js
node --test test/engineering-load.test.js
```

The first command exercises the signed webhook, worker, manual linking and owner reconciliation against fictional data. The ordering cases cover two suites with the same job name, both delivery orders of overlapping runs, CI before linking, ambiguous evidence, repeated comments, multiple reviewers, dismissals and head changes.

The benchmark creates a temporary MongoDB replica set, an Express app and the fictional loopback GitHub provider. It starts with 200 issues, 1,000 PR links and 25,000 successful CI deliveries. After one warm-up per operation it measures 20 serial samples including live loopback authorization checks. The median averages the middle pair. The 95th percentile is the 19th ordered sample. Sizes are the largest decoded JSON bodies. The test verifies that an indexed lookup for 20 issue activities examines at most 20 documents.

| Local operation | Median | p95 | Maximum JSON |
| --- | ---: | ---: | ---: |
| Issue panel with 5 PRs and 20 activities | 63.6 ms | 125.2 ms | 5,084 bytes |
| Owner history page 1 including total | 43.9 ms | 253.1 ms | 5,388 bytes |
| Signed CI webhook through database commit | 35.5 ms | 45.8 ms | HTTP 202, plain text |

The final operation invokes a consumer immediately after admission. It excludes background polling delay. Results describe a single shared development host. Live provider latency, production rate limits, multi-host traffic and browser rendering are outside this benchmark.

A second sample during regression testing measured 46.4/64.7 ms for the issue panel, 57.4/534 ms for history and 90.2/133.4 ms for delivery (median/p95). The small sample and contention make the tail noisy. History still counts matching records and can slow down as the ledger grows.
