const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { test, expect, button, field, headers, live, post, url } = require('./team')(
  'Nora', 'Maya', { Maya: { timezoneId: 'Asia/Kolkata' }, Nora: {}, Inez: {} }, { isolateApp: true },
);
const desktop = { width: 1360, height: 920 };
const mobile = { width: 375, height: 812 };
const link = (page, name) => page.getByRole('link', { name, exact: true });
const guide = page => page.getByRole('region', { name: 'Getting started' });

async function evidence(page, name) {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll('.inbox-page,.getting-started,dialog[open]')].every(el => el.scrollWidth <= el.clientWidth))).toBe(true);
  if (process.env.PILOT_EVIDENCE) {
    await page.screenshot({ path: process.env.PILOT_EVIDENCE + '/' + name + '.png', animations: 'disabled' });
  }
  if (process.env.PILOT_AXE_PATH) {
    await page.evaluate(readFileSync(process.env.PILOT_AXE_PATH, 'utf8'));
    const violations = await page.evaluate(async () => (await window.axe.run()).violations.map(
      v => ({ id: v.id, nodes: v.nodes.map(n => [n.target, n.failureSummary]) })));
    expect(violations, name).toEqual([]);
  }
}

test('timed first project from registration through first issue and board, default Kanban', async ({ team }) => {
  const page = await team.newPage();
  await page.setViewportSize(desktop);
  const start = performance.now();
  await page.goto(url + '/register');
  await field(page, 'Full name').fill('Asha');
  await field(page, 'Email').fill('asha.workflow@example.test');
  await field(page, 'Password').fill(randomUUID());
  await button(page, 'Create account').press('Enter');
  await expect(guide(page)).toBeVisible();
  const signedIn = performance.now();
  await button(page, 'Start empty').press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(field(dialog, 'Use sprint planning')).not.toBeChecked();
  await field(dialog, 'Project name').fill('Orbit mobile');
  await button(dialog, 'Create project').press('Enter');
  await expect(field(dialog, 'Title')).toBeVisible();
  const editing = performance.now();
  await field(dialog, 'Title').fill('Restore the offline request queue');
  await button(dialog, 'Create issue').press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(guide(page)).toContainText('Your first issue is on the board');
  const saved = performance.now();
  await link(guide(page), 'Open board').press('Enter');
  await expect(page.locator('.card')).toContainText('Restore the offline request queue');
  const ready = performance.now();
  console.log('Scripted workflow in ms', {
    registrationToBoard: Math.round(ready - start), signedInToBoard: Math.round(ready - signedIn),
    firstIssue: Math.round(saved - editing),
  });
  expect(ready - start).toBeLessThan(180000);
  await page.reload();
  await expect(page.locator('.card')).toHaveCount(1);
  const [project] = await (await page.request.get(url + '/api/projects')).json();
  expect(project.planning).toBe(false);
  expect(project.members).toHaveLength(1);
  expect(project._id).not.toBe(team.project._id);
  const update = await page.request.put(url + '/api/projects/' + project._id, {
    headers, data: { planning: true, expectedRevision: project.revision },
  });
  expect(update.status()).toBe(400);
});

test('first-login checklist, sprint choice, team invitations and recovery of a dismissed guide', async ({ team }) => {
  const { page } = await team.account('Inez');
  await page.setViewportSize(desktop);
  await page.goto(url);
  await live(page);
  await expect(link(page, 'Preview Jira CSV')).toBeVisible();
  await expect(link(page, 'Check invitations')).toBeVisible();
  await evidence(page, 'welcome');
  await button(page, 'Dismiss checklist').press('Enter');
  await page.reload();
  await expect(button(page, 'Show getting started checklist')).toBeVisible();
  await expect(guide(page)).toHaveCount(0);
  await button(page, 'Show getting started checklist').press('Enter');
  await page.setViewportSize(mobile);
  await evidence(page, 'welcome-mobile');
  await button(page, 'Start empty').click();
  const dialog = page.getByRole('dialog');
  await field(dialog, 'Project name').fill('Canopy');
  await field(dialog, 'Use sprint planning').check();
  await evidence(page, 'sprint-choice-mobile');
  await button(dialog, 'Create project').click();
  await expect(field(dialog, 'Title')).toBeVisible();
  await button(dialog, 'Close').click();
  await expect(link(guide(page), 'Plan a sprint')).toBeVisible();
  await button(guide(page), 'Invite teammate').click();
  await field(dialog, 'Account email').fill(team.member.credentials.email);
  await button(dialog, 'Send invitation').click();
  const other = team.member.page;
  await other.goto(url + '/inbox');
  await link(other, 'Project invitation').click();
  await button(other, 'Accept').click();
  await expect(other.getByRole('heading', { name: 'Canopy' })).toBeVisible();
  await expect(guide(page).locator('li').last().getByLabel('Complete')).toBeVisible();
  await button(guide(page), 'Add first issue').click();
  await field(dialog, 'Title').fill('Audit the canopy');
  await button(dialog, 'Create issue').click();
  await expect(guide(page)).toContainText('Your first issue is on the board');
  await link(guide(page), 'Plan a sprint').click();
  await expect(page.getByText('Audit the canopy')).toBeVisible();
});

