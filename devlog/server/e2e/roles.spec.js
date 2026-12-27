const { test, expect, button, field, live, url } = require('./team')('Priya', 'Alex');
const narrow = { width: 360, height: 740 };
const fits = async (page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

test('an empty account can try and delete a private sample, then create real work with a title alone', async ({ team }) => {
  const { page } = await team.account('Kai');
  await page.setViewportSize(narrow);
  await page.goto(url);
  await expect(page.getByText(/four fictional issues/)).toBeVisible();
  await fits(page);
  await button(page, 'Try a sample project').click();
  await expect(page.locator('.card')).toHaveCount(4);
  await expect(page.getByText('Private sample', { exact: true })).toBeVisible();
  await expect(button(page, 'Invite')).toHaveCount(0);
  await fits(page);
  await page.goto(url + '/projects');
  await page.getByRole('button', { name: /^Delete project Sample/ }).click();
  await button(page.getByRole('dialog'), 'Delete project').click();
  await button(page, 'Start empty').click();
  const dialog = page.getByRole('dialog');
  await field(dialog, 'Project name').fill('First project');
  await button(dialog, 'Create project').click();
  await field(dialog, 'Title').fill('Checkout retry');
  await expect(dialog.getByText('Details', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'Assignee' })).toHaveCount(0);
  await button(dialog, 'Create issue').click();
  await expect(dialog).toHaveCount(0);
  await page.goto(url);
  await expect(page.locator('.card')).toHaveCount(1);
  await expect(page.locator('.card')).toContainText('Checkout retry');
});

test('live in-app invitations support decline, revoke, acceptance, role changes and access loss', async ({ team }) => {
  const { page: owner } = team.owner;
  const { page, credentials } = await team.account('Kai');
  await page.setViewportSize(narrow);
  await Promise.all([owner.goto(team.board), page.goto(url + '/team')]);
  await Promise.all([live(owner), live(page)]);
  const inbox = page.getByRole('region', { name: 'Project invitations' });
  const dialog = owner.getByRole('dialog');
  async function invite() {
    await button(owner, 'Invite').click();
    await expect(dialog).toContainText('No email will be sent');
    const email = field(dialog, 'Account email');
    await email.fill(credentials.email);
    expect(await email.evaluate((el) => {
      const outer = el.parentElement.getBoundingClientRect();
      const inner = el.getBoundingClientRect();
      return outer.top <= inner.top && outer.bottom >= inner.bottom;
    })).toBe(true);
    await dialog.getByRole('combobox', { name: 'Project role' }).selectOption('viewer');
    await button(dialog, 'Send invitation').click();
    await expect(dialog).toHaveCount(0);
    await expect(inbox).toContainText(team.project.name + ' · Viewer');
    await expect(inbox).toContainText('Invited by Priya');
  }
  await invite();
  await fits(page);
  await button(inbox, 'Decline').click();
  await expect(inbox).toHaveCount(0);
  await invite();
  await button(owner, 'Invite').click();
  await button(dialog, 'Revoke').click();
  await expect(inbox).toHaveCount(0);
  await button(dialog, 'Close').click();
  expect((await page.request.get(url + '/api/projects/' + team.project._id)).status()).toBe(404);

  await invite();
  await button(inbox, 'Accept').click();
  await expect(page.getByRole('heading', { name: team.project.name })).toBeVisible();
  await expect(page.getByText('Viewer', { exact: true })).toBeVisible();
  await page.goto(url + '/dashboard');
  await button(page, 'Search and commands').click();
  const palette = page.getByRole('dialog', { name: 'Search and commands' });
  await expect(palette.getByRole('option', { name: /Go to Today/ })).toBeVisible();
  await expect(palette.getByRole('option', { name: /Create an issue/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.goto(team.link);
  const drawer = page.getByRole('dialog');
  await expect(drawer).toContainText(team.issue.title);
  await expect(button(drawer, 'Edit')).toHaveCount(0);
  await expect(drawer.getByRole('combobox', { name: 'Status' })).toBeDisabled();
  await expect(drawer.locator('textarea')).toHaveCount(0);
  await button(drawer, 'Close').click();
  await expect(page.getByText('View only', { exact: true })).toBeVisible();
  for (const action of ['Select issues', 'Workflow', 'Invite', 'Add issue'])
    await expect(button(page, action)).toHaveCount(0);
  await page.keyboard.press('c');
  await expect(drawer).toHaveCount(0);
  await owner.goto(url + '/team');
  const role = owner.getByRole('combobox', { name: 'Role for Kai in ' + team.project.name });
  await expect(role).toHaveValue('viewer');
  await role.selectOption('member');
  await button(dialog, 'Change access').click();
  await expect(role).toHaveValue('member');
  await expect(page.locator('.topbar .primary')).toBeVisible();
  await page.keyboard.press('c');
  await expect(field(drawer, 'Title')).toBeVisible();
  await role.selectOption('viewer');
  await button(dialog, 'Change access').click();
  await expect(drawer).toHaveCount(0);
  await expect(page.getByText('View only', { exact: true })).toBeVisible();
  await button(owner, 'Remove Kai from ' + team.project.name).click();
  await button(dialog, 'Remove').click();
  await expect(page.getByText('Project unavailable')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(team.issue.title);
});
