const { test, expect, button, field, headers, post, live, url } = require('./team')('Priya', 'Alex');

const today = url + '/today';
const waiting = (page) => page.getByRole('region', { name: 'Waiting on you' });
const updates = (page) => page.getByRole('region', { name: 'Since you left' });
const review = (page) => waiting(page).getByRole('link', { name: 'Review issue' });

async function requestReview(priya) {
  await field(priya, 'Reviewer').selectOption({ label: 'Alex' });
  await button(priya, 'Request review').click();
  await expect(button(priya, 'Cancel request')).toBeEnabled();
}

test('a returning reviewer keeps concurrent updates unread and resolves the current version across tabs', async ({
  team,
}) => {
  const priya = team.owner.page;
  const alex = team.member.page;
  await post(priya, 'issues/' + team.issue._id + '/move', {
    status: 'done',
    expectedRevision: team.issue.projectRevision,
  });
  const issue = await post(priya, 'issues', { projectId: team.project._id, title: 'Checkout retry' });
  const source = team.board + '?issue=' + issue._id;
  await priya.goto(source);
  await requestReview(priya);

  const second = await alex.context().newPage();
  for (const page of [priya, alex, second]) {
    await page.goto(today);
    await live(page);
  }
  for (const page of [alex, second]) {
    await expect(review(page)).toHaveCount(1);
    await expect(waiting(page).getByRole('article')).toHaveCount(1);
    await expect(waiting(page)).toContainText(issue.title);
    await expect(waiting(page)).toContainText('Priya requested your review');
    await expect(waiting(page)).not.toContainText(team.issue.title);
    await expect(updates(page)).toContainText(team.issue.title);
  }

  // Pause Alex's acknowledgement before MongoDB reads it. Let a later change
  // become visible on the second tab while the original request is in flight.
  const path = url + '/api/projects/' + team.project._id + '/seen';
  const held = alex.waitForRequest(path);
  const gate = Promise.withResolvers();
  await alex.route(
    path,
    async (route) => {
      await gate.promise;
      await route.continue();
    },
    { times: 1 }
  );
  let updated;
  const acknowledged = alex.waitForResponse(path);
  try {
    await button(updates(alex), 'Mark shown as seen').click();
    expect((await held).method()).toBe('POST');
    updated = await post(priya, 'issues/' + issue._id + '/comments', { text: 'Check the second attempt' });
    await expect(updates(second)).toContainText('Priya left a comment');
  } finally {
    gate.resolve();
  }
  expect((await acknowledged).status()).toBe(204);
  for (const page of [alex, second]) {
    await expect(updates(page)).not.toContainText(team.issue.title);
    await expect(updates(page)).toContainText('Priya left a comment');
    await expect(updates(page)).not.toContainText('Priya requested a review from you');
    await expect(updates(page)).not.toContainText('Check the second attempt');
    await expect(review(page)).toHaveCount(1);
  }

  await review(alex).click();
  await expect(alex).toHaveURL(source);
  const drawer = alex.getByRole('dialog');
  await expect(drawer).toContainText('Check the second attempt');
  await expect(drawer).toContainText('The issue changed');
  const version = updated.__v + 1;
  await button(drawer, 'Approve version ' + version).click();
  await expect(drawer).toContainText('Alex approved on version ' + version);
  await expect(updates(priya).getByText(/Alex approved the review/)).toHaveCount(1);
  await expect(updates(priya)).toContainText(issue.title);
  await button(drawer, 'Close').click();
  await expect(alex).toHaveURL(today);
  for (const page of [alex, second]) {
    await expect(waiting(page)).toBeVisible();
    await expect(waiting(page).getByRole('article')).toHaveCount(0);
    await expect(waiting(page)).not.toContainText(issue.title);
    await expect(review(page)).toHaveCount(0);
    await expect(updates(page)).toContainText('Priya left a comment');
  }
});

test('a cancelled review can be requested again and reconnect clears a removed member’s Today', async ({
  team,
}) => {
  const priya = team.owner.page;
  const alex = team.member.page;
  const { page: outsider } = await team.account('Kai');
  let socket;
  await alex.routeWebSocket('**/socket.io/**', (ws) => {
    socket = ws;
    ws.connectToServer();
  });
  await priya.goto(team.link);
  await requestReview(priya);
  await alex.goto(today);
  await live(alex);
  await expect(review(alex)).toHaveCount(1);
  await button(priya, 'Cancel request').click();
  await expect(review(alex)).toHaveCount(0);
  // Cancellation resolves the review only. The assignment still needs Alex.
  await expect(waiting(alex)).toContainText(team.issue.title);
  await requestReview(priya);
  await expect(review(alex)).toHaveCount(1);

  async function noAccess(page) {
    await live(page);
    await expect(waiting(page)).toBeVisible();
    await expect(page.locator('body')).not.toContainText('Private');
    await expect(page.locator('a[href*="' + team.project._id + '"]')).toHaveCount(0);
    const reply = await page.request.get(url + '/api/today');
    expect(await reply.json()).toEqual({ revisions: {}, waiting: [], updates: [] });
  }
  await outsider.goto(today);
  await noAccess(outsider);
  await alex.context().setOffline(true);
  await socket.close();
  await expect(alex.locator('.live')).toHaveText('Offline');
  const removed = await priya.request.delete(url + '/api/' + team.members + '/' + team.member.user._id, {
    headers,
  });
  expect(removed.ok()).toBe(true);
  await alex.context().setOffline(false);
  await noAccess(alex);
});
