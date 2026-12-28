const { readFileSync } = require('node:fs');
const { test, expect, button, field, post, live, url, headers } = require('./team')(
  'Ira', 'Amir', { Ira: { reducedMotion: 'reduce' }, Amir: {} }
);
const issue = page => page.getByRole('dialog');
const palette = page => page.getByRole('dialog', { name: 'Search and commands' });
const select = (page, name) => page.getByRole('combobox', { name, exact: true });
const combo = page => page.getByRole('combobox', { name: 'Search all projects' });

async function evidence(page, name) {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll('dialog[open]')].every(el => el.scrollWidth <= el.clientWidth))).toBe(true);
  if (process.env.M6_AXE_PATH) {
    await page.evaluate(readFileSync(process.env.M6_AXE_PATH, 'utf8'));
    const violations = await page.evaluate(async () => (await window.axe.run()).violations
      .map(v => [v.id, v.nodes.map(n => n.target)]));
    expect(violations, name).toEqual([]);
  }
  if (process.env.M6_EVIDENCE) await page.screenshot({
    path: process.env.M6_EVIDENCE + '/' + name + '.png', animations: 'disabled',
  });
}

async function command(page, term) {
  await page.keyboard.press('Control+k');
  await expect(combo(page)).toBeFocused();
  await combo(page).fill(term);
  await palette(page).getByRole('option', { name: /Command/ }).first().press('Enter');
}

test('issue commands recheck version, reject races and support saved views and project switching', async ({ team }) => {
  const { page, user } = team.owner;
  const other = await post(page, 'projects', { name: 'Flight software' });
  const saved = await post(page, 'projects/' + team.project._id + '/views', {
    name: 'Open defects', query: { type: 'Bug' }, shared: false, mode: 'board',
  });
  await page.goto(team.board);
  await live(page);
  await command(page, 'assign to me');
  await combo(page).fill(team.issue.issueId);
  await issue(page).getByRole('option', { name: /Private draft/ }).click();
  await expect(issue(page)).toContainText('Current assignee · Amir');
  const endpoint = url + '/api/issues/' + team.issue._id;
  const previous = await (await page.request.get(endpoint)).json();
  const changed = await team.member.page.request.put(endpoint, { headers, data: {
    title: 'Flight plan', expectedVersion: previous.__v,
  } });
  expect(changed.ok()).toBe(true);
  await button(page, 'Assign to me').click();
  await expect(issue(page).getByRole('alert')).toContainText('Issue changed');
  await button(page, 'Reload issue').click();
  await expect(issue(page)).toContainText('Flight plan');
  await button(page, 'Assign to me').click();
  await expect(issue(page)).toHaveCount(0);
  expect((await (await page.request.get(endpoint)).json()).assignee._id).toBe(user._id);
  await command(page, 'change status');
  await issue(page).getByRole('option', { name: /Flight plan/ }).click();
  await select(issue(page), 'Status').selectOption('review');
  await button(page, 'Change status').click();
  await expect(issue(page)).toHaveCount(0);
  expect((await (await page.request.get(endpoint)).json()).status).toBe('review');
  await command(page, 'saved views');
  await issue(page).getByRole('option', { name: /Open defects/ }).click();
  await expect(page).toHaveURL(team.board + '?saved=' + saved._id);
  await command(page, 'switch project');
  await issue(page).getByRole('option', { name: /Flight software/ }).click();
  await expect(page).toHaveURL(url + '/projects/' + other._id + '/board');
  await expect(page.getByRole('heading', { name: 'Flight software' })).toBeVisible();
  await command(page, 'Open Inbox');
  await expect(page).toHaveURL(url + '/inbox');
});

test('global issue creation keeps project drafts separate and retries a lost reply after dismissal exactly once', async ({ team }) => {
  const { page } = team.owner;
  const other = await post(page, 'projects', { name: 'Telescope' });
  await page.goto(team.board);
  await live(page);
  await page.keyboard.press('c');
  await field(issue(page), 'Title').fill('Sensitive launch plan');
  await page.keyboard.press('Escape');
  await button(page, 'New issue').press('Enter');
  await expect(field(page, 'Title')).toHaveValue('Sensitive launch plan');
  await select(issue(page), 'Project').selectOption(other._id);
  await expect(field(page, 'Title')).toHaveValue('');
  await field(page, 'Title').fill('Align mirrors');
  await issue(page).getByText('Details', { exact: true }).click();
  await select(issue(page), 'Type').selectOption('Story');
  await field(issue(page), 'Description').fill('Use the calibration target');
  await select(issue(page), 'Priority').selectOption('high');
  await select(issue(page), 'Assignee').selectOption(team.owner.user._id);
  await button(issue(page), 'Backend').click();
  await page.setViewportSize({ width: 360, height: 820 });
  await issue(page).getByText('Details', { exact: true }).click();
  await evidence(page, 'quick-mobile');
  const keys = [];
  const target = url + '/api/issues';
  await page.route(target, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    keys.push(route.request().headers()['idempotency-key']);
    if (keys.length > 1) return route.continue();
    await route.fetch();
    return route.abort();
  });
  await button(issue(page), 'Create issue').click();
  await expect(issue(page).getByRole('alert')).toBeVisible();
  await page.keyboard.press('Escape');
  await button(page, 'New issue').click();
  await select(issue(page), 'Project').selectOption(other._id);
  await expect(field(page, 'Title')).toHaveValue('Align mirrors');
  await button(issue(page), 'Create issue').click();
  await expect(issue(page)).toHaveCount(0);
  expect(keys).toEqual([keys[0], keys[0]]);
  const matches = await post(page, 'search', { q: 'Align mirrors' });
  expect(matches.issues).toHaveLength(1);
  const detail = await (await page.request.get(target + '/' + matches.issues[0]._id)).json();
  expect(detail).toMatchObject({ title: 'Align mirrors', type: 'Story', labels: ['Backend'], priority: 'high',
    description: 'Use the calibration target', assignee: { _id: team.owner.user._id } });
  await page.goto(url + '/today');
  await live(page);
  await page.keyboard.press('c');
  await expect(select(issue(page), 'Project')).toHaveValue(other._id);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('Sensitive launch plan');
});

