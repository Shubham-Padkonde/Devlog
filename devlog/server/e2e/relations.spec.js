const { test, expect, button, field, post, live, url } = require('./team')('Priya', 'Alex');

test('links explain a blocker, open its source and support a keyboard unlink', async ({ team }) => {
  const page = team.owner.page;
  const other = await post(page, 'issues', {
    projectId: team.project._id, title: 'Update retry policy', assignee: team.member.user._id,
  });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto(team.link);
  await live(page);
  const group = page.getByRole('region', { name: 'Linked issues' });
  async function add(kind) {
    await button(group, 'Link issue').click();
    await field(group, 'Relationship').selectOption(kind);
    await field(group, 'Find an issue to link').fill(other.issueId);
    await group.getByRole('button', { name: new RegExp(other.issueId) }).click();
  }
  await add('blockedBy');
  await expect(group).toContainText('Blocked since');
  await expect(group).toContainText('Blocked by · Backlog · Alex');
  await group.getByRole('link', { name: /Update retry policy/ }).click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: other.title })).toBeVisible();
  await expect(group).toContainText('Blocks · Backlog · Alex');
  await group.getByRole('link', { name: /Private draft/ }).click();
  const unlink = button(group, 'Remove Blocked by link to ' + other.issueId);
  await unlink.press('Enter');
  await expect(group).not.toContainText('Blocked since');
  await expect(group).not.toContainText(other.title);
  await add('parent');
  await expect(group).toContainText('Parent · Backlog · Alex');
  await page.reload();
  await expect(group).toContainText('Parent · Backlog · Alex');
  await expect(group).toContainText(other.title);
});

test('Today and copied handoffs link both sides of a blocker until it is resolved', async ({ team }) => {
  const priya = team.owner.page;
  const alex = team.member.page;
  const blocker = await post(priya, 'issues', {
    projectId: team.project._id, title: 'Update retry policy', assignee: team.owner.user._id,
  });
  const linked = await post(priya, 'issues/' + team.issue._id + '/links', {
    kind: 'blockedBy', target: blocker._id, expectedVersion: team.issue.__v,
  });
  await alex.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: url });
  const started = Date.now();
  await alex.goto(url + '/today');
  await live(alex);
  const waiting = alex.getByRole('region', { name: 'Waiting on you' });
  const blocked = waiting.getByRole('link', { name: /Update retry policy/ });
  const source = team.board + '?issue=' + blocker._id;
  await expect(blocked).toHaveAttribute('href', new URL(source).pathname + '?issue=' + blocker._id);
  await expect(waiting).toContainText('Update retry policy · Priya');
  console.log('Pilot Today to identified blocker (ms)', Date.now() - started);
  await button(alex, 'Prepare handoff').click();
  const modal = alex.getByRole('dialog', { name: 'Prepare handoff' });
  await expect(modal.getByLabel('Blocked work · ' + team.issue.issueId)).toHaveValue(/Update retry policy/);
  await button(modal, 'Preview').click();
  await button(modal, 'Copy handoff').click();
  await expect(alex.getByText('Handoff copied')).toBeVisible();
  const copy = await alex.evaluate(() => navigator.clipboard.readText());
  expect(copy).toContain(team.link);
  expect(copy).toContain(source);
  await alex.keyboard.press('Escape');
  const done = await post(priya, 'issues/' + blocker._id + '/move', {
    status: 'done', expectedRevision: linked.projectRevision,
  });
  await expect(blocked).toHaveCount(0);
  await expect(waiting.getByRole('link', { name: 'Resume work' })).toBeVisible();
  await post(priya, 'issues/' + blocker._id + '/move', {
    status: 'backlog', expectedRevision: done.projectRevision,
  });
  await expect(blocked).toBeVisible();
});
