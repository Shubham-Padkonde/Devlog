const { randomUUID } = require('node:crypto');
const { fakeGithub, pull } = require('../test/fixtures/github');
const { test, expect, button, field, headers, live, url } = require('./team')(
  'Leah', 'Nolan', { Leah: { timezoneId: 'Asia/Kolkata' }, Nolan: { timezoneId: 'America/Los_Angeles' } },
  { github: fakeGithub }
);

const select = (page, name) => page.getByRole('combobox', { name, exact: true });
const link = (page, name) => page.getByRole('link', { name, exact: true });
const region = (page, name) => page.getByRole('region', { name, exact: true });
const phone = { width: 360, height: 820 };
const desktop = { width: 1400, height: 960 };

async function evidence(page, name) {
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll('dialog[open],.eng-development')].every(el => el.scrollWidth <= el.clientWidth))).toBe(true);
  if (process.env.ENGINEERING_AXE_PATH) {
    await page.evaluate(require('node:fs').readFileSync(process.env.ENGINEERING_AXE_PATH, 'utf8'));
    const violations = await page.evaluate(async () => (await window.axe.run()).violations.map(
      v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })));
    expect(violations, name).toEqual([]);
  }
  if (process.env.ENGINEERING_EVIDENCE)
    await page.screenshot({ path: process.env.ENGINEERING_EVIDENCE + '/' + name + '.png', animations: 'disabled' });
}

async function connect(team) {
  const page = team.owner.page;
  await page.setViewportSize(desktop);
  await page.goto(team.board);
  await live(page);
  await link(page, 'GitHub').press('Enter');
  await button(page, 'Authorize GitHub').press('Enter');
  await page.waitForURL('**/engineering?authorized=1');
  if (team.provider.repositories.length > 1) {
    await button(page, 'Next').click();
    await expect(select(page, 'Repository')).toContainText('lunar/maps');
    await button(page, 'Previous').click();
  }
  await select(page, 'Repository').selectOption(String(team.provider.repo.repoId));
  await button(page, 'Connect repository').click();
  await expect(region(page, 'Repository connection')).toContainText(team.provider.repo.fullName);
  await expect(region(page, 'Project rules')).toContainText('Automation is off');
  return page;
}

async function openIssue(team, page) {
  await page.goto(team.link);
  await live(page);
  await page.getByText('Development', { exact: true }).press('Enter');
  return region(page, 'Development');
}

async function disconnect(page) {
  await button(page, 'Disconnect').click();
  await button(page, 'Keep connected').click();
  await button(page, 'Disconnect').click();
  await button(page, 'Confirm disconnect').click();
  await expect(button(page, 'Choose repository')).toBeVisible();
}

async function opened(team, pr) {
  const { provider, owner } = team;
  const body = JSON.stringify({
    action: 'opened', number: pr.number, pull_request: pr, repository: pr.base.repo,
    installation: { id: provider.repo.installationId },
  });
  const response = await owner.page.request.post(url + '/api/github/webhook', {
    headers: {
      'Content-Type': 'application/json', 'X-Hub-Signature-256': provider.sign(body),
      'X-GitHub-Delivery': randomUUID(), 'X-GitHub-Event': 'pull_request',
    }, data: body,
  });
  expect(response.status()).toBe(202);
}

