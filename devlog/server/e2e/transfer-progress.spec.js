const { test, expect, button, field, live, url } =
  require('./team')('Priya', 'Alex', {}, { processImports: false });
const { runBatch } = require('../services/importWorker');
const { fixture } = require('../scripts/import-fixture');
const Project = require('../models/Project');
const Job = require('../models/ImportJob');
const Row = require('../models/ImportRow');

async function start(page, key, size) {
  await page.goto(url + '/imports');
  await live(page);
  await field(page, 'Jira CSV file').setInputFiles({
    name: 'catalog.csv', mimeType: 'text/csv', buffer: Buffer.from(fixture(size, key)),
  });
  await page.getByPlaceholder('example.atlassian.net').fill('catalog.example.test');
  await page.getByPlaceholder('Checkout platform').fill('Catalog refresh');
  await button(page, 'Preview CSV').click();
  await button(page, 'Validate mapping').click();
  await button(page, 'Review and confirm').click();
  await page.getByRole('checkbox', { name: /I have permission/ }).check();
  await button(page, 'Start import').click();
  await expect(button(page, 'Pause')).toBeVisible({ timeout: 30000 });
  return new URL(page.url()).searchParams.get('job');
}

test('an owner can pause halfway, return from history, resume on mobile and cancel a separate import', async ({ team }) => {
  const { page } = team.owner;
  const before = await Project.countDocuments();
  const id = await start(page, 'CAT', 1000);
  // Drive the real worker one transaction at a time so a fast machine cannot
  // finish the import before the browser gets a chance to press Pause.
  for (let i = 0; i < 5; i++) await runBatch(id);
  const progress = page.getByRole('progressbar', { name: 'Import progress' });
  await expect(progress).toHaveAttribute('value', '500');
  await expect(progress).toHaveAttribute('max', '1000');
  await button(page, 'Pause').click();
  await expect(button(page, 'Resume')).toBeVisible();
  await runBatch(id);
  expect((await Job.findById(id)).processed).toBe(500);
  expect(await Project.countDocuments()).toBe(before);

  await page.setViewportSize({ width: 360, height: 850 });
  await page.goto(url + '/imports');
  await page.getByRole('link', { name: /Catalog refresh/ }).click();
  await expect(progress).toHaveAttribute('value', '500');
  await button(page, 'Resume').click();
  await expect(button(page, 'Pause')).toBeVisible();
  for (let i = 0; i < 6; i++) await runBatch(id);
  await expect(page.getByRole('heading', { name: 'Import receipt' })).toBeVisible({ timeout: 30000 });
  expect(await Project.countDocuments()).toBe(before + 1);
  expect((await Job.findById(id)).totals.imported).toBe(997);
  await field(page, 'Filter by outcome').selectOption('exceptions');
  const report = page.getByRole('region', { name: 'Row report' });
  await expect(report.getByRole('listitem')).toHaveCount(8);
  await expect(report).toContainText('Duplicate issue key');
  await expect(report).toContainText('Cyclic dependency');

  const other = await start(page, 'BAY', 254);
  await runBatch(other);
  await button(page, 'Cancel import').click();
  await button(page, 'Discard import').click();
  await expect(page.getByText(/Staged rows discarded/)).toBeVisible();
  expect(await Row.countDocuments({ job: other })).toBe(0);
  expect(await Row.countDocuments({ job: id })).toBe(1000);
  expect(await Project.countDocuments()).toBe(before + 1);
});