const unread = async (page, n) => {
  await expect(page.locator('.inbox-title [role=status]')).toHaveText(n + ' unread');
  await expect(page.locator('#inbox-state')).toHaveText(n + ' unread notifications');
};
test('grouped notifications synchronize in two tabs, recover failed saves and disappear on revocation', async ({ team }) => {
  const { page, user } = team.member;
  const { page: owner } = team.owner;
  const second = await page.context().newPage();
  await page.setViewportSize(desktop);
  await Promise.all([page.goto(url + '/inbox'), second.goto(url + '/inbox?unread=true')]);
  await Promise.all([live(page), live(second)]);
  await unread(page, 1);
  const path = 'issues/' + team.issue._id;
  const comment = await post(owner, path + '/comments', { text: 'Check retry behavior', mentions: [user._id] });
  await post(owner, path + '/reviews', { expectedVersion: comment.__v, reviewer: user._id });
  await post(owner, 'issues', { projectId: team.project._id, title: 'Cache responses during a network interruption',
    assignee: user._id });
  await unread(page, 4);
  await unread(second, 4);
  await expect(page.getByRole('article')).toHaveCount(2);
  const grouped = page.getByRole('article', { name: /Private draft/ });
  await expect(grouped.locator('li')).toHaveCount(3);
  await expect(grouped).toContainText('Nora requested your review');
  await evidence(page, 'inbox');
  await page.getByRole('switch', { name: 'Dark mode' }).click();
  await page.setViewportSize(mobile);
  await evidence(page, 'inbox-mobile');
  await page.setViewportSize(desktop);
  const source = link(grouped, 'Nora mentioned you in a comment');
  await source.press('Enter');
  await expect(page).toHaveURL(/issue=.*&comment=/);
  await expect(page.locator('.mention-source')).toContainText('Check retry behavior');
  await page.keyboard.press('Escape');
  await expect(source).toBeFocused();
  await page.route('**/api/inbox/read', route => route.abort(), { times: 1 });
  await button(grouped, 'Mark as read').press('Enter');
  await expect(page.locator('.inbox-page [role=alert]')).toBeVisible();
  await unread(second, 4);
  await button(grouped, 'Mark as read').press('Enter');
  await unread(second, 1);
  await expect(second.getByRole('article')).toHaveCount(1);
  await button(grouped, 'Mark this notification as unread').first().click();
  await unread(second, 2);
  await button(second, 'Mark all as read').click();
  await expect(second.getByText('All caught up')).toBeVisible();
  await unread(page, 0);
  await button(page, 'Notification settings').press('Enter');
  const dialog = page.getByRole('dialog');
  await field(dialog, 'Comments on relevant work').uncheck();
  await evidence(page, 'inbox-settings');
  await button(dialog, 'Save settings').click();
  await expect(dialog).toHaveCount(0);
  await button(second, 'Notification settings').click();
  await expect(field(second.getByRole('dialog'), 'Comments on relevant work')).not.toBeChecked();
  await second.keyboard.press('Escape');
  await post(owner, path + '/comments', { text: 'Quiet update' });
  await post(owner, path + '/comments', { text: 'Important update', mentions: [user._id] });
  await unread(second, 1);
  await expect(second.getByRole('article').locator('li')).toHaveCount(1);
  expect((await owner.request.delete(url + '/api/' + team.members + '/' + user._id, { headers })).ok()).toBe(true);
  for (const tab of [page, second]) {
    await unread(tab, 0);
    await expect(tab.getByRole('article')).toHaveCount(0);
    await expect(tab.locator('body')).not.toContainText(team.issue.title);
  }
});

test('cursor paging preserves the filter, returns to the same comment, handles stale links and deletion', async ({ team }) => {
  const { page } = team.member;
  const owner = team.owner.page;
  const path = 'issues/' + team.issue._id;
  let last;
  for (let i = 0; i < 21; i++) last = await post(owner, path + '/comments', { text: 'Queue note ' + i });
  await page.goto(url + '/inbox?unread=true');
  await unread(page, 22);
  await expect(page.locator('.inbox-list li')).toHaveCount(20);
  await button(page, 'Older').press('Enter');
  await expect(page).toHaveURL(/unread=true&cursor=/);
  await expect(page.locator('.inbox-list li')).toHaveCount(2);
  const source = link(page, 'Nora left a comment');
  await source.press('Enter');
  await expect(page.locator('.mention-source')).toContainText('Queue note 0');
  await page.goBack();
  await expect(source).toBeFocused();
  await button(page, 'Newer').press('Enter');
  await expect(page.locator('.inbox-list li')).toHaveCount(20);
  await page.goto(url + '/inbox?cursor=expired');
  await button(page, 'Try again').click();
  await unread(page, 22);
  expect((await owner.request.delete(url + '/api/' + path, { headers, data: { expectedVersion: last.__v } })).status()).toBe(204);
  await unread(page, 0);
  await expect(page.getByText('No notifications yet')).toBeVisible();
});
