const { test, expect, button, field, post, live, url, headers } = require('./team')('Priya', 'Alex');
const Issue = require('../models/Issue');

const today = url + '/today';
const queue = (page) => page.getByRole('region', { name: 'Waiting on you' });
const rows = (page) => queue(page).getByRole('article');
const more = (page) => button(queue(page), 'Load more waiting issues');

async function openQueue(team, count = 45) {
  const { page, user } = team.member;
  // Real card records. Avoid dozens of unrelated notifications in the fixture.
  const start = 1000 + await Issue.countDocuments();
  await Issue.insertMany(Array.from({ length: count - 1 }, (_, i) => ({
    project: team.project._id, title: 'Checkout work ' + i, issueId: 'DL-' + (start + i),
    reporter: team.owner.user._id, assignee: user._id, order: i + 1,
  })));
  await page.setViewportSize({ width: 850, height: 560 });
  await page.goto(today);
  await live(page);
  await expect(rows(page)).toHaveCount(20);
  await more(page).click();
  await expect(rows(page)).toHaveCount(Math.min(40, count));
  return page;
}

async function follow(page, link) {
  const href = await link.getAttribute('href');
  await link.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  await link.focus();
  const y = await link.evaluate((node) => node.getBoundingClientRect().top);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(url + href);
  await expect(page.getByRole('dialog').getByRole('heading', { level: 1 })).toBeVisible();
  await live(page);
  return { href, y };
}

async function restored(region, { href, y }) {
  const source = region.locator('a[href="' + href + '"]');
  await expect(source).toBeFocused();
  await expect(source).toBeInViewport();
  await expect.poll(async () => Math.abs(await source.evaluate((node) => node.getBoundingClientRect().top) - y))
    .toBeLessThan(3);
}

test('Close restores the exact issue across a changed page boundary and Back restores all three pages', async ({ team }) => {
  const page = await openQueue(team);
  const saved = await follow(page, rows(page).nth(39).getByRole('link'));
  // Push the source from the last row of page two onto page three.
  await post(team.owner.page, 'issues', {
    projectId: team.project._id, assignee: team.member.user._id, title: 'New urgent request',
  });
  await button(page.getByRole('dialog'), 'Close').click();
  await expect(page).toHaveURL(today);
  await restored(queue(page), saved);
  await expect(rows(page)).toHaveCount(46);
  await expect(rows(page).nth(40).getByRole('link')).toHaveAttribute('href', saved.href);
  const reopened = await follow(page, rows(page).nth(41).getByRole('link'));
  await page.goBack();
  await restored(queue(page), reopened);
  await expect(rows(page)).toHaveCount(46);
});

test('a later mention restores its exact comment and the preceding waiting pages on mobile', async ({ team }) => {
  for (let i = 0; i < 23; i++) {
    await post(team.owner.page, 'issues/' + team.issue._id + '/comments', {
      text: 'Review attempt ' + i, mentions: [team.member.user._id],
    });
  }
  const page = await openQueue(team, 26);
  await page.setViewportSize({ width: 375, height: 660 });
  const inbox = page.getByRole('region', { name: 'Mentions' });
  await button(inbox, 'Load older mentions').click();
  await expect(inbox.getByRole('link')).toHaveCount(23);
  const saved = await follow(page, inbox.getByRole('link').nth(21));
  await expect(page.locator('.mention-source')).toContainText('Review attempt 1');
  await page.keyboard.press('Escape');
  await restored(inbox, saved);
  await expect(rows(page)).toHaveCount(26);
  await expect(inbox.getByRole('link')).toHaveCount(23);
});

test('a restored queue never focuses the next issue in place of a resolved assignment', async ({ team }) => {
  const page = await openQueue(team, 31);
  const saved = await follow(page, rows(page).nth(24).getByRole('link'));
  const id = new URL(saved.href, url).searchParams.get('issue');
  const issue = await (await page.request.get(url + '/api/issues/' + id)).json();
  await post(team.owner.page, 'issues/' + id + '/move', { status: 'done', expectedRevision: issue.projectRevision });
  await button(page.getByRole('dialog'), 'Close').click();
  await expect(rows(page)).toHaveCount(30);
  await expect(queue(page).locator('a[href="' + saved.href + '"]')).toHaveCount(0);
  await expect(queue(page).getByRole('heading', { level: 2 })).toBeFocused();
});

for (const lost of ['membership', 'session']) {
  test('return after loss of ' + lost + ' never replays a private page or focuses a different issue', async ({ team }) => {
    const page = await openQueue(team, 28);
    const saved = await follow(page, rows(page).nth(24).getByRole('link'));
    const requests = [];
    page.on('request', (request) => {
      if (request.url().includes('/api/today?cursor=')) requests.push(request.url());
    });
    if (lost === 'membership') {
      const response = await team.owner.page.request.delete(url + '/api/' + team.members + '/' + team.member.user._id, { headers });
      expect(response.ok()).toBe(true);
    } else {
      const { credentials } = await team.account('Kai');
      expect((await page.request.post(url + '/api/auth/logout', { headers })).ok()).toBe(true);
      await field(page, 'Email').fill(credentials.email);
      await field(page, 'Password').fill(credentials.password);
      await button(page, 'Sign in').click();
    }
    await expect(page.getByText('Project unavailable')).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(today);
    await expect(queue(page)).toContainText('No open reviews');
    await live(page);
    await expect(page.locator('body')).not.toContainText('Checkout work');
    await expect(page.locator('a[href="' + saved.href + '"]')).toHaveCount(0);
    await expect(page.locator('a:focus')).toHaveCount(0);
    expect(requests).toEqual([]);
  });
}

test('revocation during a delayed page restore discards an already authorized response', async ({ team }) => {
  const page = await openQueue(team, 30);
  const updates = page.getByRole('region', { name: 'Since you left' });
  const link = updates.getByRole('link', { name: /Private draft/ });
  const saved = await follow(page, link);
  const hold = Promise.withResolvers();
  const released = Promise.withResolvers();
  let waiting;
  await page.route('**/api/today?cursor=*', async (route) => {
    const response = await route.fetch();
    waiting = (await response.json()).waiting;
    await hold.promise;
    await route.fulfill({ response });
    released.resolve();
  }, { times: 1 });
  try {
    await button(page.getByRole('dialog'), 'Close').click();
    await expect.poll(() => waiting?.length).toBe(10);
    const response = await team.owner.page.request.delete(url + '/api/' + team.members + '/' + team.member.user._id, { headers });
    expect(response.ok()).toBe(true);
    await expect(queue(page)).toContainText('No open reviews');
  } finally {
    hold.resolve();
  }
  await released.promise;
  await live(page);
  await expect(rows(page)).toHaveCount(0);
  await expect(page.locator('a[href="' + saved.href + '"]')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Checkout work');
  await expect(page.locator('a:focus')).toHaveCount(0);
});
