const { test, expect, button, post, live, headers, url } = require('./team')('Priya', 'Alex', {
  Priya: { timezoneId: 'America/Los_Angeles' },
  Alex: { timezoneId: 'Asia/Kolkata' },
});

async function ready(page, width) {
  await page.setViewportSize({ width, height: width === 1440 ? 940 : 820 });
  await live(page);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

// Screenshots stay in Playwright's output directory. This uses fictional identities only.
test('Today is optional, responsive, and prepares a scoped, editable handoff with verified links', async ({
  team,
}, info) => {
  const priya = team.owner.page;
  const alex = team.member.page;
  const board = 'projects/' + team.project._id;
  const update = async (path, data) => {
    const response = await priya.request.put(url + '/api/' + path, { headers, data });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  await update(board, { expectedRevision: team.issue.projectRevision, name: 'Checkout platform' });
  const completed = await update('issues/' + team.issue._id, {
    expectedVersion: team.issue.__v,
    title: 'Validate refund amounts before submission',
  });
  await post(priya, 'issues/' + completed._id + '/move', {
    status: 'done',
    expectedRevision: completed.projectRevision,
  });
  const issue = await post(priya, 'issues', {
    projectId: team.project._id,
    title: 'Prevent duplicate charges on checkout retry',
    status: 'review',
  });
  await post(priya, 'issues/' + issue._id + '/reviews', {
    reviewer: team.member.user._id,
    expectedVersion: issue.__v,
  });
  await post(priya, 'issues', {
    projectId: team.project._id,
    title: 'Check signed-in sessions on mobile',
    assignee: team.member.user._id,
    status: 'in-progress',
  });
  await post(priya, 'projects', { name: 'Private roadmap' });
  await alex.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: url });
  await alex.emulateMedia({ reducedMotion: 'reduce' });
  await alex.goto(url + '/today');
  await alex.getByLabel('Start here on this device').check();
  await alex.goto(url);
  await expect(alex).toHaveURL(url + '/today');
  await expect(alex.getByText('Priya requested your review.')).toBeVisible();
  await ready(alex, 1440);
  await alex.screenshot({ path: info.outputPath('today.png'), animations: 'disabled', fullPage: true });
  await alex.getByRole('switch', { name: 'Dark mode' }).click();
  await ready(alex, 768);
  await ready(alex, 360);
  await alex.screenshot({ path: info.outputPath('today-phone.png'), animations: 'disabled', fullPage: true });
  await alex.getByRole('link', { name: 'Review issue' }).click();
  const drawer = alex.getByRole('dialog');
  await expect(button(drawer, 'Approve version 1')).toBeEnabled();
  await button(drawer, 'Request changes').scrollIntoViewIfNeeded();
  await ready(alex, 360);
  expect(await drawer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await alex.screenshot({ path: info.outputPath('review-phone.png'), animations: 'disabled' });
  await alex.keyboard.press('Escape');
  await expect(alex).toHaveURL(url + '/today');
  await expect(alex.getByRole('link', { name: 'Review issue' })).toBeFocused();
  await button(alex, 'Prepare handoff').click();
  const modal = alex.getByRole('dialog', { name: 'Prepare handoff' });
  await modal.getByLabel('Completed in').selectOption('168');
  const edit = modal.getByLabel('Completed · ' + completed.issueId);
  await expect(edit).toHaveValue(completed.title);
  await edit.fill('Verified refunds in the checkout form');
  await button(modal, 'Preview').click();
  await expect(modal).toContainText('Verified refunds');
  await expect(modal).not.toContainText('Private roadmap');
  await expect(modal.getByRole('link', { name: issue.issueId })).toHaveAttribute(
    'href',
    '/projects/' + team.project._id + '/board?issue=' + issue._id
  );
  expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await ready(alex, 768);
  await alex.screenshot({ path: info.outputPath('handoff.png'), animations: 'disabled' });
  await button(modal, 'Copy handoff').click();
  await expect(alex.getByText('Handoff copied')).toBeVisible();
  const copy = await alex.evaluate(() => navigator.clipboard.readText());
  expect(copy).toContain('Verified refunds');
  expect(copy).toMatch(/Asia\/(Kolkata|Calcutta)/);
  expect(copy).toContain(team.link);
  expect(copy).toContain(team.board + '?issue=' + issue._id);
  expect(copy).not.toContain('Private roadmap');
  const removed = await priya.request.delete(url + '/api/' + team.members + '/' + team.member.user._id, {
    headers,
  });
  expect(removed.ok()).toBe(true);
  await expect(modal).toHaveCount(0);
  await expect(alex.locator('body')).not.toContainText('Checkout platform');
  await expect(alex.locator('body')).not.toContainText('Verified refunds');
});

test('Kolkata and San Francisco display the same activity across the daylight-saving boundary', async ({
  team,
}) => {
  // The two local times straddle the spring-forward gap in California.
  const Activity = require('../models/Activity');
  const times = ['2026-03-08T09:59:00.000Z', '2026-03-08T10:01:00.000Z'];
  const pages = [team.owner.page, team.member.page];
  const actions = [team.member, team.owner];
  for (const [index, time] of times.entries()) {
    for (const author of actions) {
      const detail = await post(author.page, 'issues/' + team.issue._id + '/comments', {
        text: 'Time check ' + index,
      });
      // Only the fictional test clock changes. The app has no public history mutation route.
      await Activity.collection.updateOne(
        { comment: new (require('mongoose').Types.ObjectId)(detail.comments.at(-1)._id) },
        { $set: { at: new Date(time) } }
      );
    }
  }
  for (const page of pages) {
    await page.goto(url + '/today');
    await live(page);
    const rows = page.locator('.event').filter({ hasText: 'left a comment' }).locator('time');
    await expect(rows).toHaveCount(2);
    for (const [index, time] of times.entries()) {
      const item = rows.nth(index);
      await expect(item).toHaveAttribute('datetime', time);
      const expected = await page.evaluate(
        (value) =>
          new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
            new Date(value)
          ),
        time
      );
      await expect(item).toHaveText(expected);
    }
  }
});