test('an offline edit resumes after dismissal, detects conflicts and is cleared across tabs on revocation', async ({ team }) => {
  const page = team.member.page;
  await page.setViewportSize({ width: 1360, height: 960 });
  const tab = await page.context().newPage();
  await page.goto(team.link);
  await tab.goto(team.board);
  await live(page);
  await live(tab);
  await button(page, 'Edit').click();
  await field(page, 'Title').fill('Calibration notes');
  await tab.keyboard.press('c');
  await field(tab, 'Title').fill('Other private draft');
  await page.context().setOffline(true);
  await expect(page.locator('.live')).toHaveText('Offline');
  await button(page, 'Save changes').click();
  await expect(issue(page).getByRole('alert')).toContainText('Offline');
  await expect(field(page, 'Title')).toHaveValue('Calibration notes');
  await page.context().setOffline(false);
  await live(page);
  await page.keyboard.press('Escape');
  await page.locator('.card').filter({ hasText: team.issue.title }).first().click();
  await button(page, 'Edit').click();
  await expect(field(page, 'Title')).toHaveValue('Calibration notes');
  const route = url + '/api/issues/' + team.issue._id;
  const saved = await team.owner.page.request.put(route, { headers, data: {
    title: 'Owner revision', expectedVersion: team.issue.__v,
  } });
  expect(saved.ok()).toBe(true);
  await expect(button(page, 'Save changes')).toBeDisabled();
  await expect(issue(page)).toContainText('Owner revision');
  await evidence(page, 'conflict');
  await button(page, 'Keep mine').press('Enter');
  await button(page, 'Save changes').click();
  await expect(page.locator('dialog h1')).toHaveText('Calibration notes');
  const revoked = await team.owner.page.request.delete(url + '/api/' + team.members + '/' + team.member.user._id, { headers });
  expect(revoked.ok()).toBe(true);
  for (const view of [page, tab]) {
    await expect(view.getByText('Project unavailable')).toBeVisible();
    await expect(view.locator('body')).not.toContainText('Calibration notes');
    await expect(issue(view)).toHaveCount(0);
  }
});

test('shortcuts respect editors, preferences and browser modifiers, mobile menu restores keyboard focus', async ({ team }) => {
  const { page } = team.owner;
  await page.goto(team.board);
  await live(page);
  await page.evaluate(() => {
    const editor = document.body.appendChild(document.createElement('div'));
    editor.contentEditable = 'true';
    editor.id = 'temporary-editor';
    editor.focus();
  });
  await page.keyboard.type('c?/[Text]');
  await page.keyboard.press('Control+k');
  await expect(issue(page)).toHaveCount(0);
  await expect(page.locator('#temporary-editor')).toHaveText('c?/[Text]');
  await page.locator('#temporary-editor').evaluate(el => el.remove());
  await page.keyboard.press('?');
  await field(page, 'Enable single-key shortcuts').uncheck();
  await page.keyboard.press('Escape');
  await page.keyboard.press('c');
  await expect(issue(page)).toHaveCount(0);
  await page.getByRole('switch', { name: 'Dark mode' }).click();
  await button(page, 'Search and commands').press('Enter');
  await expect(combo(page)).toBeFocused();
  await combo(page).fill('issue');
  await expect(palette(page).getByRole('option', { name: /Create an issue/ })).toBeVisible();
  await evidence(page, 'commands-dark');
  await page.keyboard.press('Escape');
  await expect(button(page, 'Search and commands')).toBeFocused();
  await page.setViewportSize({ width: 320, height: 720 });
  await button(page, 'Open menu').press('Enter');
  await expect(button(page, 'Close menu')).toBeFocused();
  await evidence(page, 'sidebar-mobile');
  await page.keyboard.press('Escape');
  await expect(button(page, 'Open menu')).toBeFocused();
});

test('an expired session and sign-in to a different account purge drafts in stale tabs', async ({ team }) => {
  const page = team.owner.page;
  const outsider = await team.account('Paola');
  const other = await page.context().newPage();
  for (const tab of [page, other]) {
    await tab.goto(team.board);
    await live(tab);
    await button(tab, 'New issue').click();
    await field(tab, 'Title').fill('Private tab notes');
  }
  // Expire the shared session without a sign-out notice.
  await page.context().clearCookies();
  await button(page, 'Create issue').click();
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await expect(page.getByText(/Your session ended/)).toBeVisible();
  await field(page, 'Email').fill(outsider.credentials.email);
  await field(page, 'Password').fill(outsider.credentials.password);
  await button(page, 'Sign in').click();
  for (const tab of [page, other]) {
    await expect(tab.getByText('Project unavailable')).toBeVisible();
    await expect(issue(tab)).toHaveCount(0);
    await expect(tab.locator('body')).not.toContainText('Private test board');
  }
});
