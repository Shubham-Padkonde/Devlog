const { test: base, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');

let repl, app, url;
const button = (page, name) => page.getByRole('button', { name, exact: true });
const field = (page, name) =>
  name === 'Description'
    ? page.getByRole('textbox', { name, exact: true })
    : page.getByLabel(name, { exact: true });
const headers = { 'X-DevLog': '1' };
async function post(page, path, data) {
  const response = await page.request.post(url + '/api/' + path, { headers, data });
  expect(response.ok()).toBe(true);
  return response.json();
}
const test = base.extend({
  team: async ({ browser }, use) => {
    const contexts = [];
    const errors = [];
    async function account(name) {
      const context = await browser.newContext();
      contexts.push(context);
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      const credentials = { email: randomUUID() + '@example.test', password: randomUUID() };
      const { user } = await post(page, 'auth/register', { ...credentials, name });
      return { page, user, credentials };
    }
    try {
      const owner = await account('Olive');
      const member = await account('Mira');
      const project = await post(owner.page, 'projects', { name: 'Private test board' });
      const members = 'projects/' + project._id + '/members';
      await post(owner.page, members, { userId: member.user._id });
      const issue = await post(owner.page, 'issues', {
        projectId: project._id,
        title: 'Private draft',
        assignee: member.user._id,
      });
      const board = url + '/projects/' + project._id + '/board';
      await use({
        owner,
        member,
        account,
        issue,
        project,
        link: board + '?issue=' + issue._id,
        board,
        members,
      });
      expect(errors).toEqual([]);
    } finally {
      await Promise.all(contexts.map((c) => c.close()));
    }
  },
});
test.beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.LOG_LEVEL = 'silent';
  process.env.JWT_SECRET = randomUUID();
  const port = 17500 + (process.pid % 10000);
  url = process.env.CLIENT_URL = 'http://127.0.0.1:' + port;
  repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  process.env.MONGO_URI = repl.getUri('devlog_collaboration');
  await mongoose.connect(process.env.MONGO_URI);
  await require('../services/db').initialize();
  app = await require('../app').createApp({ redisUrl: '' });
  await new Promise((resolve) => app.server.listen(port, '127.0.0.1', resolve));
});
test.afterAll(async () => {
  await app?.close();
  await mongoose.disconnect();
  await repl?.stop();
});

async function edit(page) {
  await button(page, 'Edit').click();
  await expect(field(page, 'Title')).toBeVisible();
}
async function live(page) {
  await expect(page.locator('.live')).toHaveText('Live');
}

test('two editors merge independent changes, resolve shared fields and reconfirm stale deletion', async ({
  team,
}) => {
  const {
    owner: { page: a },
    member: { page: b },
    link,
    issue,
  } = team;
  await Promise.all([a.goto(link), b.goto(link)]);
  await Promise.all([live(a), live(b)]);
  await edit(a);
  await edit(b);
  await field(b, 'Description').fill('Member notes');
  await field(a, 'Title').fill('Owner title');
  await button(a, 'Save changes').click();
  await expect(field(b, 'Title')).toHaveValue('Owner title');
  await expect(field(b, 'Description')).toHaveValue('Member notes');
  const request = b.waitForRequest((r) => r.method() === 'PUT');
  await button(b, 'Save changes').click();
  expect((await request).postDataJSON()).toEqual({ description: 'Member notes', expectedVersion: 1 });
  await expect(a.locator('dialog')).toContainText('Member notes');
  await edit(a);
  await edit(b);
  await field(a, 'Title').fill('Latest server title');
  await field(b, 'Title').fill('My private draft');
  await button(a, 'Save changes').click();
  await expect(b.locator('.conflict')).toContainText('Latest server title');
  await expect(b.locator('.conflict')).toContainText('My private draft');
  await expect(button(b, 'Save changes')).toBeDisabled();
  await button(b, 'Keep mine').click();
  await b.route('**/api/issues/' + issue._id, (route) =>
    route.request().method() === 'PUT' ? route.abort() : route.continue()
  );
  await button(b, 'Save changes').click();
  await expect(b.locator('dialog [role=alert]')).toBeVisible();
  await expect(field(b, 'Title')).toHaveValue('My private draft');
  await b.unroute('**/api/issues/' + issue._id);
  await button(b, 'Save changes').click();
  await expect(a.locator('dialog h1')).toHaveText('My private draft');
  await button(a, 'Delete issue').click();
  await edit(b);
  await field(b, 'Title').fill('Edited after confirmation');
  await button(b, 'Save changes').click();
  await expect(a.locator('dialog h1')).toHaveText('Edited after confirmation');
  await button(a, 'Delete').click();
  await expect(a.locator('dialog [role=alert]')).toContainText('confirm deletion again');
  await expect(button(a, 'Delete')).toHaveCount(0);
  await button(a, 'Delete issue').click();
  await button(a, 'Delete').click();
  await expect(b.locator('dialog')).toHaveCount(0);
  await expect(b.locator('.card')).toHaveCount(0);
});

