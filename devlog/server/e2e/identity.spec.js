const { test, expect, button, field, live, post, url } = require('./team')('Alex Singh', 'Kai');

test('matching display names stay separate across Jira roles and mixed-board relationship keys', async ({ team }) => {
  const { page, user } = team.owner;
  const csv = [
    'DevLog CSV,Issue key,Issue ID,Original key,Summary,Assignee,Assignee ID,Reporter,Reporter ID,Parent,Is blocked by',
    '1,DL-42,DL-42,OPS-19,Translation,Alex Singh,7120:x,Alex Singh,7120:y,DL-43,DL-44',
    '1,DL-43,DL-43,,Native epic,Alex Singh,,,,,',
    '1,DL-44,DL-44,DL-43,Payment,Alex Singh,7120:y,Alex Singh,7120:x,,',
  ].join('\r\n');
  await page.goto(url + '/imports');
  await live(page);
  await field(page, 'Jira CSV file').setInputFiles({ name: 'mixed.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.getByPlaceholder('example.atlassian.net').fill('alex.example.test');
  await page.getByPlaceholder('Checkout platform').fill('Identity demo');
  await button(page, 'Preview CSV').click();
  await expect(page.getByText('Historical Jira alias')).toBeVisible();
  await page.locator('summary').filter({ hasText: 'People' }).click();
  await page.setViewportSize({ width: 360, height: 850 });
  const x = field(page, 'People · Alex Singh · Jira ID 7120:x');
  const y = field(page, 'People · Alex Singh · Jira ID 7120:y');
  await expect(x).toHaveValue('unmapped');
  await x.selectOption('me');
  await expect(y).toHaveValue('unmapped');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await button(page, 'Validate mapping').click();
  const report = page.getByRole('region', { name: 'Row report' });
  await report.getByText('Translation').click();
  await expect(report.getByText('OPS-19')).toBeVisible();
  const first = report.getByRole('listitem').first();
  await expect(first.getByText('Alex Singh · Jira ID 7120:x → Me')).toBeVisible();
  await expect(first.getByText('Alex Singh · Jira ID 7120:y → Unmapped')).toBeVisible();
  await expect(report.getByText(/missing account ID/i)).toBeVisible();
  await button(page, 'Review and confirm').click();
  await page.getByRole('checkbox', { name: /I have permission/ }).check();
  await button(page, 'Start import').click();
  await expect(page.getByRole('heading', { name: 'Import receipt' })).toBeVisible({ timeout: 30000 });
  const job = new URL(page.url()).searchParams.get('job');
  const { rows } = await (await page.request.get(url + '/api/imports/' + job)).json();
  expect(rows.map(r => r.key)).toEqual(['DL-42', 'DL-43', 'DL-44']);
  const issue = async ({ issue: id }) => (await page.request.get(url + '/api/issues/' + id)).json();
  const [story, epic, blocker] = await Promise.all(rows.map(issue));
  expect(story.assignee._id).toBe(user._id);
  expect(story.reporterMapped).toBe(false);
  expect(story.sourceAssigneeId).toBe('7120:x');
  expect(story.sourceReporterId).toBe('7120:y');
  expect(blocker.assignee).toBeNull();
  expect(blocker.reporterMapped).toBe(true);
  expect(epic.assignee).toBeNull();
  expect(epic.originalKey).toBeFalsy();
  expect(story.originalKey).toBe('OPS-19');
  expect(blocker.originalKey).toBe('DL-43');
  expect(story.relations.parent.issueId).toBe(epic.issueId);
  expect(story.relations.blockedBy[0].issueId).toBe(blocker.issueId);
  expect((await post(page, 'search', { q: 'OPS-19' })).issues.map(i => i._id)).toEqual([story._id]);
  expect((await post(team.member.page, 'search', { q: 'OPS-19' })).issues).toEqual([]);
  await report.getByRole('link').first().click();
  const drawer = page.getByRole('dialog');
  await drawer.getByText('Jira history · OPS-19').click();
  await expect(drawer.getByText('7120:x')).toBeVisible();
  await expect(drawer.getByText('7120:y')).toBeVisible();
});
