const { test: base, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');

const port = 17500 + (process.pid % 10000);
const url = 'http://127.0.0.1:' + port;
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
async function live(page) {
  await expect(page.locator('.live')).toHaveText('Live');
}

module.exports = function teamSuite(ownerName = 'Olive', memberName = 'Mira', options = {}, { processImports, github, isolateApp = false } = {}) {
  let repl, app, provider;
  async function listen() {
    app = await require('../app').createApp({
      redisUrl: '', processImports, github: provider?.github, clientDir: process.env.DEVLOG_E2E_DIST,
    });
    await new Promise((resolve) => app.server.listen(port, '127.0.0.1', resolve));
  }
  const test = base.extend({
    team: async ({ browser }, use, testInfo) => {
      const contexts = [];
      const errors = [];
      // Close every client, including signed-out registration pages, before
      // shutting down the isolated Socket.IO server. This also runs on failure.
      async function newPage(contextOptions) {
        const context = await browser.newContext(contextOptions);
        contexts.push(context);
        const page = await context.newPage();
        page.on('pageerror', (error) => errors.push(error.message));
        if (isolateApp) page.on('response', response => {
          if (response.status() === 429) errors.push('Unexpected rate limit on ' + new URL(response.url()).pathname);
        });
        return page;
      }
      async function account(name) {
        const page = await newPage(options[name]);
        const identity = options[name] ? name.toLowerCase() + '-' + testInfo.testId.slice(-6) : randomUUID();
        const credentials = { email: identity + '@example.test', password: randomUUID() };
        const { user } = await post(page, 'auth/register', { ...credentials, name });
        return { page, user, credentials };
      }
      try {
        // All browsers here share a loopback address. Independent write-heavy
        // scenarios need separate app lifetimes and the normal production limits.
        if (isolateApp) await listen();
        const owner = await account(ownerName);
        const member = await account(memberName);
        const project = await post(owner.page, 'projects', { name: 'Private test board' });
        const members = 'projects/' + project._id + '/members';
        const invite = await post(owner.page, 'projects/' + project._id + '/invitations', {
          userId: member.user._id,
        });
        await post(member.page, 'projects/invitations/' + invite._id + '/respond', { action: 'accept' });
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
          newPage,
          provider,
          issue,
          project,
          link: board + '?issue=' + issue._id,
          board,
          members,
        });
        expect(errors).toEqual([]);
      } finally {
        await Promise.all(contexts.map((c) => c.close()));
        if (isolateApp) {
          await app?.close();
          app = null;
        }
      }
    },
  });
  test.beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.LOG_LEVEL = 'silent';
    process.env.JWT_SECRET = randomUUID();
    process.env.CLIENT_URL = url;
    repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
    process.env.MONGO_URI = repl.getUri('devlog_collaboration');
    await mongoose.connect(process.env.MONGO_URI);
    await require('../services/db').initialize();
    provider = await github?.();
    if (!isolateApp) await listen();
  });
  test.afterAll(async () => {
    await app?.close();
    await provider?.close();
    await mongoose.disconnect();
    await repl?.stop();
  });
  return { test, expect, button, field, headers, post, live, url };
};
