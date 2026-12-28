const { test, expect, live, headers, post, url } = require('./team')('Priya', 'Alex');

async function evidence(page, name) {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.TODAY_EVIDENCE) {
    await page.screenshot({ path: process.env.TODAY_EVIDENCE + '/' + name + '.png', animations: 'disabled' });
  }
  if (process.env.TODAY_AXE_PATH) {
    await page.evaluate(require('node:fs').readFileSync(process.env.TODAY_AXE_PATH, 'utf8'));
    const violations = await page.evaluate(async () => (await window.axe.run()).violations.map(
      v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })));
    expect(violations, name).toEqual([]);
  }
}

test('Today focuses personal deadlines, blockers, active work and reviews and clears recent titles on revocation', async ({ team }) => {
  const owner = team.owner.page, page = team.member.page;
  const projectId = team.project._id, assignee = team.member.user._id;
  const date = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const create = (title, values) => post(owner, 'issues', { title, projectId, ...values });
  const blocker = await create('Agree on retry policy', { assignee: team.owner.user._id });
  await post(owner, 'issues/' + team.issue._id + '/links', {
    kind: 'blockedBy', target: blocker._id, expectedVersion: team.issue.__v,
  });
  const late = await create('Repair the checkout redirect', { due: date(-2), assignee });
  const upcoming = await create('Publish the migration guide', { due: date(2), assignee });
  const review = await create('Preserve order history', {});
  await post(owner, 'issues/' + review._id + '/reviews', { reviewer: assignee, expectedVersion: review.__v });
  const route = 'projects/' + projectId + '/planning';
  async function write(action, body) {
    const { projectRevision } = await (await owner.request.get(url + '/api/' + route)).json();
    return post(owner, route, { expectedRevision: projectRevision, action, ...body });
  }
  await write('toggle', { enabled: true });
  const { id: sprint } = await write('create', {
    name: 'Storefront', goal: 'Help teams migrate', startDate: date(0), endDate: date(12),
  });
  await write('plan', { items: [{ id: upcoming._id, expectedVersion: upcoming.__v }], change: { sprint } });
  await write('start', { sprint });
  await page.setViewportSize({ width: 1366, height: 970 });
  await page.goto(url + '/today');
  await live(page);
  const queue = page.getByRole('region', { name: 'Waiting on you' });
  const focus = queue.getByRole('combobox', { name: 'Focus' });
  const recent = page.getByRole('region', { name: 'Recently viewed' });
  await expect(queue.locator('h3')).toHaveText([review.title, late.title, team.issue.title, upcoming.title]);
  await evidence(page, 'today-desktop');
  await queue.getByLabel('Waiting project').selectOption(projectId);
  await focus.selectOption('overdue');
  await expect(queue.getByRole('article')).toHaveCount(1);
  await expect(queue).toContainText('Overdue · ' + date(-2));
  const open = queue.getByRole('link', { name: 'Open issue' });
  await open.press('Enter');
  await expect(page.getByRole('dialog')).toContainText(late.title);
  await page.keyboard.press('Escape');
  await expect(focus).toHaveValue('overdue');
  await expect(open).toBeFocused();
  await expect(recent).toContainText(late.title);
  await focus.selectOption('sprint');
  await expect(queue.getByRole('link', { name: /Storefront/ })).toHaveAttribute('href', '/' + route + '?sprint=' + sprint);
  await focus.selectOption('reviews');
  await expect(queue.getByRole('article')).toHaveCount(1);
  await expect(queue).toContainText(review.title);
  await focus.selectOption('blocked');
  await expect(queue).toContainText(blocker.title);
  await page.setViewportSize({ width: 375, height: 820 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await live(page);
  await evidence(page, 'today-mobile');
  await recent.getByRole('link').press('Enter');
  await expect(page.getByRole('dialog')).toContainText(late.title);
  await page.goBack();
  await expect(recent.getByRole('link')).toBeFocused();
  const response = await owner.request.delete(url + '/api/' + team.members + '/' + assignee, { headers });
  expect(response.ok()).toBe(true);
  await expect(recent).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(late.title);
  await live(page);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(late.title);
});

test('filtered continuations restore the same deadline and keep unrelated projects out of the queue', async ({ team }) => {
  const { page, user } = team.member;
  const Issue = require('../models/Issue');
  const project = team.project._id;
  await Issue.insertMany(Array.from({ length: 24 }, (_, i) => ({
    issueId: 'DL-' + (15000 + i), title: 'Receipt ' + i, order: i + 1, due: '2001-01-03',
    project, assignee: user._id, reporter: team.owner.user._id,
  })));
  const other = await post(page, 'projects', { name: 'Other' });
  await post(page, 'issues', { projectId: other._id, title: 'Other deadline', due: '2001-01-01', assignee: user._id });
  await page.goto(url + '/today?focus=overdue&project=' + project);
  await live(page);
  const queue = page.getByRole('region', { name: 'Waiting on you' });
  await expect(queue).toContainText('Showing 20 of 24');
  await queue.getByRole('button', { name: 'Load more waiting issues' }).click();
  await expect(queue.locator('h3')).toHaveCount(24);
  await expect(queue).not.toContainText('Other deadline');
  const last = queue.getByRole('link').last();
  const href = await last.getAttribute('href');
  await last.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.goBack();
  await expect(queue.locator('a[href="' + href + '"]')).toBeFocused();
  await expect(queue.locator('h3')).toHaveCount(24);
  await queue.getByLabel('Waiting project').selectOption(other._id);
  await expect(queue.locator('h3')).toHaveText(['Other deadline']);
});
