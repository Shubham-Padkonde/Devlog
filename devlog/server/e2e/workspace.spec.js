const { test, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const Issue = require('../models/Issue');

let repl, app, url;
const button = (p, name) => p.getByRole('button', { name, exact: true });
const field = (p, name) =>
  ['Assignee', 'Status', 'Priority'].includes(name)
    ? p.getByRole('combobox', { name, exact: true })
    : p.getByLabel(name, { exact: true });
const errors = [];
const assertFits = async (page) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
};
test.beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.LOG_LEVEL = 'silent';
  process.env.JWT_SECRET = randomUUID();
  const port = 5200 + (process.pid % 10000);
  url = process.env.CLIENT_URL = 'http://127.0.0.1:' + port;
  repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  process.env.MONGO_URI = repl.getUri('devlog_demo');
  await mongoose.connect(process.env.MONGO_URI);
  await require('../services/db').initialize();
  const demoUser = await require('../seed')();
  app = await require('../app').createApp({
    mountFixtures: require('../demoAccess')(demoUser),
    redisUrl: '',
  });
  await new Promise((resolve) => app.server.listen(port, '127.0.0.1', resolve));
});
test.afterAll(async () => {
  await app?.close();
  await mongoose.disconnect();
  await repl?.stop();
});
async function fixtureSession(page) {
  expect((await page.request.post(url + '/api/demo', { headers: { 'X-DevLog': '1' } })).ok()).toBe(true);
}
test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on('pageerror', (err) => errors.push(err.message));
  await fixtureSession(page);
  await page.goto(url);
  await expect(page.locator('.card')).toHaveCount(
    await Issue.countDocuments({
      project: (await mongoose.model('Project').findOne({ name: 'DevLog Platform' }))._id,
    })
  );
});
test.afterEach(() => expect(errors).toEqual([]));

test('all five new issue entry points persist, preserve drafts and reload', async ({ page }) => {
  const board = page.url();
  for (const [i, route] of [
    board,
    url + '/dashboard',
    url + '/projects',
    url + '/team',
    url + '/my-issues',
  ].entries()) {
    await page.goto(route);
    await page.locator('.topbar .primary').click();
    const dialog = page.getByRole('dialog');
    const title = 'Browser issue ' + i;
    await field(dialog, 'Title').fill(title);
    await dialog.getByText('Details', { exact: true }).click();
    await field(dialog, 'Assignee').selectOption({ label: 'Alex Morgan' });
    if (i === 0) {
      await page.route('**/api/issues', (r) => r.abort(), { times: 1 });
      await button(dialog, 'Create issue').click();
      await expect(dialog.getByRole('alert')).toBeVisible();
      await expect(field(dialog, 'Title')).toHaveValue(title);
    }
    await button(dialog, 'Create issue').click();
    await expect(dialog).toHaveCount(0);
    expect(await Issue.countDocuments({ title })).toBe(1);
  }
  await page.goto(board);
  await expect(page.locator('.card').filter({ hasText: 'Browser issue' })).toHaveCount(5);
});

test('same-lane keyboard drag persists, two clients converge and reconnect', async ({ page, browser }) => {
  const other = await browser.newPage();
  try {
    let connection;
    await other.routeWebSocket('**/socket.io/**', (ws) => {
      connection = ws;
      ws.connectToServer();
    });
    await fixtureSession(other);
    await other.goto(url);
    await expect(other.locator('.live')).toHaveText('Live');
    const cards = (p) => p.locator('.column').first().locator('.draggable');
    const before = await cards(page).locator('h3').allTextContents();
    await cards(page).first().focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(350);
    await page.keyboard.press('Space');
    await expect(cards(other).first()).toContainText(before[1]);
    await expect(page.locator('dialog')).toHaveCount(0);
    await page.reload();
    await expect(cards(page).nth(1)).toContainText(before[0]);
    await other.context().setOffline(true);
    await connection.close();
    await expect(other.locator('.live')).toHaveText('Offline', { timeout: 50000 });
    await page.locator('.card').first().click();
    await field(page, 'Status').selectOption('review');
    await expect(field(page, 'Status')).toHaveValue('review');
    await other.context().setOffline(false);
    await expect(other.locator('.live')).toHaveText('Live');
    await expect(other.locator('.column').nth(2)).toContainText(before[1]);
  } finally {
    await other.close();
  }
});

