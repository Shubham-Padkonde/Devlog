const { columns, labelsOf } = require('../services/workflow');
const { test, expect, button, field, post, live, url, headers } = require('./team')('Priya', 'Alex');

test('keyboard commands resolve permitted results and recent items, keeping editors untouched', async ({ team }) => {
  const page = team.member.page;
  await page.goto(team.board);
  await live(page);
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Search and commands' });
  const input = field(dialog, 'Search all projects');
  await expect(input).toBeFocused();
  await input.fill(team.issue.issueId);
  await expect(dialog.getByRole('option', { name: /Private draft/ })).toBeVisible();
  await input.press('Enter');
  await expect(page).toHaveURL(team.link);
  await field(page, 'Comment').focus();
  await page.keyboard.press('Control+k');
  await expect(dialog).not.toBeVisible();
  await button(page, 'Close').click();
  await button(page, 'Search and commands').click();
  await expect(dialog.getByText('Recently opened')).toBeVisible();
  await expect(dialog.getByRole('option', { name: /Private draft/ })).toBeVisible();
  await input.fill('Go to Today');
  await expect(dialog.getByRole('option', { name: /Go to Today/ })).toBeVisible();
  await input.press('Enter');
  await expect(page).toHaveURL(url + '/today');
  await page.keyboard.press('Control+k');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
});

