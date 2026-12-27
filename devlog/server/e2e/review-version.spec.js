const { test, expect, button, post, live, url } = require('./team')('Priya', 'Alex');

test('review labels follow content changes and ignore board ordering', async ({ team }) => {
  const priya = team.owner.page;
  const alex = team.member.page;
  const path = 'issues/' + team.issue._id;
  await post(priya, path + '/reviews', { reviewer: team.member.user._id, expectedVersion: team.issue.__v });
  const other = await post(priya, 'issues', { projectId: team.project._id, title: 'Neighbor' });
  await post(priya, path + '/move', { status: 'backlog', toIndex: 1, expectedRevision: other.projectRevision });

  await alex.goto(team.link);
  await live(alex);
  const reviews = alex.getByRole('region', { name: 'DevLog reviews' });
  await expect(reviews).toContainText('Requested on version 1');
  await expect(reviews).not.toContainText('The issue changed');
  await button(reviews, 'Approve version 1').click();
  await expect(reviews).toContainText('Alex approved on version 1');

  const current = await (await priya.request.get(url + '/api/' + path)).json();
  await post(priya, path + '/move', { status: 'backlog', toIndex: 0, expectedRevision: current.projectRevision });
  await alex.reload();
  await live(alex);
  await expect(reviews).toContainText('Alex approved on version 1');
  await expect(reviews).not.toContainText('Issue changed since this review');
  await post(priya, path + '/comments', { text: 'Additional context' });
  await expect(reviews).toContainText('Issue changed since this review');
});
