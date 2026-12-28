const { readFile } = require('node:fs/promises');
const { test, expect, button, field, live, url } = require('./team')('Priya', 'Alex');
const Project = require('../models/Project');
const Job = require('../models/ImportJob');
const heading = (page, name) => page.getByRole('heading', { name, exact: true });
const name = 'Orbit catalog';
const transfer = url + '/imports';
const width = async (page, value) => {
  await page.setViewportSize({ width: value, height: 940 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
};
async function download(page, target) {
  const [file] = await Promise.all([page.waitForEvent('download'), target.click()]);
  return readFile(await file.path(), 'utf8');
}
async function preview(page, csv) {
  await field(page, 'Jira CSV file').setInputFiles({ name: 'orbit.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.getByPlaceholder('example.atlassian.net').fill('orbit.example.test');
  await page.getByPlaceholder('Checkout platform').fill(name);
  await button(page, 'Preview CSV').click();
  await expect(heading(page, 'Map fields and values')).toBeVisible();
  const columns = page.locator('.mapping-section').first();
  await expect(field(columns, 'Column 8 Labels')).toHaveValue('label');
  await expect(field(columns, 'Column 9 Labels')).toHaveValue('label');
  await button(columns, 'Next').click();
  await expect(field(columns, 'Column 16 Comment')).toHaveValue('comment');
  await expect(field(columns, 'Column 17 Comment')).toHaveValue('comment');
  await expect(columns.locator('.mapping-locked')).toHaveCount(2);
  await page.locator('summary').filter({ hasText: 'People' }).click();
  await field(page, 'People · Priya').selectOption('me');
  await button(page, 'Validate mapping').click();
  await expect(heading(page, 'Validate the preview')).toBeVisible();
}
async function confirm(page, action) {
  await button(page, 'Review and confirm').click();
  const permission = page.getByRole('checkbox', { name: /I have permission/ });
  await button(page, action).click();
  await expect(permission).toBeFocused();
  await permission.check();
  await button(page, action).click();
}
const report = (page) => page.getByRole('region', { name: 'Row report' });
const row = (page, key) => report(page).getByRole('listitem').filter({
  has: page.locator('strong.ticket').filter({ hasText: new RegExp('^' + key + '$') }),
});

test('a first-run preview, skipped rows and cancellation create no projects or jobs', async ({ team }) => {
  const { page } = await team.account('Priya');
  const count = await Project.countDocuments();
  const jobs = await Job.countDocuments();
  await page.goto(url + '/dashboard');
  await width(page, 360);
  await page.getByRole('link', { name: 'Preview Jira CSV' }).click();
  const sample = await download(page, page.getByRole('link', { name: 'Download sample CSV' }));
  expect(sample).toContain('ORBIT-2');
  await preview(page, sample);
  await width(page, 360);
  await expect(page.getByRole('region', { name: 'Board preview' }).getByRole('article')).toHaveCount(5);
  await expect(report(page).getByRole('listitem')).toHaveCount(8);
  await expect(report(page)).not.toContainText('Restricted fictional row');
  await expect(report(page)).toContainText('Restricted or uncertain visibility');
  const exceptions = await download(page, button(page, 'Download exceptions'));
  expect(exceptions).toContain('excluded');
  expect(exceptions).toContain('rejected');
  expect(exceptions).not.toContain('Restricted fictional row');
  await field(page, 'Filter by outcome').selectOption('rejected');
  await expect(report(page).getByRole('listitem')).toHaveCount(1);
  await button(page, 'Cancel preview').click();
  await expect(heading(page, 'Choose a Jira export')).toBeVisible();
  await expect(field(page, 'Jira CSV file')).toHaveValue('');
  expect(await Project.countDocuments()).toBe(count);
  expect(await Job.countDocuments()).toBe(jobs);
});

test('an owner reconciles alias links, historical authors, exports, repeated rows and a scoped rollback', async ({ team }) => {
  const { page } = team.owner;
  const member = team.member.page;
  await member.goto(url + '/projects');
  await live(member);
  await expect(member.getByRole('link', { name: 'Preview Jira CSV' })).toHaveCount(0);
  await expect(member.getByRole('button', { name: /^Export / })).toHaveCount(0);
  await member.goto(transfer);
  await expect(member.getByText(/Only project owners/)).toBeVisible();
  await page.goto(url + '/projects');
  await page.getByRole('link', { name: 'Preview Jira CSV' }).click();
  await live(page);
  await width(page, 1440);
  // Leave one independent issue. All other sample cards share a parent and
  // must stay connected after someone comments on ORBIT-2.
  const source = await download(page, page.getByRole('link', { name: 'Download sample CSV' }));
  const sample = source.replace(/(ORBIT-4[^\r\n]*,)10001,/, '$1,');
  expect(sample).not.toBe(source);
  const migrationStart = Date.now();
  await preview(page, sample);
  await width(page, 768);
  await width(page, 1440);
  await row(page, 'ORBIT-2').getByText('Translate the catalog').click();
  await expect(row(page, 'ORBIT-2')).toContainText('नमस्ते');
  await expect(row(page, 'ORBIT-2')).toContainText('Checked on mobile.');
  // A desktop viewport can still give the row little room at high zoom.
  // Assert the value cells themselves have space, not just the document.
  for (const dir of ['ltr', 'rtl']) {
    await page.evaluate((dir) => {
      document.body.style.zoom = '2';
      document.body.dir = dir;
    }, dir);
    const details = row(page, 'ORBIT-2').locator('details[open] dd');
    await expect(details.first()).toBeVisible();
    expect(await details.evaluateAll(cells => cells.every(el =>
      el.clientWidth >= 100 && el.scrollWidth <= el.clientWidth + 1
    ))).toBe(true);
  }
  await page.evaluate(() => {
    document.body.style.zoom = '';
    document.body.removeAttribute('dir');
  });
  await confirm(page, 'Start import');
  await expect(heading(page, 'Import receipt')).toBeVisible({ timeout: 30000 });
  console.log('Pilot sample upload to receipt including preview and zoom checks (ms)', Date.now() - migrationStart);
  const receipt = page.url();
  await page.reload();
  await expect(heading(page, 'Import receipt')).toBeVisible();
  await expect(report(page).getByRole('listitem')).toHaveCount(8);
  await expect(report(page).getByRole('link')).toHaveCount(6);
  expect(await download(page, button(page, 'Download receipt'))).toContain('ORBIT-2');
  await width(page, 360);
  await width(page, 1440);
  await row(page, 'ORBIT-2').getByRole('link').click();
  const drawer = page.getByRole('dialog');
  await drawer.getByText('Jira history · ORBIT-2').click();
  await expect(drawer).toContainText('Translate the catalog');
  await expect(drawer.locator('.comment')).toHaveCount(2);
  await expect(drawer.locator('.comment').last()).toContainText('Alex');
  await expect(drawer.locator('.comment').last()).toContainText('Imported from Jira');
  await field(drawer, 'Comment').fill('Retain this local decision.');
  // The textarea itself contains the draft. Wait for the committed response
  // and the third discussion entry before leaving the page to export.
  const posted = page.waitForResponse(response =>
    response.request().method() === 'POST' && /\/api\/issues\/[a-f0-9]{24}\/comments$/.test(response.url()));
  await button(drawer, 'Comment').click();
  expect((await posted).ok()).toBe(true);
  const comments = drawer.locator('.comment .copy');
  await expect(comments).toHaveCount(3);
  await expect(comments.last()).toHaveText('Retain this local decision.');
  await expect(field(drawer, 'Comment')).toHaveValue('');
  await page.goto(url + '/projects');
  await button(page, 'Export ' + name).click();
  const json = JSON.parse(await download(page, button(drawer, 'Download JSON')));
  expect(json.issues).toHaveLength(6);
  expect(json.project.name).toBe(name);
  const thread = json.issues.find(issue => issue.originalKey === 'ORBIT-2').comments;
  expect(thread).toHaveLength(3);
  expect(thread[2]).toMatchObject({ text: 'Retain this local decision.', imported: false });
  const csv = await download(page, button(drawer, 'Download CSV'));
  expect(csv).toContain('Retain this local decision.');
  expect(csv).toContain('ORBIT-2');
  await page.goto(transfer);
  await preview(page, sample);
  await confirm(page, 'Compare import');
  await expect(heading(page, 'Comparison receipt')).toBeVisible();
  await expect(row(page, 'ORBIT-2')).toContainText('Conflict');
  await expect(row(page, 'ORBIT-4')).toContainText('Unchanged');
  expect(await Project.countDocuments({ name, createdBy: team.owner.user._id })).toBe(1);
  await page.goto(transfer);
  await preview(page, sample.replace(/^ORBIT-4,.*\r?\n/m, ''));
  await confirm(page, 'Compare import');
  const missing = page.getByRole('region', { name: 'Missing from upload' });
  await expect(missing.getByRole('listitem')).toHaveCount(1);
  await expect(missing).toContainText('ORBIT-4');
  expect(await download(page, button(missing, 'Download missing identities'))).toContain('ORBIT-4');
  await page.goto(receipt);
  await button(page, 'Roll back import').click();
  await button(drawer, 'Roll back').click();
  await expect(row(page, 'ORBIT-2')).toContainText('Preserved');
  await expect(row(page, 'ORBIT-3')).toContainText('Preserved');
  await expect(row(page, 'ORBIT-4')).toContainText('Removed');
  await expect(row(page, 'ORBIT-4').getByRole('link')).toHaveCount(0);
  await row(page, 'ORBIT-2').getByRole('link').click();
  await expect(comments).toHaveCount(3);
  await expect(comments.last()).toHaveText('Retain this local decision.');
});
