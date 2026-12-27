const { test, expect, button, post, live, url } = require('./team')('Priya', 'Alex');

const get = async (page, issue) => {
  const response = await page.request.get(url + '/api/issues/' + issue._id);
  expect(response.ok()).toBe(true);
  return response.json();
};

async function preview(page, cards, action, value) {
  await button(page, 'Select issues').click();
  const tools = page.getByRole('region', { name: 'Bulk changes' });
  await expect(button(tools, 'Preview changes')).toBeDisabled();
  for (const card of cards)
    await page.getByRole('checkbox', { name: 'Select ' + card.issueId, exact: true }).check();
  await tools.getByRole('combobox', { name: 'Bulk action' }).selectOption(action);
  await tools.getByRole('combobox', { name: 'Bulk value' }).selectOption(value);
  await button(tools, 'Preview changes').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('listitem')).toHaveCount(cards.length);
  return dialog;
}

test('board selection freezes versions, protects newer edits and reports individual failures', async ({ team }) => {
  const { page } = team.owner;
  const projectId = team.project._id;
  const second = await post(page, 'issues', { projectId, title: 'Retry checkout', label: 'Design' });
  const other = await post(page, 'issues', { projectId, title: 'Leave alone' });
  await page.goto(team.board);
  await live(page);
  const dialog = await preview(page, [team.issue, second], 'label', 'Frontend');
  await expect(dialog).toContainText('Design → Design, Frontend');
  await expect(dialog).not.toContainText(other.title);
  await post(team.member.page, 'issues/' + team.issue._id + '/comments', { text: 'Updated while reviewing' });
  const gate = Promise.withResolvers();
  const requests = [];
  await page.route('**/api/issues/bulk', async (route) => {
    requests.push(route.request().postDataJSON());
    await gate.promise;
    await route.continue();
  });
  try {
    await button(dialog, 'Apply to 2').evaluate((btn) => { btn.click(); btn.click(); });
    await expect(button(dialog, 'Applying…')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
  } finally {
    gate.resolve();
  }
  await expect(dialog).toContainText('1 updated · 1 failed');
  const failure = dialog.getByRole('listitem').filter({ hasText: team.issue.issueId });
  await expect(failure).toContainText('Issue changed');
  expect(requests).toEqual([{
    projectId, change: { label: 'Frontend' },
    items: [team.issue, second].map((card) => ({ id: card._id, expectedVersion: card.__v })),
  }]);
  await button(dialog, 'Done').click();
  await expect(page.getByRole('checkbox', { name: /^Select DL-/ })).toHaveCount(0);
  expect((await get(page, second)).labels).toEqual(['Design', 'Frontend']);
  expect((await get(page, team.issue)).__v).toBe(team.issue.__v + 1);
  expect((await get(page, other)).__v).toBe(other.__v);
});

test('list selection supports cancellation, skips no-ops and recovers a lost reply without reapplying changes', async ({ team }) => {
  const { page } = team.member;
  const card = await post(page, 'issues', { projectId: team.project._id, title: 'Unassigned' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(team.board);
  await button(page, 'List').click();
  const dialog = await preview(page, [card], 'status', 'done');
  await button(dialog, 'Back').click();
  await button(page.getByRole('region', { name: 'Bulk changes' }), 'Cancel').click();
  expect((await get(page, card)).status).toBe('backlog');

  await preview(page, [team.issue, card], 'assignee', team.member.user._id);
  await expect(dialog).toContainText('Unchanged · Alex');
  await expect(dialog).toContainText('Unassigned → Alex');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.route('**/api/issues/bulk', async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort();
  }, { times: 1 });
  await button(dialog, 'Apply to 1').click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await button(dialog, 'Apply to 1').click();
  await expect(dialog).toContainText('1 updated · 0 failed · 1 unchanged');
  await button(dialog, 'Done').click();
  const assigned = await get(page, card);
  expect(assigned.assignee._id).toBe(team.member.user._id);
  expect(assigned.__v).toBe(card.__v + 1);
  expect((await get(page, team.issue)).__v).toBe(team.issue.__v);
  await live(page);
  await preview(page, [card], 'status', 'done');
  await button(dialog, 'Apply to 1').click();
  await expect(dialog).toContainText('1 updated · 0 failed');
  expect((await get(page, card)).status).toBe('done');
});

test('undo restores only successful changes whose versions are still current', async ({ team }) => {
  const { page } = team.owner;
  const card = await post(page, 'issues', { projectId: team.project._id, title: 'API update' });
  await page.goto(team.board);
  await live(page);
  const dialog = await preview(page, [team.issue,card], 'label','Design');
  await button(dialog, 'Apply to 2').click();
  await expect(dialog).toContainText('2 updated');
  await post(team.member.page, 'issues/' + card._id + '/comments', { text: 'Keep this update' });
  await button(dialog, 'Undo updates').click();
  await expect(dialog).toContainText('1 restored · 1 skipped');
  expect((await get(page,card)).labels).toEqual(['Design']);
  expect((await get(page,team.issue)).labels).toEqual([]);
});
