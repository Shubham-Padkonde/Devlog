# Release milestones

Open **Releases** from the project navigation. This works on a Kanban project with sprints turned off. Choose **New release** and enter a name, description, owner and target day. The URL identifies the project and selected release. Following it still requires project membership.

| Role | Access |
| --- | --- |
| Project owner | Create and edit milestones, choose a release owner and change scope |
| Member | Add or remove work, inspect progress and generate linked notes |
| Viewer | Read progress, follow links and copy notes |

The release owner coordinates the work. This assignment never grants extra permissions. Only an existing writer can own a release. Removing that person or changing them to a viewer transfers their releases to the project owner in the same transaction.

## Scope and readiness

**Add issues** lists work without a release, including completed issues. Search by title, native key or historical Jira key. Check individual rows or select the current page, then add the selection. To move work, remove it from the old release first. Each issue belongs to at most one release and can separately belong to a sprint. Linking an epic adds only the epic. Its children can ship on different dates.

| Value | Calculation and source |
| --- | --- |
| Scope | Count current issues with this project and release ID. Each explicitly linked epic counts once. |
| Done | Count scoped issues in the Done reporting category. For legacy cards without a category, use their original status. |
| Progress | Done divided by scope. An empty milestone has an empty bar and cannot be ready. |
| Ready | Scope is nonempty and all linked issues are Done. |
| Blocked | Count scoped issues with an open blocking interval. Each issue contributes once, even with several dependencies. The list links to each unresolved direct dependency in this project, including ones outside the milestone. |
| Overdue | The current UTC date is later than the inclusive target day and the milestone is not ready. Every viewer sees the same deadline. |

These are live checks. Removing, reopening or deleting a card updates readiness. Imported work already in Done counts toward current readiness. It creates no delivery event. The sprint history uses its own immutable facts.

**Release notes** renders the current Done cards with private issue links. An imported card qualifies only after a recorded local move from an open category to Done. Reopening removes a note until the next completion. Copying a page produces plain text and links. DevLog does not publish notes or fetch external content. Notes are a live draft, with no frozen publication history. The milestone list loads together. Scope, available work, blocked work and notes each return at most 50 issues per page.

## Consistency and recovery

The API under `/api/projects/:id/releases` checks membership on every request. A project revision protects the milestone. Each selected issue also carries its own expected version. The server checks all versions and links before committing a selection, so one conflict leaves every row untouched. Release assignment advances the issue write version while preserving the version used by reviews. A retry using the same idempotency key rechecks current permissions. After a conflict, reload and review the latest selection.

Before an approved upgrade, follow the [recovery procedure](operations.md#recover-a-snapshot) on an isolated database. Initialization adds the `releases` collection and indexes for project, target date and issue membership. An absent `issues.release` means unassigned, so existing issues need no rewrite. Check that the restored owner is a writer and that each issue references a release in its own project. Open a restored milestone and compare the scope, blockers and notes. Deleting a project removes its milestones. CSV issue transfer cannot restore milestone records.

For rollback, pause writers, retain a verified recovery point and use a compatible server that maintains ownership and release links. Keep older writers isolated until newer writes are reconciled. Dropping milestone records leaves dangling references.

Run `node --test test/releases.test.js` from `devlog/server`. The suite includes three competing writers and a 10,000-issue local HTTP fixture. After building the client, run `npx playwright test e2e/releases.spec.js` in the same directory to exercise the owner and a member concurrently, including keyboard selection, narrow layouts, copied links and loss of write access.
