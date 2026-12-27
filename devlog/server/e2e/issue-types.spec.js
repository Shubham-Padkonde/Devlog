const { test, expect, button, field, live } = require('./team')('Priya', 'Alex');

test('advanced fields, type and multiple labels survive editing and filter by a secondary label', async ({
  team,
}) => {
  const page = team.owner.page;
  await page.goto(team.board);
  await live(page);
  await page.keyboard.press('c');
  const dialog = page.getByRole('dialog');
  await field(dialog, 'Title').fill('Catalog accessibility');
  await expect(dialog.getByRole('combobox', { name: 'Type', exact: true })).toBeHidden();
  await dialog.getByText('Details', { exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Type', exact: true }).selectOption('Epic');
  await button(dialog, 'Design').click();
  await button(dialog, 'Frontend').click();
  await button(dialog, 'Create issue').click();
  const card = page.locator('.card').filter({ hasText: 'Catalog accessibility' });
  await expect(card).toContainText('Epic');
  await expect(card.locator('.tag')).toHaveText(['Design', 'Frontend']);
  await card.click();
  await button(dialog, 'Edit').click();
  await dialog.getByRole('combobox', { name: 'Type', exact: true }).selectOption('Bug');
  await button(dialog, 'Backend').click();
  await button(dialog, 'Save changes').click();
  await expect(dialog.locator('.properties')).toContainText('Bug');
  await page.reload();
  await expect(dialog.locator('.properties .tag')).toHaveText(['Design', 'Frontend', 'Backend']);
  await button(dialog, 'Close').click();
  await button(page, 'Filter issues').click();
  await page.getByRole('combobox', { name: 'Label', exact: true }).selectOption('Backend');
  await page.getByRole('combobox', { name: 'Type', exact: true }).selectOption('Bug');
  await button(page, 'Done').click();
  await expect(page.locator('.card')).toHaveCount(1);
  await expect(card).toContainText('Bug');
  await page.reload();
  await expect(card).toContainText('Catalog accessibility');
  expect(page.url()).not.toContain('Backend');
});
