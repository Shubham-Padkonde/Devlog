const { test, expect, button, post, live, url } = require('./team')('Priya', 'Alex');

test('Today and review history load additional pages and discard them when the project changes', async ({ team }) => {
  const priya = team.owner.page;
  const alex = team.member.page;
  const path = 'issues/' + team.issue._id + '/reviews';
  for (let i = 0; i < 21; i++) {
    await post(priya, 'issues', {
      projectId: team.project._id, title: 'Task ' + i, assignee: team.member.user._id,
    });
    const detail = await post(priya, path, { reviewer: team.member.user._id, expectedVersion: 0 });
    await post(priya, path + '/' + detail.reviews[0]._id, { action: 'cancel', expectedVersion: 0 });
  }
  await alex.goto(url + '/today');
  await live(alex);
  const waiting = alex.getByRole('region', { name: 'Waiting on you' });
  await expect(waiting.getByRole('article')).toHaveCount(20);
  await expect(waiting).toContainText('Showing 20 of 22');
  await button(waiting, 'Load more waiting issues').click();
  await expect(waiting.getByRole('article')).toHaveCount(22);
  await post(priya, path, { reviewer: team.member.user._id, expectedVersion: 0 });
  await expect(waiting.getByRole('article')).toHaveCount(20);
  await waiting.getByRole('link', { name: 'Review issue' }).click();
  const drawer = alex.getByRole('dialog');
  await drawer.getByText('Earlier reviews (20)').click();
  const old = drawer.getByText('Review cancelled for Alex');
  await expect(old).toHaveCount(19);
  await button(drawer, 'Load more reviews').click();
  await expect(old).toHaveCount(21);
  await button(drawer, 'Approve version 1').click();
  await expect(drawer).toContainText('Alex approved on version 1');
  await expect(old).toHaveCount(19);
});