test('authorize, preview, enable and disable a rule, link and unlink, receive a signed pull and inspect history', async ({ team }) => {
  team.provider.repositories.push({ repoId: 9210, installationId: 8450, fullName: 'lunar/maps', private: false });
  const page = await connect(team);
  team.provider.repositories.pop();
  const fake = team.provider;
  const rule = region(page, 'Project rules');
  await select(page, 'Only when the issue is in').selectOption('backlog');
  await select(page, 'Move the issue to').selectOption('review');
  await button(page, 'Preview rule').click();
  await expect(page.getByText(/When a pull request opens/)).toBeVisible();
  await expect(rule).toContainText('Automation is off');
  await evidence(page, 'automation');
  await select(page, 'Move the issue to').selectOption('done');
  await expect(button(page, 'Enable rule')).toHaveCount(0);
  await select(page, 'Move the issue to').selectOption('review');
  await button(page, 'Preview rule').click();
  await button(page, 'Enable rule').click();
  await expect(rule).toContainText('Backlog → In review');
  await page.getByRole('switch', { name: 'Dark mode' }).click();
  const panel = await openIssue(team, page);
  const pr = pull(41, { title: 'Preserve zoom across orbit changes' });
  fake.pulls.set(41, pr);
  const at = new Date().toISOString();
  fake.checks.set(pr.head.sha, [{ name: 'integration', id: 432, completed_at: at, conclusion: 'failure' }]);
  fake.reviews.set(41, [{ id: 457, state: 'APPROVED', submitted_at: at, user: { login: 'taylor' } }]);
  await field(panel, 'Pull request number').fill('41');
  await button(panel, 'Link pull request').press('Enter');
  await expect(panel).toContainText('CI failed');
  await expect(panel).toContainText('Approved');
  await expect(panel).toContainText('luna');
  const results = panel.getByText('Checks and reviews', { exact: true });
  await results.press('Enter');
  await expect(panel.getByText('integration', { exact: true })).toBeVisible();
  await expect(panel.getByText('taylor', { exact: true })).toBeVisible();
  await results.press('Enter');
  await expect(panel).toContainText('Deployment unverified');
  await expect(link(panel, '#41 ' + pr.title)).toHaveAttribute('href', 'https://github.com/orbit/private-engine/pull/41');
  await expect(field(page, 'Status')).toHaveValue('backlog');
  await page.setViewportSize(phone);
  await panel.scrollIntoViewIfNeeded();
  await evidence(page, 'development-mobile');
  await page.setViewportSize(desktop);
  await button(panel, 'Unlink pull request 41').click();
  await expect(panel).toContainText('No pull requests linked yet.');
  const next = pull(42, { title: team.issue.issueId + ' Track the active satellite' });
  fake.pulls.set(42, next);
  await opened(team, next);
  await expect(field(page, 'Status')).toHaveValue('review');
  await expect(panel).toContainText(next.title);
  await panel.getByText(/Recent activity/).click();
  await panel.scrollIntoViewIfNeeded();
  await evidence(page, 'development');
  await link(panel, 'GitHub settings').click();
  await button(page, 'Execution history').click();
  const history = region(page, 'Execution history');
  await expect(history).toContainText(team.issue.issueId);
  await expect(history).toContainText('done');
  await evidence(page, 'history');
  await button(page, 'Automation').click();
  await button(rule, 'Disable').click();
  await expect(rule).toContainText('Off');
  await disconnect(page);
  await expect(page.locator('body')).not.toContainText(fake.repo.fullName);
});