test('search, filter, sort, list, dark mode, invite and drawer on narrow screens', async ({ page }) => {
  for (const name of ['Workspace', 'Projects', 'Preferences']) {
    await expect(page.getByRole('navigation', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('heading', { level: 2, name: 'Backlog' })).toBeVisible();
  await expect(page.getByRole('link', { name: /View project members/ })).toBeVisible();
  const first = page.locator('.draggable').first();
  await expect(first).toHaveAccessibleName(new RegExp(await first.locator('.priority').innerText(), 'i'));
  await button(page, 'Invite').click();
  await field(page, 'Account email').fill('leo@example.test');
  await button(page, 'Send invitation').click();
  await expect(page.locator('dialog')).toHaveCount(0);
  await page.getByRole('switch', { name: 'Dark mode' }).click();
  await expect(page.locator('[data-theme]')).toHaveAttribute('data-theme', 'dark');
  await button(page, 'Sort issues').click();
  await button(page, 'Priority').click();
  await button(page, 'Filter issues').click();
  await field(page, 'Priority').selectOption('high');
  await button(page, 'Done').click();
  await expect(page.locator('.priority.medium')).toHaveCount(0);
  await button(page, 'Clear').click();
  for (const width of [320, 375, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 812 });
    await assertFits(page);
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await page.keyboard.press('/');
  await page.keyboard.type('session timeout');
  await expect(page.locator('.card')).toHaveCount(1);
  await button(page, 'List').click();
  await page.locator('.row').first().click();
  await page.waitForURL(/issue=/);
  const link = page.url();
  await page.reload();
  await expect(page.getByRole('dialog')).toContainText('Fix session');
  await button(page, 'Edit').click();
  await field(page, 'Title').fill('Refresh session safely');
  await button(page, 'Save changes').click();
  await expect(page.getByRole('dialog')).toContainText('Refresh session safely');
  await field(page, 'Comment').fill('Reviewed on mobile');
  await button(page, 'Comment').click();
  await expect(page.locator('.comment').last()).toContainText('Reviewed on mobile');
  await page.goto(link);
  await expect(page.getByRole('dialog')).toContainText('Reviewed on mobile');
  await assertFits(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog')).toHaveCount(0);
  await button(page, 'Open menu').click();
  await page.getByRole('link', { name: 'My issues' }).click();
  await expect(page.locator('h1')).toHaveText('My issues');
  await page.keyboard.press('c');
  await expect(field(page, 'Title')).toBeFocused();
  await assertFits(page);
});

test('logout, new account, first project and first issue without a socket', async ({ page }) => {
  await button(page, 'Sign out everywhere').click();
  await page.getByRole('link', { name: 'Create account' }).click();
  await field(page, 'Full name').fill('Test member');
  await field(page, 'Email').fill('new@example.test');
  await field(page, 'Password').fill('sample test password');
  await button(page, 'Create account').click();
  await expect(page.getByRole('heading', { name: 'Create your first project' })).toBeVisible();
  await page.routeWebSocket('**/socket.io/**', (ws) => ws.close());
  await page.reload();
  await page.locator('.topbar .primary').click();
  await field(page, 'Project name').fill('Solo project');
  await button(page.getByRole('dialog'), 'Create project').click();
  await field(page, 'Title').fill('Fresh issue');
  await button(page, 'Create issue').click();
  await page.getByRole('link', { name: 'Solo project', exact: true }).click();
  await expect(page.locator('.card')).toContainText('Fresh issue');
  await page.locator('.card').click();
  await button(page, 'Edit').click();
  await field(page, 'Title').fill('Edited without a socket');
  await button(page, 'Save changes').click();
  await expect(page.locator('dialog h1')).toHaveText('Edited without a socket');
  await expect(page.locator('.live')).toHaveText('Reconnecting');
  await button(page, 'Delete issue').click();
  await button(page, 'Delete').click();
  await expect(page.locator('.card')).toHaveCount(0);
  await expect(page.locator('dialog')).toHaveCount(0);
});