test('owner removes a member with a drawer, a creation dialog and My issues open; outsider never sees content', async ({
  team,
}) => {
  const { owner, member, link, board, members, issue } = team;
  const outsider = await team.account('Oren');
  const drawer = member.page;
  const create = await drawer.context().newPage();
  const mine = await drawer.context().newPage();
  await Promise.all([
    drawer.goto(link),
    create.goto(board),
    mine.goto(url + '/my-issues'),
    outsider.page.goto(link),
  ]);
  await expect(outsider.page.getByText('Project unavailable')).toBeVisible();
  await expect(outsider.page.locator('body')).not.toContainText('Private');
  expect((await outsider.page.request.get(url + '/api/issues/' + issue._id)).status()).toBe(404);
  await Promise.all([live(drawer), live(create), live(mine)]);
  await expect(button(drawer, 'Delete issue')).toHaveCount(0);
  await edit(drawer);
  await field(drawer, 'Title').fill('Sensitive draft');
  await create.locator('.topbar .primary').click();
  await field(create, 'Title').fill('Sensitive new issue');
  await expect(mine.locator('.row')).toContainText('Private draft');
  const removed = await owner.page.request.delete(url + '/api/' + members + '/' + member.user._id, {
    headers,
  });
  expect(removed.status()).toBe(200);
  for (const page of [drawer, create, mine]) {
    await expect(page.locator('dialog')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('Private');
  }
  await expect(mine.locator('.row')).toHaveCount(0);
  await drawer.reload();
  await expect(drawer.getByText('Project unavailable')).toBeVisible();
});

test('creator deletes from mobile, member loses access and a stale confirmation cannot delete', async ({
  team,
}) => {
  const {
    owner: { page: creator },
    member: { page: invited },
    project,
    link,
  } = team;
  await creator.setViewportSize({ width: 375, height: 812 });
  await Promise.all([creator.goto(url + '/projects'), invited.goto(url + '/dashboard')]);
  await Promise.all([live(creator), live(invited)]);
  const action = 'Delete project ' + project.name;
  await expect(invited.locator('.project-row')).toContainText(project.name);
  await expect(button(invited, action)).toHaveCount(0);
  await expect(button(invited, 'Edit ' + project.name)).toHaveCount(0);
  await button(creator, 'Edit ' + project.name).click();
  await button(creator, 'Delete project').click();
  await expect(creator.getByRole('dialog')).toContainText('1 issue and all comments');
  await button(creator, 'Cancel').click();
  await expect(field(creator, 'Project name')).toHaveValue(project.name);
  await button(creator, 'Cancel').click();
  await button(creator, action).click();
  await expect(button(creator, 'Cancel')).toBeFocused();
  await post(invited, 'issues', { projectId: project._id, title: 'New work' });
  await expect(button(creator, 'Review changes')).toBeVisible();
  await expect(button(creator, 'Delete project')).toHaveCount(0);
  await invited.goto(link);
  await live(invited);
  await expect(invited.getByRole('dialog')).toBeVisible();
  await button(creator, 'Review changes').click();
  await expect(creator.getByRole('dialog')).toContainText('2 issues and all comments');
  await button(creator, 'Delete project').click();
  await expect(creator.getByText('Create your first project')).toBeVisible();
  await expect(invited.getByRole('dialog')).toHaveCount(0);
  await expect(invited.getByText('Project unavailable')).toBeVisible();
  await expect(invited.locator('body')).not.toContainText(project.name);
  await creator.reload();
  await expect(creator.getByText('Create your first project')).toBeVisible();
});

test('board settings allow only the creator to delete and return to Projects', async ({ team }) => {
  const { owner, member, board, project } = team;
  const creator = owner.page;
  await Promise.all([creator.goto(board), member.page.goto(board)]);
  await Promise.all([live(creator), live(member.page)]);
  await expect(button(member.page, 'Edit project')).toHaveCount(0);
  await button(creator, 'Pin project').click();
  await button(creator, 'Edit project').click();
  await button(creator, 'Delete project').click();
  await expect(creator.getByRole('dialog')).toContainText(project.name);
  await button(creator, 'Delete project').click();
  await expect(creator).toHaveURL(url + '/projects');
  await expect(creator.getByText('Create your first project')).toBeVisible();
  await expect(member.page.getByText('Project unavailable')).toBeVisible();
  await creator.goto(board);
  await expect(creator.getByText('Project unavailable')).toBeVisible();
});

test('a failed reconnect stays Syncing and delayed replies cannot replace newer data', async ({ team }) => {
  const { owner, member, board, issue } = team;
  const page = member.page;
  let socket;
  await page.routeWebSocket('**/socket.io/**', (ws) => {
    socket = ws;
    ws.connectToServer();
  });
  await page.goto(board);
  await live(page);
  let failed = 0;
  await page.route('**/api/dashboard', (r) => {
    failed++;
    return r.fulfill({ status: 503, json: {} });
  });
  await socket.close();
  await expect(page.locator('.live')).toHaveText('Reconnecting');
  await expect.poll(() => failed).toBeGreaterThan(0);
  await expect(page.locator('.live')).toHaveText('Syncing');
  await expect(page.getByText('Refresh failed. Retry')).toBeVisible();
  await page.unroute('**/api/dashboard');
  await live(page);
  let release;
  const delay = new Promise((resolve) => {
    release = resolve;
  });
  let waiting = false;
  await page.route(
    '**/api/issues?*',
    async (route) => {
      const response = await route.fetch();
      waiting = true;
      await delay;
      await route.fulfill({ response }).catch(() => {});
    },
    { times: 1 }
  );
  async function change(title, expectedVersion) {
    const saved = await owner.page.request.put(url + '/api/issues/' + issue._id, {
      headers,
      data: { title, expectedVersion },
    });
    expect(saved.ok()).toBe(true);
  }
  try {
    await change('Older reply', 0);
    await expect.poll(() => waiting).toBe(true);
    await expect(page.locator('.live')).toHaveText('Syncing');
    await change('Latest reply', 1);
    await expect(page.locator('.card')).toContainText('Latest reply');
  } finally {
    release();
  }
  await live(page);
  await expect(page.locator('.card')).toContainText('Latest reply');
});

test('direct issue login and refresh, remote sign-out and server-side session expiration', async ({
  team,
  browser,
}) => {
  const { owner, link, member } = team;
  const fresh = await browser.newPage();
  try {
    await fresh.goto(link);
    await field(fresh, 'Email').fill(owner.credentials.email);
    await field(fresh, 'Password').fill(owner.credentials.password);
    await button(fresh, 'Sign in').click();
    await expect(fresh.locator('dialog h1')).toHaveText('Private draft');
    await fresh.reload();
    await expect(fresh.locator('dialog h1')).toHaveText('Private draft');
    await live(fresh);
    await owner.page.goto(url + '/dashboard');
    await button(owner.page, 'Sign out everywhere').click();
    await expect(button(fresh, 'Sign in')).toBeVisible();
    await expect(fresh.locator('body')).not.toContainText('Private');
    const token = jwt.sign({ sub: member.user._id, v: 0 }, process.env.JWT_SECRET, { expiresIn: '7s' });
    await member.page.context().addCookies([{ name: 'devlog', value: token, url, httpOnly: true }]);
    await member.page.goto(link);
    await expect(member.page.locator('dialog h1')).toHaveText('Private draft');
    await live(member.page);
    await expect(button(member.page, 'Sign in')).toBeVisible({ timeout: 16000 });
    await expect(member.page.locator('body')).not.toContainText('Private');
  } finally {
    await fresh.close();
  }
});

test('two owner tabs resolve a project conflict and a 65-card board locks partial drag', async ({
  team,
}) => {
  const {
    owner: { page: a, user },
    project,
    board,
    issue,
  } = team;
  const b = await a.context().newPage();
  for (const page of [a, b]) {
    await page.goto(url + '/projects');
    await live(page);
    await button(page, 'Edit Private test board').click();
  }
  await field(b, 'Project name').fill('Second draft');
  await field(b, 'Description').fill('Independent project notes');
  await field(a, 'Project name').fill('Updated name');
  await button(a, 'Save changes').click();
  await expect(b.locator('.conflict')).toContainText('Updated name');
  await button(b, 'Use server').click();
  await button(b, 'Save changes').click();
  await expect(b.locator('h1')).toHaveText('Updated name');
  const response = await a.request.get(url + '/api/projects/' + project._id);
  expect(await response.json()).toMatchObject({
    name: 'Updated name',
    description: 'Independent project notes',
  });
  await b.close();
  // Populate a fresh test board without charging 64 writes to the HTTP limiter.
  const Issue = mongoose.model('Issue');
  await Issue.updateOne({ _id: issue._id }, { priority: 'critical' });
  await Issue.insertMany(
    Array.from({ length: 64 }, (_, i) => ({
      project: project._id,
      reporter: user._id,
      title: 'Later card ' + i,
      issueId: 'PAGE-' + i,
      order: i + 1,
      priority: 'low',
    }))
  );
  await mongoose.model('Project').updateOne({ _id: project._id }, { $inc: { revision: 1 } });
  await a.goto(board);
  await expect(a.locator('.column .count').first()).toHaveText('65');
  await expect(a.locator('.card')).toHaveCount(60);
  await expect(a.locator('.card').first()).toContainText('Private draft');
  const handles = a.locator('[data-rfd-drag-handle-draggable-id]');
  await expect(handles).toHaveCount(0);
  await button(a, 'Load more issues to enable drag').click();
  await expect(a.locator('.card')).toHaveCount(65);
  await expect(handles).toHaveCount(65);
  await button(a, 'Sort issues').click();
  await button(a, 'Priority').click();
  await expect(a.locator('.card').first()).toContainText('Private draft');
  await expect(handles).toHaveCount(0);
  await button(a, 'Clear').click();
  await field(a, 'Search issues').fill('Private draft');
  await expect(a.locator('.card')).toHaveCount(1);
  await expect(handles).toHaveCount(0);
});

test('only the cursor lens blurs and sign-in scenery stays mounted across auth routes', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(url + '/projects');
  const scene = page.locator('.twilight');
  const stars = scene.locator('.meteor').first();
  await expect(stars).toHaveCSS('animation-play-state', 'running');
  const lens = page.locator('.sky-lens');
  const original = await scene.elementHandle();
  await page.mouse.move(136, 165);
  await expect(lens).toHaveCSS('opacity', '1');
  await expect(lens).toHaveCSS('backdrop-filter', 'blur(5px)');
  await expect(lens).toHaveCSS('pointer-events', 'none');
  await expect(lens).toHaveCSS('width', '120px');
  await expect.poll(() => lens.boundingBox()).toMatchObject({ x: 76, y: 105 });
  await page.mouse.move(242, 201, { steps: 6 });
  await expect.poll(() => lens.boundingBox()).toMatchObject({ x: 182, y: 141 });
  await field(page, 'Email').hover();
  await expect(lens).toHaveCSS('opacity', '0');
  await expect(scene).toHaveCSS('filter', 'none');
  await expect(page.getByRole('form')).toHaveCSS('filter', 'none');
  await field(page, 'Password').fill('example');
  await button(page, 'Show password').click();
  await expect(field(page, 'Password')).toHaveAttribute('type', 'text');
  await expect(scene).toHaveCSS('filter', 'none');
  await expect(page.locator('.sky-toggle')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /background animation/i })).toHaveCount(0);
  const cursor = await page.request.get(url + '/sky-pointer.svg');
  expect(cursor.ok()).toBe(true);
  expect((await cursor.text()).match(/<path /g)).toHaveLength(2);
  await page.getByRole('link', { name: 'Create account' }).click();
  await expect(field(page, 'Full name')).toBeVisible();
  expect(await original.evaluate((node) => node.isConnected)).toBe(true);
  await expect(field(page, 'Password')).toHaveValue('');
  await page.mouse.move(100, 140);
  await expect(lens).toHaveCSS('opacity', '1');
  await expect(stars).toHaveCSS('animation-play-state', 'running');
  await expect(page.locator('.sky-toggle')).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(stars).toHaveCSS('animation-name', 'none');
  await expect(page.locator('.sky-toggle')).toBeHidden();
  await expect(lens).toBeHidden();
  await expect(field(page, 'Email')).toBeEditable();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
