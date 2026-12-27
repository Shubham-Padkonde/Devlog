const { test, expect, button, field, post, live, url } = require('./team')('Priya', 'Alex');

test('a mention opens its exact source beyond the newest page and supports muting', async ({ team }) => {
  const priya = team.owner.page;
  const alex = team.member.page;
  await alex.setViewportSize({ width: 360, height: 780 });
  await priya.goto(team.link);
  await live(priya);
  const thread = priya.getByRole('region', { name: 'Discussion' });
  await field(thread, 'Comment').fill('Can you check the retry?');
  await field(thread, 'Mention a member').selectOption({ label: 'Alex' });
  await button(thread, 'Comment').click();
  await expect(thread.locator('.comment')).toContainText('@Alex');
  await expect(field(thread, 'Comment')).toHaveValue('');
  for (let i = 1; i <= 21; i++) {
    await post(priya, 'issues/' + team.issue._id + '/comments', { text: 'Follow-up ' + i });
  }

  await alex.goto(url + '/today');
  await live(alex);
  const inbox = alex.getByRole('region', { name: 'Mentions' });
  await expect(inbox.getByRole('link')).toHaveCount(1);
  await expect(inbox).toContainText('Priya mentioned you');
  await expect(inbox).not.toContainText('Can you check the retry?');
  await button(inbox, 'Mute project mentions').click();
  await expect(inbox.getByRole('link')).toHaveCount(0);
  await button(inbox, 'Unmute project mentions').click();
  await inbox.getByRole('link').click();
  await expect(alex).toHaveURL(/&comment=[0-9a-f]{24}/);
  const drawer = alex.getByRole('dialog');
  await expect(drawer.locator('.mention-source')).toContainText('Can you check the retry?');
  await expect(drawer.getByText('Follow-up 1', { exact: true })).toHaveCount(0);
  await button(drawer, 'Load earlier comments').click();
  const comments = drawer.locator('.comment');
  await expect(comments).toHaveCount(22);
  await expect(comments.first()).toContainText('Can you check the retry?');
  await expect(comments.nth(1)).toContainText('Follow-up 1');
  await expect(comments.last()).toContainText('Follow-up 21');
  await expect(drawer.locator('.mention-source')).toHaveCount(1);
  await button(drawer, 'Close').click();
  await expect(alex).toHaveURL(url + '/today');
});