test('private details require individual authorization and clear on outage or disconnect despite a stale response', async ({ team }) => {
  const owner = await connect(team);
  const { provider, member } = team;
  const page = member.page;
  const title = 'Internal satellite catalog';
  provider.pulls.set(51, pull(51, { title, draft: true }));
  const panel = await openIssue(team, page);
  await expect(panel).toContainText(/uthorize/);
  await expect(panel).not.toContainText(provider.repo.fullName);
  await link(panel, 'GitHub settings').click();
  await button(page, 'Authorize GitHub').click();
  await expect(region(page, 'Repository connection')).toContainText(provider.repo.fullName);
  await expect(button(page, 'Disconnect')).toHaveCount(0);
  await expect(button(page, 'Automation')).toHaveCount(0);
  await openIssue(team, page);
  await field(panel, 'Pull request number').fill('51');
  await button(panel, 'Link pull request').click();
  await expect(panel).toContainText(title);
  await expect(panel).toContainText('Draft');
  const members = url + '/api/' + team.members + '/' + member.user._id;
  const revision = async () => (await (await owner.request.get(url + '/api/projects/' + team.project._id + '/planning')).json()).projectRevision;
  const downgraded = await owner.request.put(members, {
    headers, data: { role: 'viewer', expectedRevision: await revision() },
  });
  expect(downgraded.ok()).toBe(true);
  await expect(field(page, 'Status')).toBeDisabled();
  // The existing role guard remounts the drawer on a write-access downgrade.
  if (!await panel.isVisible()) await page.getByText('Development', { exact: true }).click();
  await expect(panel).toContainText(title);
  await expect(button(panel, 'Link pull request')).toHaveCount(0);
  for (const flag of ['outage', 'revoked', 'rateLimited']) {
    provider[flag] = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(panel.getByRole('status')).toHaveText(/GitHub is unavailable|Authorize GitHub|rate limit/);
    await expect(panel).not.toContainText(title);
    await expect(panel).not.toContainText(provider.repo.fullName);
    await expect(page.getByRole('dialog').getByRole('heading', { name: team.issue.title })).toBeVisible();
    provider[flag] = false;
    await button(panel, 'Refresh development').click();
    await expect(panel).toContainText(title);
  }
  const fetched = Promise.withResolvers();
  const resume = Promise.withResolvers();
  await page.route('**/engineering/issues/*', async route => {
    const response = await route.fetch();
    fetched.resolve();
    await resume.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  await button(panel, 'Refresh development').click();
  try {
    await fetched.promise;
    await disconnect(owner);
    await expect(panel).toContainText('No repository connected');
  } finally {
    resume.resolve();
  }
  await expect(panel).not.toContainText(title);
  await button(owner, 'Choose repository').click();
  await select(owner, 'Repository').selectOption(String(provider.repo.repoId));
  await button(owner, 'Connect repository').click();
  await expect(panel).toContainText(title);
  const revoked = await owner.request.delete(members, { headers, data: { expectedRevision: await revision() } });
  expect(revoked.ok()).toBe(true);
  await expect(page.getByText('Project unavailable')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(title);
  await disconnect(owner);
});

test('only owners can reconcile missed activity and a failed sync never reveals private details', async ({ team }) => {
  const page = await connect(team);
  const settings = region(page, 'Repository connection');
  await expect(settings).toContainText('No full sync yet');
  const { provider } = team;
  const pr = pull(61, { title: 'Refine ascent trajectory' });
  provider.pulls.set(61, pr);
  const development = await openIssue(team, page);
  await field(development, 'Pull request number').fill('61');
  await button(development, 'Link pull request').press('Enter');
  await expect(development).toContainText(pr.title);
  provider.pulls.set(61, { ...pr, updated_at: new Date().toISOString(), merged: true, state: 'closed' });
  await link(development, 'GitHub settings').press('Enter');
  await button(settings, 'Sync pull requests').press('Enter');
  await expect(settings.getByText(/Last successful sync/)).toBeVisible();
  await evidence(page, 'sync');
  await page.setViewportSize(phone);
  await evidence(page, 'sync-mobile');
  await page.setViewportSize(desktop);
  await openIssue(team, page);
  await expect(development).toContainText('Merged');
  await expect(development).toContainText('Deployment unverified');
  await expect(field(page, 'Status')).toHaveValue('backlog');
  await link(development, 'GitHub settings').press('Enter');
  await expect(settings).toContainText(provider.repo.fullName);
  provider.outage = true;
  await button(settings, 'Sync pull requests').press('Enter');
  await expect(settings).toContainText('GitHub is unavailable');
  await expect(settings).not.toContainText(provider.repo.fullName);
  provider.outage = false;
  await button(page, 'Refresh').click();
  await expect(settings).toContainText('Last successful sync');
  provider.tokens.clear();
  await button(page, 'Refresh').click();
  await expect(settings).toContainText(/authorization .*expired/i);
  await expect(settings).not.toContainText(provider.repo.fullName);
});
