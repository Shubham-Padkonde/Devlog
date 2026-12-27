const { test, expect, button, field, live, headers, post, url } = require('./team')('Priya', 'Sam');

test('Kanban release scope, blockers, linked notes and loss of write access across two live browsers', async ({ team }) => {
  const { page } = team.owner;
  const member = team.member.page;
  const projectId = team.project._id;
  const path = url + '/projects/' + projectId;
  const revision = async () => (await (await page.request.get(url + '/api/projects/' + projectId)).json()).revision;
  const rename = await page.request.put(url + '/api/projects/' + projectId, {
    headers, data: { name: 'Atlas Studio', expectedRevision: await revision() },
  });
  expect(rename.ok()).toBe(true);
  const card = (title, type, status) => post(page, 'issues', { projectId, title, type, status });
  const epic = await card('Offline workspace', 'Epic', 'in-progress');
  const blocker = await card('Approve sync conflict policy', 'Task', 'review');
  const story = await card('Reopen recent files without a connection', 'Story', 'review');
  const fix = await card('Retain unsent changes on reconnect', 'Bug', 'done');
  const docs = await card('Add a guide to local drafts', 'Task', 'done');
  await post(page, 'issues/' + story._id + '/links', {
    kind: 'blockedBy', target: blocker._id, expectedVersion: story.__v,
  });
  await page.goto(path + '/planning?tab=releases');
  await live(page);
  await button(page, 'New release').click();
  const dialog = page.getByRole('dialog');
  await field(dialog, 'Release name').fill('Atlas 2.4');
  await field(dialog, 'Description').fill('Save drafts locally and recover work when the connection returns.');
  await dialog.getByRole('combobox', { name: 'Release owner' }).selectOption(team.member.user._id);
  await field(dialog, 'Target date (UTC)').fill('2025-10-31');
  await button(dialog, 'Create release').click();
  await expect(page.getByText('Overdue', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/tab=releases&release=[a-f0-9]{24}$/);
  await live(page);
  await member.goto(page.url());
  await live(member);
  await expect(button(member, 'New release')).toHaveCount(0);
  await button(member, 'Add issues').click();
  const toggle = (browser, card) => browser.getByRole('checkbox', { name: 'Select ' + card.issueId, exact: true });
  await toggle(member, epic).focus();
  await member.keyboard.press('Space');
  for (const item of [story, fix, docs]) await toggle(member, item).check();
  await button(member, 'Add to release (4)').click();
  await expect(page.getByText('2 of 4 done')).toBeVisible();
  await expect(page.getByRole('link', { name: /Approve sync conflict policy/ })).toBeVisible();
  await page.reload();
  await live(page);
  await expect(button(page, 'Blocked (1)')).toBeVisible();
  if (process.env.RELEASE_EVIDENCE) {
    await page.screenshot({ path: process.env.RELEASE_EVIDENCE + '/release.png', fullPage: true });
  }
  await button(page, 'Blocked (1)').click();
  await expect(toggle(page, epic)).toHaveCount(0);
  await expect(toggle(page, story)).toBeVisible();
  await button(page, 'Release notes').click();
  await expect(page.getByRole('link', { name: /Retain unsent changes/ }))
    .toHaveAttribute('href', '/projects/' + projectId + '/board?issue=' + fix._id);
  await expect(page.getByRole('link', { name: /Offline workspace/ })).toHaveCount(0);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await button(page, 'Copy notes').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('board?issue=' + docs._id);
  await member.setViewportSize({ width: 370, height: 800 });
  await expect(toggle(member, epic)).toBeVisible();
  expect(await member.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await toggle(member, epic).check();
  await button(member, 'Remove from release (1)').click();
  await expect(page.getByText('2 of 3 done')).toBeVisible();
  const demote = await page.request.put(url + '/api/' + team.members + '/' + team.member.user._id, {
    headers, data: { expectedRevision: await revision(), role: 'viewer' },
  });
  expect(demote.ok()).toBe(true);
  await expect(member.getByText('Owner · Priya')).toBeVisible();
  await expect(button(member, 'Add issues')).toHaveCount(0);
  await expect(toggle(member, fix)).toHaveCount(0);
  await button(page, 'Edit release').click();
  await field(dialog, 'Release name').fill('Atlas 2.4.1');
  await button(dialog, 'Save release').click();
  await button(member, 'Release notes').click();
  await expect(member.getByRole('heading', { name: 'Atlas 2.4.1 · 2 completed' })).toBeVisible();
  await member.getByRole('link', { name: /Add a guide to local drafts/ }).click();
  await expect(member).toHaveURL(path + '/board?issue=' + docs._id);
});
