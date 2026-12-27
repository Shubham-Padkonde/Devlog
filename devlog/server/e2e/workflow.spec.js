const { test, expect, button, field, post, live } = require('./team')('Priya', 'Alex');

test('owner reorders workflow, adds a label, sees limits and maps occupied lanes', async ({ team }) => {
  const page = team.owner.page;
  const member = team.member.page;
  await post(page, 'issues', { projectId: team.project._id, title: 'Second item' });
  await member.goto(team.board);
  await live(member);
  await expect(button(member, 'Workflow')).toHaveCount(0);
  await page.goto(team.board);
  await live(page);
  await button(page, 'Workflow').click();
  const dialog = page.getByRole('dialog', { name: 'Project workflow' });
  await field(dialog, 'Column 1').fill('Intake');
  await field(dialog, 'Work limit for column 1').fill('1');
  await button(dialog, 'Add column').click();
  await field(dialog, 'Column 5').fill('Testing');
  await button(dialog, 'Move column 5 up').click();
  await field(dialog, 'New label').fill('Accessibility');
  await button(dialog, 'Add label').click();
  await button(dialog, 'Save workflow').click();
  await expect(dialog).toHaveCount(0);
  await expect(member.getByText('Over work limit · 2 of 1')).toBeVisible();
  await page.reload();
  await live(page);
  await expect(page.locator('.column').nth(3)).toHaveAttribute('aria-label', 'Testing');
  await button(page, 'Filter issues').click();
  await expect(page.getByRole('combobox', { name: 'Label' }).locator('option')).toContainText(
    ['Accessibility']
  );
  await button(page, 'Done').click();
  await page.setViewportSize({ width: 360, height: 780 });
  await button(page, 'Workflow').click();
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
  await button(dialog, 'Remove column 1').click();
  const target = dialog.getByRole('combobox', { name: 'Move issues from Intake' });
  await expect(target).toHaveAttribute('required', '');
  await target.selectOption({ label: 'Testing' });
  await button(dialog, 'Save workflow').click();
  await expect(dialog).toHaveCount(0);
  await expect(member.getByRole('region', { name: 'Testing' }).locator('.card')).toHaveCount(2);
  await expect(member.getByRole('region', { name: 'Intake' })).toHaveCount(0);
});

test('legacy all-Done boards require a deliberate status selection and prefer an open lane once available', async ({ team }) => {
  const { page } = team.owner;
  const Project = require('../models/Project');
  const done = { id: 'done', name: 'Shipped', category: 'done' };
  const target = { _id: team.project._id };
  await Project.updateOne(target, { workflow: [done], $inc: { revision: 1 } });
  await require('../models/Issue').updateMany({ project: team.project._id }, { status: 'done', category: 'done' });
  await page.goto(team.board);
  await live(page);
  const dialog = page.getByRole('dialog');
  await page.locator('.topbar .primary').click();
  await expect(dialog.getByText(/only completed columns/)).toBeVisible();
  await field(dialog, 'Title').fill('Fresh open work');
  await button(dialog, 'Create issue').click();
  await expect(dialog.getByRole('alert')).toContainText('Choose a status');
  await button(dialog, 'Cancel').click();
  await Project.updateOne(target, { $push: { workflow: {
    id: 'in-progress', name: 'Start here', category: 'in-progress',
  } }, $inc: { revision: 1 } });
  await page.reload();
  await live(page);
  await page.locator('.topbar .primary').click();
  await field(dialog, 'Title').fill('Fresh open work');
  await button(dialog, 'Create issue').click();
  await expect(page.getByRole('region', { name: 'Start here' }).locator('.card')).toContainText('Fresh open work');
  await expect(page.getByRole('region', { name: 'Shipped' }).locator('.card')).toHaveCount(1);
});
