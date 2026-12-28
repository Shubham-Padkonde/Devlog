const { test, expect, button, field, live, url } = require('./team')();

test('export limits and planning exclusions are visible before download, explicit categories survive validation', async ({ team }) => {
  const { page } = team.owner;
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(url + '/projects');
  await live(page);
  await button(page, 'Export Private test board').click();
  const dialog = page.getByRole('dialog', { name: 'Export project' });
  await expect(dialog).toContainText('database backup');
  await expect(dialog).toContainText('references only');
  await expect(dialog).toContainText('GitHub links');
  await expect(dialog).toContainText('cannot import JSON');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.PORTABLE_EVIDENCE)
    await page.screenshot({ path: process.env.PORTABLE_EVIDENCE + '/export-scope.png' });
  await page.goto(url + '/imports');
  const csv = [
    'DevLog CSV,Issue key,Summary,Status,Status category,Story points,Effort hours,Backlog order,Sprint',
    '2,DL-11,Shipped feature,Review,done,0,3.25,-5,April',
  ].join('\n');
  await field(page, 'Jira CSV file').setInputFiles({ name: 'history.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.getByPlaceholder('example.atlassian.net').fill('history.example.test');
  await page.getByPlaceholder('Checkout platform').fill('History demo');
  await button(page, 'Preview CSV').click();
  await expect(page.getByText('Reference only')).toBeVisible();
  await page.locator('summary').filter({ hasText: 'Statuses' }).click();
  await expect(field(page, 'Category for Review')).toHaveValue('done');
  await button(page, 'Validate mapping').click();
  await expect(page.getByText(/New work will start in the empty/)).toContainText('Backlog');
  const board = page.getByRole('region', { name: 'Board preview' });
  await expect(board.getByRole('heading').filter({ hasText: 'Backlog' })).toContainText('0');
  await expect(board.getByRole('heading', { name: 'Review 1', exact: true })).toContainText('1');
  const report = page.getByRole('region', { name: 'Row report' });
  await report.getByText('Shipped feature').click();
  await expect(report.getByText('Story points')).toBeVisible();
  await expect(report.getByText('3.25')).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 950 });
  if (process.env.PORTABLE_EVIDENCE)
    await page.screenshot({ path: process.env.PORTABLE_EVIDENCE + '/open-lane.png', fullPage: true });
});
