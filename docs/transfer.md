# Rehearse a Jira CSV move

This is a one-way transfer into a new, private DevLog project. No Jira credentials, network connection to Jira or external storage are involved. A source site is a stable name for identifying records. Use the same hostname on subsequent uploads.

## Try the fictional Orbit catalog

1. Sign in on the development build. Open **Projects → Preview Jira CSV**. A project owner or an account without any regular projects can start. Owning a sample alone grants no access to team projects. A Member or Viewer without a regular project of their own cannot start.
2. Download the [fictional Jira CSV](../devlog/server/samples/jira.csv) with the page's **Download sample CSV** link. Use `orbit.example.test` and a name such as **Orbit catalog**. For this exercise use a fictional account. Never include credentials, secrets or private material in a test file.
3. Preview the file and check the repeated Labels and Comment columns. In **Statuses**, rename In Review to Acceptance and keep its In review category. In **People**, only map your own identity to **Me**. Leave others unmapped. Validate again after changing columns.
4. Check the board and expand ORBIT-2. It contains a multiline description with “नमस्ते”, two comments and a parent. Download exceptions. Expect six ready, one excluded and one rejected. A missing dependency and unresolved people are warnings on otherwise importable rows. They do not increase the row total.
5. Cancel the preview and confirm the project list is unchanged. Repeat, check the confirmation and start the import. An unfinished job is visible under **Recent imports**. Pause, resume or discard it there. The small sample can finish before a pause. A successful cancellation removes the staged rows and leaves zero new projects.
6. Open the receipt and download it. Open ORBIT-2 using its DL link, check Jira history and its two comments, then enter a new local comment. Search for the Jira key. Export JSON and CSV from the project listing. Keep both downloads private.
7. Repeat the original file with the same site and mapping. Inspect the comparison before leaving. The changed row is a conflict. There is still one destination. Use **Roll back import** on the original receipt to remove unchanged, independent cards. The sample forms a connected group, so editing ORBIT-2 can protect every linked issue. Project deletion is a separate owner action.

![Desktop preview with totals and proposed lanes](transfer/preview.png)

[Status and person mapping](transfer/mapping.png) · [Tablet](transfer/preview-tablet.png) · [Mobile](transfer/preview-mobile.png) · [Receipt in dark mode](transfer/receipt-dark.png) · [Historical dates, links and comments](transfer/issue.png)

## Supported data and limits

Upload UTF-8 CSV, optionally with a BOM. Quoted commas, escaped double quotes, CRLF, LF and multiline cells are supported. An unclosed quote, invalid encoding, null byte, mixed projects or an exceeded file limit stops the upload. Recoverable row errors appear in the report. Row numbers count nonempty data records after the header. A multiline cell is part of one record.

| Source | What transfers |
| --- | --- |
| Issue key, Issue id, Summary | Required key and 1–200 character title. Keys are normalized to uppercase, with a letter followed by up to 31 letters, digits or underscores and a hyphen followed by 1–20 digits. Optional stable source ID of 1–64 ASCII letters, digits, periods, underscores or hyphens. Supply it whenever available. Both sides of a duplicate key or ID are rejected. |
| Description, Labels | Up to 6,000 characters of plain description. One label per repeated column, 30 characters each, at most 40 distinct labels per project. |
| Status | Assign a column name and one of Backlog, In progress, In review or Done. Matching names and categories combine values. Up to 12 destination columns with 40-character names. Confirm proposed defaults for unusual values. Blank status defaults to Backlog. |
| Issue Type, Priority | Map to Task, Story, Bug or Epic and low, medium, high or critical. Unknown types suggest Task and unknown priorities suggest medium, with warnings. |
| Assignee, Reporter | Explicitly choose the importing owner or retain a historical name. Unmapped work stays unassigned. The owner is the internal creator. Original names and imported authors remain separate from verified DevLog authors. No account, invitation, mention alert or review request is generated. |
| Parent, Blocks, Is blocked by | Use keys or stable source IDs from the same file, including later rows. One parent. Separate multiple dependencies with commas, semicolons or whitespace or repeat columns. Self-links, ambiguous links and missing targets are reported and omitted. The parser drops cycle-closing links and flags both endpoints. Duplicate edges coalesce. |
| Created, Updated, Resolved, Due date | ISO or day-first dates such as `2026-01-12`, `12/Jan/26 4:30 PM` or `12/01/2026`. An absent time zone means UTC. Due dates retain the calendar day. Invalid dates generate a warning. Imported history creates no observed completion events. Blocked time starts when DevLog sees the active dependency. |
| Comment | Repeat the heading, using plain text or `date;author;text`. Preserve column order. Each comment allows 6,000 characters. The DevLog CSV variant encodes author, date and text as JSON inside each quoted comment cell. |
| Unsupported fields | Review skipped and unmapped headings in the field mapping and download the exception rows. No external attachment fetches, sprint history or arbitrary custom-field storage. A compatible custom column may be explicitly mapped to a supported field. Protected columns are locked. |