test('saved filters preserve private text through drawer, reload and history and support project links', async ({ team }) => {
  const page = team.owner.page;
  const other = team.member.page;
  const seen = [];
  page.on('request', (r) => seen.push(r.url()));
  await post(page, 'issues', { projectId: team.project._id, title: 'Second issue', priority: 'high' });
  await page.goto(team.board);
  await live(page);
  await button(page, 'List').click();
  await button(page, 'Filter issues').click();
  await page.getByRole('combobox', { name: 'Priority', exact: true }).selectOption('medium');
  await button(page, 'Done').click();
  await field(page, 'Search issues').fill('Private draft');
  await expect(page.locator('.row')).toHaveCount(1);
  await page.locator('.row').first().click();
  await expect(page.getByRole('dialog')).toContainText('Private draft');
  await button(page, 'Close').click();
  await page.reload();
  await expect(field(page, 'Search issues')).toHaveValue('Private draft');
  await expect(button(page, 'List')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.row')).toHaveCount(1);
  await button(page, 'Sort issues').click();
  await button(page, 'Newest first').click();
  await expect(page).toHaveURL(/sort=new/);
  await page.goBack();
  await expect(page).not.toHaveURL(/sort=new/);
  await page.goForward();
  await expect(page).toHaveURL(/sort=new/);
  await button(page, 'Saved views').click();
  await button(page, 'Save current view').click();
  await field(page, 'View name').fill('Release reviews');
  await field(page, 'Share with project members').check();
  await button(page, 'Save view').click();
  await expect(page).toHaveURL(/\?saved=[a-f0-9]{24}$/);
  const link = page.url();
  expect(seen.some((address) => /private|draft/i.test(address))).toBe(false);
  await other.goto(link);
  await live(other);
  await expect(other.locator('.row')).toHaveCount(1);
  await expect(field(other, 'Search issues')).toHaveValue('Private draft');
  await button(other, 'Saved views').click();
  await button(other, 'Pin Release reviews').click();
  await expect(button(other, 'Unpin Release reviews')).toBeVisible();
  await other.reload();
  await expect(button(other, 'Release reviews')).toBeVisible();
  await other.setViewportSize({ width: 360, height: 780 });
  await button(other, 'Filter issues').click();
  await expect(field(other, 'Due on')).toBeVisible();
  expect(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('rapid typing and long private labels stay on the current board across palette, drawer and reload', async ({ team }) => {
  const page = team.owner.page;
  const label = 'Confidential'.padEnd(30, 'x');
  const term = 'confidential delivery';
  const project = url + '/api/projects/' + team.project._id;
  const current = await (await page.request.get(project, { headers })).json();
  const setup = await page.request.put(project + '/workflow', { headers, data: {
    workflow: columns(current), labels: [...labelsOf(current), label], expectedRevision: current.revision,
  } });
  expect(setup.ok()).toBeTruthy();
  const card = await post(page, 'issues', {
    projectId: team.project._id, title: term + ' ' + 'W'.repeat(110), labels: ['Design', label],
  });
  const urls = [];
  page.on('request', (r) => urls.push(r.url()));
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto(team.board);
  await live(page);
  await button(page, 'Filter issues').click();
  const picker = page.getByRole('combobox', { name: 'Label', exact: true });
  await picker.selectOption(label);
  await button(page, 'Done').click();
  await page.keyboard.press('/');
  await page.keyboard.type(term);
  await expect(field(page, 'Search issues')).toHaveValue(term);
  await expect(page.locator('.card')).toHaveCount(1);
  await expect(page.locator('.card')).toContainText(label);
  await button(page, 'Search and commands').click();
  const palette = page.getByRole('dialog', { name: 'Search and commands' });
  await field(palette, 'Search all projects').fill(label);
  await expect(palette.getByRole('option', { name: new RegExp(card.issueId) })).toBeVisible();
  expect(await palette.locator('.command-list').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await field(palette, 'Search all projects').press('Enter');
  await expect(page.getByRole('dialog')).toContainText(label);
  await button(page, 'Close').click();
  await expect(page).toHaveURL(team.board);
  await page.reload();
  await live(page);
  await expect(field(page, 'Search issues')).toHaveValue(term);
  await button(page, 'Filter issues').click();
  await expect(picker).toHaveValue(label);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(urls.some((address) => /confidential/i.test(address))).toBe(false);
});

test('My issues offers common categories while project filters and pasted keys stay specific', async ({ team }) => {
  const { page, user } = team.owner;
  const second = await post(page, 'projects', { name: 'Platform' });
  const issues = [];
  for (const [p, name] of [[team.project, 'Legal checks'], [second, 'Code checks']]) {
    const path = url + '/api/projects/' + p._id;
    const current = await (await page.request.get(path, { headers })).json();
    const workflow = columns(current).map((lane) => lane.id === 'review' ? { ...lane, name } : lane);
    workflow.push({ name: 'Sign-off', category: 'review' });
    const settings = await page.request.put(path + '/workflow', {
      headers, data: { workflow, expectedRevision: current.revision },
    });
    expect(settings.ok()).toBeTruthy();
    const status = p === second ? (await settings.json()).workflow.at(-1).id : 'review';
    issues.push(await post(page, 'issues', { projectId: p._id, title: name, status, assignee: user._id }));
  }
  await post(page, 'issues', { projectId: second._id, title: 'Other work', assignee: user._id });
  await require('mongoose').model('Issue').updateOne({ _id: issues[1]._id }, {
    $set: { originalKey: issues[0].issueId },
  });
  await page.goto(url + '/my-issues');
  await live(page);
  await expect(page.locator('.row')).toHaveCount(3);
  await button(page, 'Filter issues').click();
  const filter = page.getByRole('combobox', { name: 'Status category' });
  await expect(filter.locator('option')).toHaveText(['All statuses', 'Backlog', 'In progress', 'In review', 'Done']);
  await filter.selectOption('review');
  await button(page, 'Done').click();
  await expect(page.locator('.row')).toHaveCount(2);
  await page.reload();
  await live(page);
  for (const title of ['Legal checks', 'Code checks']) {
    await expect(page.locator('.row').filter({ hasText: title })).toHaveCount(1);
  }
  await button(page, 'Search and commands').click();
  const palette = page.getByRole('dialog', { name: 'Search and commands' });
  await field(palette, 'Search all projects').fill(issues[0].issueId);
  await expect(palette.getByRole('option')).toHaveCount(2);
  await expect(palette.getByRole('option').first()).toContainText('Legal checks');
  await expect(palette.getByRole('option').last()).toContainText('Imported ' + issues[0].issueId);
  await palette.getByRole('option').first().click();
  await expect(page.getByRole('dialog')).toContainText('Legal checks');
  await button(page, 'Close').click();
  await button(page, 'Filter issues').click();
  const projectFilter = page.getByRole('combobox', { name: 'Status', exact: true });
  await expect(projectFilter.locator('option')).toContainText(['Legal checks', 'Sign-off']);
});
