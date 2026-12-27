const mongoose = require('mongoose');
const { test, expect, button, field, post, live, url, headers } = require('./team')(
  'Priya', 'Alex', { Priya: { timezoneId: 'America/Los_Angeles' }, Alex: { timezoneId: 'Asia/Kolkata' } },
  { isolateApp: true }
);
const link = (page, name) => page.getByRole('link', { name, exact: true });
const region = (page, name) => page.getByRole('region', { name, exact: true });
const plan = (page, key) => page.getByRole('button', { name: new RegExp('^Plan ' + key + ' · ') });
const dialog = (page) => page.getByRole('dialog');
const fits = async (page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
const narrow = { width: 360, height: 780 };

async function enable(team) {
  const page = team.owner.page;
  await page.goto(team.board);
  await live(page);
  await link(page, 'Planning').click();
  await button(page, 'Enable sprints').click();
  await expect(region(page, 'Backlog')).toBeVisible();
  await live(page);
  return page;
}

async function create(page, name, goal, points) {
  const modal = dialog(page);
  await button(page, 'New sprint').click();
  await field(modal, 'Sprint name').fill(name);
  await field(modal, 'Goal').fill(goal);
  await field(modal, 'Start date').fill('2026-12-21');
  await field(modal, 'Duration (days)').fill('10');
  await expect(field(modal, 'End date')).toHaveValue('2026-12-30');
  if (points) await field(modal, 'Capacity (points)').fill(points);
  await button(modal, 'Create sprint').click();
  await expect(region(page, 'Sprint overview')).toContainText(goal);
  await live(page);
  return field(page, 'Sprint').inputValue();
}

async function submit(page, action) {
  await button(dialog(page), action).click();
  await expect(dialog(page)).toHaveCount(0);
  await live(page);
}

async function verifyReport(page) {
  const counts = page.getByRole('group', { name: 'Sprint scope' });
  await expect(counts.locator('strong')).toHaveText(['8', '1', '1', '6', '2']);
  await expect(counts.locator('button > span')).toHaveText(['Committed', 'Added', 'Removed', 'Completed', 'Carryover']);
}

test('commit eight, add one, remove one, deliver six and carry two without rewriting the closed report', async ({ team }) => {
  const owner = team.owner.page;
  const titles = ['Restore saved carts', 'Offer guest checkout', 'Group deliveries', 'Show order history',
    'Retry a failed payment', 'Validate postcodes', 'Explain fees', 'Update receipt layout', 'Offline checkout'];
  const cards = [];
  for (const [i, title] of titles.entries()) {
    cards.push(await post(owner, 'issues', {
      projectId: team.project._id, title, type: i % 3 === 0 ? 'Story' : 'Task',
      assignee: i % 3 === 2 ? null : i % 2 ? team.owner.user._id : team.member.user._id,
    }));
  }
  const page = await enable(team);
  const modal = dialog(page);
  const next = await create(page, 'Order tracking', 'Show parcel updates in the app');
  const current = await create(page, 'Checkout reliability', 'Recover carts and complete payments on mobile', '20');
  const backlog = region(page, 'Backlog');
  const sprint = region(page, 'Sprint issues');
  for (const issue of cards.slice(0, 8)) await field(backlog, 'Select ' + issue.issueId).check();
  await button(backlog, 'Plan 8').click();
  await modal.getByRole('combobox', { name: 'Destination', exact: true }).selectOption(current);
  await field(modal, 'Set story points for each issue').check();
  await field(modal, 'Story points').fill('3');
  await field(modal, 'Set effort for each issue').check();
  await field(modal, 'Effort (hours)').fill('2.5');
  await submit(page, 'Apply changes');
  await expect(sprint.locator('.plan-row')).toHaveCount(8);
  await expect(region(page, 'Sprint overview')).toContainText('4 pts over capacity');
  await expect(region(page, 'Sprint overview')).toContainText('24 / 20 pts · 20 h');
  await button(page, 'Edit sprint').click();
  await field(modal, 'Capacity (points)').fill('26');
  await submit(page, 'Save changes');
  await button(page, 'Start sprint').click();
  await submit(page, 'Start sprint');
  await expect(button(page, 'Complete sprint')).toBeVisible();
  await plan(backlog, cards[8].issueId).click();
  await modal.getByRole('combobox', { name: 'Destination', exact: true }).selectOption(current);
  await submit(page, 'Apply changes');
  await expect(sprint.locator('.plan-row')).toHaveCount(9);
  await plan(sprint, cards[7].issueId).click();
  await modal.getByRole('combobox', { name: 'Destination', exact: true }).selectOption('backlog');
  await submit(page, 'Apply changes');
  await expect(sprint.locator('.plan-row')).toHaveCount(8);
  await button(sprint, cards[0].title).click();
  await field(modal, 'Status').selectOption('done');
  await expect(page.locator('.sprint-load')).toContainText('1 of 8 done');
  await button(modal, 'Close').click();
  const member = team.member.page;
  const rows = await Promise.all(cards.slice(1, 6).map(async (issue) => {
    const { __v } = await (await member.request.get(url + '/api/issues/' + issue._id)).json();
    return { id: issue._id, expectedVersion: __v };
  }));
  await post(member, 'issues/bulk', { projectId: team.project._id, items: rows, change: { status: 'done' } });
  await expect(region(page, 'Sprint overview')).toContainText('6 of 8 done');
  await live(page);
  await button(page, 'Complete sprint').click();
  await expect(modal.getByRole('combobox', { name: 'Unfinished work', exact: true })).toHaveValue('');
  await button(modal, 'Complete sprint').click();
  await expect(modal).toBeVisible();
  await modal.getByRole('combobox', { name: 'Unfinished work', exact: true }).selectOption(next);
  await submit(page, 'Complete sprint');
  await verifyReport(page);
  const history = page.url();
  await link(page, 'Planning').click();
  await expect(sprint.locator('.plan-row')).toHaveCount(2);
  for (const card of [cards[6], cards[8]]) await expect(sprint).toContainText(card.title);
  await link(page, 'Board').click();
  await page.locator('.card').filter({ hasText: cards[0].title }).click();
  await field(modal, 'Status').selectOption('backlog');
  await expect(field(modal, 'Status')).toHaveValue('backlog');
  await button(modal, 'Close').click();
  await live(page);
  await button(page, 'Workflow').click();
  await field(modal, 'Column 1').fill('Intake');
  await button(modal, 'Remove column 4').click();
  await modal.getByRole('combobox', { name: 'Move issues from Done', exact: true }).selectOption('review');
  await submit(page, 'Save workflow');
  await page.goto(history);
  await page.reload();
  await verifyReport(page);
  await link(page, 'Planning').click();
  await button(page, 'Settings').click();
  await submit(page, 'Turn off sprints');
  await expect(button(page, 'Enable sprints')).toBeVisible();
  await link(page, 'Reports').click();
  await verifyReport(page);
});

test('a member can order and group issues, sees stale edits and loses planning controls on a live downgrade', async ({ team }) => {
  const owner = team.owner.page;
  const member = team.member.page;
  const epic = await post(owner, 'issues', { projectId: team.project._id, title: 'Mobile payments', type: 'Epic' });
  await post(owner, 'issues/' + team.issue._id + '/links', {
    kind: 'parent', target: epic._id, expectedVersion: team.issue.__v,
  });
  await enable(team);
  await member.goto(team.board);
  await link(member, 'Planning').click();
  await live(member);
  await expect(button(member, 'New sprint')).toHaveCount(0);
  const list = region(member, 'Backlog');
  const rows = list.locator('.plan-link');
  await expect(rows).toHaveText([team.issue.title, epic.title]);
  const handle = button(list, 'Reorder ' + team.issue.issueId);
  await handle.press('Space');
  await member.keyboard.press('ArrowDown');
  await member.keyboard.press('Space');
  await expect(rows).toHaveText([epic.title, team.issue.title]);
  await live(member);
  await expect(handle).toBeFocused();
  await field(list, 'Select ' + epic.issueId).check();
  await button(member, 'Group by epic').click();
  await expect(list.locator('h3')).toHaveText([epic.issueId + ' · ' + epic.title]);
  await expect(handle).toHaveCount(0);
  await field(member, 'Find issues').fill('Mobile');
  await expect(rows).toHaveText([epic.title]);
  await button(member, 'Clear search').click();
  await button(member, 'Group by epic').click();
  await expect(field(list, 'Select ' + epic.issueId)).not.toBeChecked();
  await expect(button(list, 'Plan 1')).toHaveCount(0);
  await member.setViewportSize(narrow);
  await fits(member);
  await plan(list, epic.issueId).click();
  await field(dialog(member), 'Story points').fill('5.5');
  await plan(owner, epic.issueId).click();
  await field(dialog(owner), 'Story points').fill('8');
  await submit(owner, 'Apply changes');
  await expect(dialog(member).getByRole('alert')).toContainText('The project changed');
  await expect(button(dialog(member), 'Apply changes')).toBeDisabled();
  await button(dialog(member), 'Cancel').click();
  await expect(plan(list, epic.issueId)).toContainText('8 pts');
  await plan(list, epic.issueId).click();
  const path = url + '/api/projects/' + team.project._id;
  const getRevision = async () => (await (await owner.request.get(path + '/planning')).json()).projectRevision;
  const user = url + '/api/' + team.members + '/' + team.member.user._id;
  const downgraded = await owner.request.put(user, {
    headers, data: { role: 'viewer', expectedRevision: await getRevision() },
  });
  expect(downgraded.ok()).toBe(true);
  await expect(dialog(member)).toHaveCount(0);
  await expect(plan(list, epic.issueId)).toHaveCount(0);
  await expect(rows).toHaveCount(2);
  const revoked = await owner.request.delete(user, { headers, data: { expectedRevision: await getRevision() } });
  expect(revoked.ok()).toBe(true);
  await expect(member.getByText('Project unavailable')).toBeVisible();
  await expect(member.locator('body')).not.toContainText(epic.title);
});

test('mobile planning orders across pages and moves issues to a sprint without a pointer drag', async ({ team }) => {
  // Seed the isolated database before opening the browser. Test navigation
  // and real planning writes without spending the write quota on fixtures.
  await mongoose.model('Issue').insertMany(Array.from({ length: 50 }, (_, i) => ({
    project: team.project._id, reporter: team.owner.user._id, order: i + 2,
    issueId: 'DL-' + (10000 + i), title: 'Account settings task ' + (i + 1),
  })));
  const page = await enable(team);
  const modal = dialog(page);
  const backlog = region(page, 'Backlog');
  await page.setViewportSize(narrow);
  const sprint = await create(page, 'Account settings', 'Allow members to update their email', '12');
  await expect(backlog.locator('.plan-row')).toHaveCount(50);
  await plan(backlog, team.issue.issueId).click();
  await modal.getByRole('combobox', { name: 'Position' }).selectOption('after');
  await submit(page, 'Apply changes');
  await button(backlog, 'Next page').click();
  await expect(backlog.locator('.plan-link')).toHaveText([team.issue.title]);
  // First-page navigation remains usable even before the tail becomes empty.
  await button(backlog, 'First page').click();
  await expect(backlog.locator('.plan-row')).toHaveCount(50);
  await button(backlog, 'Next page').click();
  await expect(backlog.locator('.plan-link')).toHaveText([team.issue.title]);
  await plan(backlog, team.issue.issueId).click();
  await modal.getByRole('combobox', { name: 'Destination' }).selectOption(sprint);
  await field(modal, 'Story points').fill('0');
  await field(modal, 'Effort (hours)').fill('0.25');
  await submit(page, 'Apply changes');
  // The summary now says there are only 50 issues. The former second
  // page must recover automatically, without a click on an empty state.
  await expect(backlog.locator('.plan-row')).toHaveCount(50);
  await expect(backlog.locator('.plan-link').first()).toHaveText('Account settings task 1');
  await expect(button(backlog, 'Next page')).toHaveCount(0);
  await button(page, 'Sprint issues').click();
  await expect(region(page, 'Sprint issues')).toContainText('0 pts · 0.25 h');
  await fits(page);
  await page.setViewportSize({ width: 1400, height: 960 });
  await handleDrag(page, backlog, region(page, 'Sprint issues'), team.issue.issueId);
  await expect(backlog.locator('.plan-row')).toHaveCount(49);
  await expect(region(page, 'Sprint issues').locator('.plan-row')).toHaveCount(2);
});

async function handleDrag(page, from, to, target) {
  const source = from.getByRole('button', { name: /^Reorder/ }).first();
  const against = button(to, 'Reorder ' + target);
  const start = await source.boundingBox();
  const end = await against.boundingBox();
  await page.mouse.move(start.x + 8, start.y + 12);
  await page.mouse.down();
  await page.mouse.move(start.x + 20, start.y + 12, { steps: 5 });
  await page.mouse.move(end.x + 12, end.y + 12, { steps: 15 });
  await page.mouse.up();
}

async function reorder(page, issueId, key) {
  const grip = button(region(page, 'Backlog'), 'Reorder ' + issueId);
  await grip.press('Space');
  await page.keyboard.press(key);
  await page.keyboard.press('Space');
}

const planningApi = '**/api/projects/*/planning';
function pauseWrites(page) {
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const requests = [];
  const installed = page.route(planningApi, async route => {
    const request = route.request();
    if (request.method() === 'POST') {
      requests.push(request.postDataJSON());
      started.resolve();
      await resume.promise;
    }
    await route.continue();
  });
  return { started: started.promise, resume: resume.resolve, requests, installed };
}

test('pending reorder protects the next dialog, refresh and consecutive keyboard moves', async ({ team }) => {
  const next = await post(team.owner.page, 'issues', { projectId: team.project._id, title: 'Second' });
  const page = await enable(team);
  const list = region(page, 'Backlog');
  const grip = button(list, 'Reorder ' + team.issue.issueId);
  const rows = list.locator('.plan-link');
  const wait = pauseWrites(page);
  await wait.installed;
  const refresh = Promise.withResolvers();
  const reading = Promise.withResolvers();
  await page.route(planningApi + '/items?*', async route => {
    reading.resolve();
    await refresh.promise;
    await route.continue();
  });
  try {
    await reorder(page, team.issue.issueId, 'ArrowDown');
    await wait.started;
    await expect(grip).toBeDisabled();
    await expect(page.locator('.plan-controls')).toContainText('Saving');
    await handleDrag(page, list, list, next.issueId);
    expect(wait.requests).toHaveLength(1);
    await button(page, 'New sprint').click();
    const modal = dialog(page);
    await expect(modal).toBeVisible();
    await expect(grip).toHaveAttribute('aria-disabled', 'true');
    await expect(field(modal, 'Sprint name')).toBeEditable();
    await field(modal, 'Sprint name').fill('Keep this draft');
    wait.resume();
    await reading.promise;
    await expect(page.getByText('Plan updated', { exact: true })).toBeVisible();
    await expect(modal).toBeVisible();
    await expect(field(modal, 'Sprint name')).toHaveValue('Keep this draft');
    await button(modal, 'Cancel').click();
    await expect(grip).toHaveAttribute('aria-disabled', 'true');
    await expect(page.locator('.plan-controls')).toContainText('Refreshing');
    await grip.press('Space');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Space');
    expect(wait.requests).toHaveLength(1);
    refresh.resolve();
    await live(page);
    await expect(grip).toBeEnabled();
    await expect(rows).toHaveText([next.title, team.issue.title]);
    await reorder(page, team.issue.issueId, 'ArrowUp');
    await expect(rows).toHaveText([team.issue.title, next.title]);
    await live(page);
    await expect(grip).toBeFocused();
    expect(wait.requests.map(r => r.expectedRevision)).toEqual([
      wait.requests[0].expectedRevision, wait.requests[0].expectedRevision + 1,
    ]);
  } finally {
    wait.resume();
    refresh.resolve();
  }
});

test('duplicate sprint names have distinct destinations, carryover and safe cancellation', async ({ team }) => {
  const page = await enable(team);
  const modal = dialog(page);
  const issue = team.issue;
  const one = await create(page, 'Catalog', 'Track new editions');
  const two = await create(page, 'Catalog', 'Check prices');
  const three = await create(page, 'Catalog', 'Ship the catalog');
  const sprint = field(page, 'Sprint');
  const label = (select, id) => select.locator('option[value="' + id + '"]');
  for (const id of [one, two, three]) {
    await expect(label(sprint, id)).toContainText('#' + id.slice(-6));
    await expect(label(sprint, id)).toContainText('2026-12-21 – 2026-12-30');
  }
  await plan(page, issue.issueId).click();
  const destination = modal.getByRole('combobox', { name: 'Destination', exact: true });
  await expect(label(destination, three)).toContainText('#' + three.slice(-6));
  await destination.selectOption(three);
  await submit(page, 'Apply changes');
  await button(page, 'Start sprint').click();
  await expect(modal).toContainText('#' + three.slice(-6));
  await submit(page, 'Start sprint');
  await button(page, 'Complete sprint').click();
  const target = modal.getByRole('combobox', { name: 'Unfinished work', exact: true });
  await expect(label(target, one)).toContainText('#' + one.slice(-6));
  await expect(label(target, two)).toContainText('#' + two.slice(-6));
  await target.selectOption(two);
  if (process.env.PLANNING_EVIDENCE) {
    await page.screenshot({ path: process.env.PLANNING_EVIDENCE + '/carryover.png' });
  }
  await submit(page, 'Complete sprint');
  await link(page, 'Planning').click();
  await sprint.selectOption(two);
  await expect(region(page, 'Sprint issues')).toContainText(issue.title);
  await expect(button(page, 'Cancel sprint')).toHaveCount(0);
  await sprint.selectOption(one);
  await expect(region(page, 'Sprint issues')).toContainText('No issues planned');
  const extra = await post(page, 'issues', { projectId: team.project._id, title: 'Unscheduled edition' });
  await plan(page, extra.issueId).click();
  await destination.selectOption(one);
  await submit(page, 'Apply changes');
  await button(page, 'Cancel sprint').click();
  await expect(modal).toContainText('#' + one.slice(-6));
  if (process.env.PLANNING_EVIDENCE) {
    await page.screenshot({ path: process.env.PLANNING_EVIDENCE + '/cancel.png' });
  }
  await button(modal, 'Keep sprint').click();
  await expect(region(page, 'Sprint issues')).toContainText(extra.title);
  await button(page, 'Cancel sprint').click();
  await submit(page, 'Cancel sprint');
  await expect(label(sprint, one)).toHaveCount(0);
  await expect(region(page, 'Backlog')).toContainText(extra.title);
  await expect(region(page, 'Sprint issues')).toContainText(issue.title);
  await page.reload();
  await expect(region(page, 'Sprint issues')).toContainText(issue.title);
});

test('a failed move and a real revision conflict preserve the server order and allow retry', async ({ team }) => {
  const title = 'Review changes';
  await post(team.owner.page, 'issues', { projectId: team.project._id, title });
  const page = await enable(team);
  const { issue } = team;
  const rows = region(page, 'Backlog').locator('.plan-link');
  const grip = button(page, 'Reorder ' + issue.issueId);
  await page.route(planningApi, route => route.request().method() === 'POST'
    ? route.fulfill({ status: 503, json: { message: 'Save unavailable. Please retry.' } })
    : route.continue());
  await reorder(page, issue.issueId, 'ArrowDown');
  await expect(page.getByText('Save unavailable. Please retry.', { exact: true })).toBeVisible();
  await expect(rows).toHaveText([issue.title, title]);
  await expect(grip).toBeEnabled();
  await page.unroute(planningApi);
  const wait = pauseWrites(page);
  await wait.installed;
  const stale = page.waitForResponse(r =>
    r.url().endsWith('/planning') && r.request().method() === 'POST' && r.status() === 409);
  const remote = 'Added by another planner';
  try {
    await reorder(page, issue.issueId, 'ArrowDown');
    await wait.started;
    await post(team.member.page, 'issues', { projectId: team.project._id, title: remote });
  } finally {
    wait.resume();
  }
  await stale;
  await expect(page.getByText('Planning changed. Refresh and try again.')).toBeVisible();
  await expect(rows).toHaveText([issue.title, title, remote]);
  await live(page);
  await expect(grip).toBeEnabled();
  await reorder(page, issue.issueId, 'ArrowDown');
  await expect(rows).toHaveText([title, issue.title, remote]);
  await live(page);
  await page.reload();
  await expect(rows).toHaveText([title, issue.title, remote]);
});

test('decimal capacity distinguishes a known zero, an unknown estimate and one hundredth over budget', async ({ team }) => {
  const projectId = team.project._id;
  const cards = [team.issue];
  for (const title of ['Second', 'Known zero', 'Unknown']) {
    cards.push(await post(team.owner.page, 'issues', { projectId, title }));
  }
  const page = await enable(team);
  const modal = dialog(page);
  const sprint = await create(page, 'Small fixes', 'Polish line items', '0.30');
  const overview = region(page, 'Sprint overview');
  for (const [i, value] of ['0.10', '0.20', '0', ''].entries()) {
    await plan(page, cards[i].issueId).click();
    await modal.getByRole('combobox', { name: 'Destination', exact: true }).selectOption(sprint);
    await field(modal, 'Story points').fill(value);
    await field(modal, 'Effort (hours)').fill(value);
    await submit(page, 'Apply changes');
  }
  await expect(overview).toContainText('0.3 / 0.3 pts · 0.3 h');
  await expect(overview).toContainText('1 unestimated');
  await expect(overview.locator('.sprint-warning')).toHaveCount(0);
  await plan(page, cards[2].issueId).click();
  await field(modal, 'Story points').fill('0.01');
  await submit(page, 'Apply changes');
  await expect(overview).toContainText('0.01 pts over capacity');
  await button(page, 'Start sprint').click();
  await expect(modal).toContainText('The plan exceeds your 0.3 point capacity.');
  await button(modal, 'Cancel').click();
});

test('zero carryover needs no destination and leaves an unrelated sprint cancellable', async ({ team }) => {
  const page = await enable(team);
  const modal = dialog(page);
  const next = await create(page, 'Next', 'Prepare the next edition');
  const sprint = await create(page, 'Current', 'Publish this edition');
  await plan(page, team.issue.issueId).click();
  await modal.getByRole('combobox', { name: 'Destination' }).selectOption(sprint);
  await submit(page, 'Apply changes');
  await button(page, 'Start sprint').click();
  await submit(page, 'Start sprint');
  await button(region(page, 'Sprint issues'), team.issue.title).click();
  await field(modal, 'Status').selectOption('done');
  await expect(region(page, 'Sprint overview')).toContainText('1 of 1 done');
  await button(modal, 'Close').click();
  await button(page, 'Complete sprint').click();
  await expect(modal).toContainText('0 unfinished');
  await expect(modal.getByRole('combobox')).toHaveCount(0);
  if (process.env.PLANNING_EVIDENCE) {
    await expect(page.getByText('Sprint started', { exact: true })).toHaveCount(0);
    await page.screenshot({ path: process.env.PLANNING_EVIDENCE + '/zero-carryover.png' });
  }
  await submit(page, 'Complete sprint');
  await expect(page.getByRole('group', { name: 'Sprint scope' }).locator('strong')).toHaveText(['1','0','0','1','0']);
  await link(page, 'Planning').click();
  await expect(field(page, 'Sprint')).toHaveValue(next);
  await button(page, 'Cancel sprint').click();
  await submit(page, 'Cancel sprint');
  await expect(field(page, 'Sprint')).toHaveCount(0);
});

test('filtered pages clamp independently after a local move and a remote grouped move on mobile', async ({ team }) => {
  // Both lists always have more than 50 rows. Only the matching subset shrinks.
  const project = team.project._id;
  const sprint = await mongoose.model('Sprint').create({
    project, name: 'Catalog', goal: 'Ship new titles', startDate: '2026-12-01', endDate: '2026-12-14',
  });
  await mongoose.model('Issue').insertMany(Array.from({ length: 104 }, (_, i) => ({
    project, reporter: team.owner.user._id, order: i + 2, sprint: i < 52 ? sprint._id : null,
    issueId: 'DL-' + (20000 + i), title: (i % 52 === 51 ? 'Unrelated ' : 'Catalog ') + i,
  })));
  const page = await enable(team);
  const backlog = region(page, 'Backlog');
  const planned = region(page, 'Sprint issues');
  await page.getByPlaceholder('Find issues').fill('Catalog');
  await expect(backlog.locator('.count')).toHaveText('51');
  await expect(planned.locator('.count')).toHaveText('51');
  for (const list of [backlog, planned]) {
    await button(list, 'Next page').click();
    await expect(list.locator('.plan-row')).toHaveCount(1);
  }
  await plan(backlog, 'DL-20102').click();
  await dialog(page).getByRole('combobox', { name: 'Destination' }).selectOption(sprint.id);
  await submit(page, 'Apply changes');
  await expect(backlog.locator('.plan-row')).toHaveCount(50);
  await expect(planned.locator('.plan-link')).toHaveText(['Catalog 50', 'Catalog 102']);
  await button(page, 'Group by epic').click();
  await page.setViewportSize(narrow);
  await button(page, 'Sprint issues').click();
  await button(planned, 'Next page').click();
  await expect(planned.locator('.plan-row')).toHaveCount(2);
  const route = 'projects/' + project + '/planning';
  const { items, projectRevision } = await (await team.member.page.request.get(
    url + '/api/' + route + '/items?sprint=' + sprint.id + '&q=Catalog&group=epic&page=2')).json();
  await post(team.member.page, route, {
    action: 'plan', expectedRevision: projectRevision, change: { sprint: null },
    items: items.map(i => ({ id: i._id, expectedVersion: i.__v })),
  });
  await expect(planned.locator('.plan-row')).toHaveCount(50);
  await expect(button(planned, 'Next page')).toHaveCount(0);
  await button(page, 'Backlog').click();
  await expect(backlog.locator('.count')).toHaveText('52');
  await expect(backlog.locator('.plan-pagination')).toContainText('Page 1 of 2');
  await fits(page);
  if (process.env.PLANNING_EVIDENCE) {
    await page.getByPlaceholder('Find issues').scrollIntoViewIfNeeded();
    await page.screenshot({ path: process.env.PLANNING_EVIDENCE + '/filtered-mobile.png' });
  }
});