The CSV limit is 8 MiB, 10,000 rows, 128 columns, 16,384 characters per cell and 15 seconds for parsing. Mapping metadata is limited to 256 KiB. Headings and mapping sources allow 160 characters. Up to 100 distinct statuses, priorities and types each and 500 people. Up to 100 comments and 100 links per row, 20,000 comments and 50,000 links per file. The UI pages through mapped values and rows. Preview and reconciliation responses include all rows within these limits.

**Review permissions before exporting.** The parser excludes rows marked restricted or uncertain by recognized visibility fields or restricted comment markers. A CSV cannot establish access controls that were omitted, translated or encoded in an unfamiliar custom format. Exclude sensitive records at the source and review the proposed board before confirming. Treat downloads and backups as private. The application renders text, ignores attachment URLs and escapes spreadsheet formula prefixes in exported CSV and reports.

## How recovery and repeated uploads work

- Preview parses a stream in memory without writing a project, job, issue or raw file. The confirmation sends the bytes again. A signed 30-minute preview binds the file, parsed result, destination choice, mapping, owner and session. A changed upload requires another preview.
- Confirmation reserves one private destination per owner, normalized hostname and Jira project key. Only validated rows receive unique identities over destination, site, source project and source ID, falling back to the source key. The receipt has one entry per input row, including exceptions. These records survive expiry of the ordinary 24-hour write receipts.
- The database stores normalized rows and a progress counter. The worker in the API process prepares 100 rows at a time using preallocated issue IDs for forward references. It checks session and access before continuing. After restart it picks up unfinished work. A paused or failed job requires explicit action. Unfinished uploads expire 24 hours after confirmation. Cleanup runs when a worker is available. Cancelling releases the reservation, removes staging and mapping, and retains a cancelled summary.
- The final transaction assigns a range of DL numbers and writes the isolated project, cards, comments and receipt together. A competing cancellation either succeeds before commit or reports that the job finished. A failed final transaction exposes no partial board. This step must fit the database transaction limits. High latency, large discussions and simultaneous writers can increase processing time. Rehearse a representative restore before increasing limits.
- Completed rows keep the identity, digest, source-to-DL mapping, result and reasons. Temporary payloads are removed. Native DL numbers stay unique. A Jira alias of DL-123 and a native DL-123 both appear in authorized global search. New, changed, deleted or locally modified identities on a repeat are reported for review. Replays never append new rows, overwrite edits or recreate removed cards. The comparison is downloadable while open. The original receipt stays available.
- Rollback keeps edited and reviewed issues, later team work and their connected parents, children and dependencies. This conservative rule avoids breaking a human edit through an indirect deletion. The project, receipt and tombstones remain. Explicit project deletion cascades to import jobs and mappings. See [storage and recovery](operations.md#jira-transfer-storage-and-recovery) for backups.

## Taking data out

The current owner can export a consistent project snapshot. Both formats are limited to 64 MiB. **JSON** includes workflow, labels, issue fields, original keys, relationships, discussion text, dates and attribution. **CSV** uses source keys on a consistently imported board and native keys on a mixed one. It includes repeated label and comment columns, a DevLog format marker and an original-key column. A CSV requiring more than 128 columns is refused. Use JSON for wider discussions.

Export excludes account credentials, access settings, private saved views, invitations, import mappings and full activity or review history. Text can still contain personal information. CSV is intended for inspection and remapping within the import limits. A fresh CSV transfer creates new identities. It cannot reproduce every detail of a backup. JSON is a structured download with no JSON upload path. The [export tests](../devlog/server/test/export.test.js) exercise a disposable CSV round trip, including formulas as text, multiline content, labels, inline and external comments and issue links.

## Measured migration rehearsal

From `devlog/server`, run `node scripts/import-benchmark.js` with dependencies installed, MongoDB Database Tools on PATH and the MongoDB 8.0.12 binary available. The script starts a fresh disposable replica set for each size. It uses one authenticated HTTP client, the automatic worker, a 250 ms polling interval and a separate restore database. No configured application database or Redis is used.

| Synthetic rows | File bytes | Preview | Confirm through receipt | Imported | Comments | Dump and restore | Replay after restore |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 175,885 | 144 ms | 1,612 ms | 997 | 198 | 1,104 ms | 128 ms |
| 10,000 | 1,785,991 | 789 ms | 8,882 ms | 9,997 | 1,998 | 1,426 ms | 626 ms |

These are single observations per size on a shared Debian x86-64 host, AMD EPYC 9V74, nine visible CPUs, Node 24.24.0, local loopback, warmed app and no added network delay. Confirmation took 263 and 1,754 ms of the respective totals. Startup, sign-in and file generation are outside the timings. No percentile or production SLA follows from one run.

[Paused at row 500 on mobile](transfer/paused-mobile.png) · [1,000-row reconciliation with exceptions](transfer/receipt-exceptions.png) · [Browser test](../devlog/server/e2e/transfer-progress.spec.js)

Both runs rejected two duplicate-key rows and excluded one restricted row. Four imported rows carried unresolved references, including an unmapped person, missing parent and cyclic dependency. The fixture includes repeated comment columns, Unicode, quotes and an unsupported attachment. Counts across all eleven collections and every receipt row matched after restore. Both replays classified all imported issues as unchanged. JSON contained every imported issue. The independent [interruption test](../devlog/server/test/import.test.js) stops after 200 of 1,000 rows, reconnects, checks repeated confirmation and worker races, expires ordinary receipts, verifies a changed source and a local edit, and keeps the edited card while removing 996 untouched cards.

### Repeatability on the published implementation

Repeated the same benchmark five times per size on [f04fe30](https://github.com/Shubham-Padkonde/Devlog/commit/f04fe3066c6e036dbfd8736a45f8a0c92a5b71ab), with fresh disposable databases. Each cell shows the median and observed range in milliseconds. These are end-to-end measurements including HTTP, database work and polling.

| Rows | Preview | Confirm through receipt | Dump and restore | Replay |
| ---: | ---: | ---: | ---: | ---: |
| 1,000 | 167 (111–491) | 1,636 (991–2,434) | 636 (588–1,090) | 199 (91–330) |
| 10,000 | 880 (379–1,442) | 9,689 (8,243–11,730) | 1,884 (1,244–3,309) | 865 (588–1,174) |

All ten runs reproduced the issue and exception counts above. No extra records appeared on replay. Five observations per size describe variability on this host and are too few to characterize the tail of a production workload.

## Corrections after the first migration rehearsal

- Deleting the destination or cancelling an import invalidates earlier confirmations, including previews from before the first job existed. The ordinary 24-hour receipt store keeps only a hashed scope, random generation and time for this purpose. The 30-minute preview must be started again. The actual import ledger remains independent of those receipts.
- The admission transaction records an estimated recovery reservation in each pending job. A shared write on the DL sequence serializes reservations without allocating an issue number. Resume and final publication check the budget again. Insufficient headroom pauses publication. Existing staging bytes are counted once. A database statistic and an estimate do not guarantee space for unrelated future writes.
- Map Assignee ID and Reporter ID as well as names. Identified accounts with matching labels remain separate and a name-only occurrence ambiguous with an identified account stays unmapped. Without IDs, ask the source owner to disambiguate duplicate names before mapping. The importer never matches existing users by name automatically.
- In marked mixed-board CSVs the Issue key links rows. Original key restores the Jira alias independently, including an explicit blank for a native card. A second upload lists previously imported identities with no validated match separately, including their old DL links. Check exceptions and Jira export filters. A missing identity never causes a deletion.
- The CSV download checks the actual bytes with the upload parser. A file that exceeds import limits or would lose records requires explicit approval for that exact file. For example 100 comments can fit, while 101 require editing before re-import. JSON is the structured alternative. The 128-column and 64 MiB export ceilings remain hard stops.
