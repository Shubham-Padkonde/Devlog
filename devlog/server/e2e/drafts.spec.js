const { test, expect, button, field, headers, live, url } = require('./team')();

// Hold the actual successful reply, so the socket may deliver the saved change first.
// For a retryable server error, fail before writing anything instead.
async function delaySave(page, path, { fail = false, loseReply = false } = {}) {
  const ready = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const endpoint = url + '/api/' + path;
  const keys = [];
  await page.route(endpoint, async (route) => {
    const req = route.request();
    if (req.method() === 'GET') return route.continue();
    keys.push(req.headers()['idempotency-key']);
    if (keys.length > 1) return route.continue();
    const response = fail ? null : await route.fetch();
    ready.resolve(response);
    await gate.promise;
    if (fail) return route.fulfill({ status: 503, json: { message: 'Try again' } });
    if (loseReply) return route.abort();
    await route.fulfill({ response });
  });
  return { ready: ready.promise, release: gate.resolve, keys };
}

for (const action of ['Create project', 'Save changes', 'Create issue', 'Comment']) {
  test(action + ' locks the draft until the reply and retries once with the same key', async ({ team }) => {
    const page = team.owner.page;
    const editing = action === 'Save changes';
    const comment = action === 'Comment';
    const issue = action === 'Create issue';
    await page.goto(comment ? team.link : team.board);
    await live(page);
    if (editing) await button(page, 'Edit project').click();
    else if (issue) await page.locator('.topbar .primary').click();
    else if (!comment) await button(page.locator('aside'), 'New project').click();
    const dialog = page.getByRole('dialog');
    const label = comment ? 'Comment' : issue ? 'Title' : 'Project name';
    const input = field(dialog, label);
    const draft = 'Delayed ' + action;
    await input.fill(draft);
    const path = comment ? 'issues/' + team.issue._id + '/comments'
      : issue ? 'issues'
      : editing ? 'projects/' + team.project._id
      : 'projects';
    const pending = await delaySave(page, path, { fail: editing, loseReply: !editing });
    try {
      // Submit twice in one browser task, including before React has repainted.
      await button(dialog, action).evaluate(({ form }) => {
        form.requestSubmit();
        form.requestSubmit();
      });
      const response = await pending.ready;
      if (!editing) expect(response.ok()).toBe(true);
      expect(pending.keys).toHaveLength(1);
      expect(await input.isDisabled()).toBe(true);
      const form = dialog.locator('form').filter({ has: field(page, label) });
      await expect(form.locator('input:enabled, select:enabled, textarea:enabled, button:enabled')).toHaveCount(0);
      await expect(button(dialog, 'Close')).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(input).toHaveValue(draft);
    } finally {
      pending.release();
    }
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(input).toBeEditable();
    await expect(input).toHaveValue(draft);
    await button(dialog, action).click();
    if (comment) {
      await expect(input).toHaveValue('');
      await expect(dialog.locator('.comment')).toHaveCount(1);
      await expect(dialog.locator('.comment')).toContainText(draft);
      const detail = await page.request.get(url + '/api/issues/' + team.issue._id);
      expect((await detail.json()).comments).toHaveLength(1);
    } else {
      await expect(dialog).toHaveCount(0);
      if (issue) {
        await page.reload();
        await expect(page.locator('.card').filter({ hasText: draft })).toHaveCount(1);
      } else {
        const projects = await page.request.get(url + '/api/projects');
        expect((await projects.json()).filter((p) => p.name === draft)).toHaveLength(1);
      }
    }
    expect(pending.keys[0]).toBeTruthy();
    expect(pending.keys).toEqual([pending.keys[0], pending.keys[0]]);
  });
}

test('Back while saving a project cannot redirect or close a new draft on the previous page', async ({ team }) => {
  const page = team.owner.page;
  await page.goto(url + '/dashboard');
  await page.getByRole('navigation', { name: 'Projects' }).getByRole('link', { name: team.project.name }).click();
  await expect(page).toHaveURL(team.board);
  await expect(button(page, 'Edit project')).toBeVisible();
  await button(page.locator('aside'), 'New project').click();
  await field(page, 'Project name').fill('First project');
  const pending = await delaySave(page, 'projects');
  try {
    await button(page, 'Create project').click();
    expect((await pending.ready).ok()).toBe(true);
    await page.goBack();
    await expect(page).toHaveURL(url + '/dashboard');
    await expect(page.locator('dialog')).toHaveCount(0, { timeout: 3000 });
    await button(page.locator('aside'), 'New project').click();
    await field(page, 'Project name').fill('Second draft');
  } finally {
    pending.release();
  }
  await page.waitForResponse(url + '/api/dashboard');
  await live(page);
  await expect(page).toHaveURL(url + '/dashboard');
  await expect(field(page, 'Project name')).toHaveValue('Second draft');
});

test('removal while saving clears the issue and a late success cannot disclose its key or close a new dialog', async ({ team }) => {
  const page = team.member.page;
  await page.goto(team.board);
  await live(page);
  await page.locator('.topbar .primary').click();
  await field(page, 'Title').fill('Private late result');
  const pending = await delaySave(page, 'issues');
  let issue;
  try {
    await button(page, 'Create issue').click();
    issue = await (await pending.ready).json();
    const reply = await team.owner.page.request.delete(url + '/api/' + team.members + '/' + team.member.user._id, { headers });
    expect(reply.ok()).toBe(true);
    await expect(page.getByText('Project unavailable')).toBeVisible();
    await expect(page.locator('dialog')).toHaveCount(0);
    await button(page.locator('aside'), 'New project').click();
    await field(page, 'Project name').fill('Still here');
  } finally {
    pending.release();
  }
  await page.waitForResponse(url + '/api/dashboard');
  await live(page);
  await expect(field(page, 'Project name')).toHaveValue('Still here');
  await expect(page.locator('body')).not.toContainText('Private');
  await expect(page.locator('body')).not.toContainText(issue.issueId);
  await expect(page.locator('a[href*="' + issue._id + '"]')).toHaveCount(0);
});

test('a lost project edit reply can be retried after the socket delivered that same edit', async ({ team }) => {
  const page = team.owner.page;
  await page.goto(team.board);
  await live(page);
  await button(page, 'Edit project').click();
  await field(page, 'Project name').fill('Confirmed by retry');
  const path = 'projects/' + team.project._id;
  const pending = await delaySave(page, path, { loseReply: true });
  let revision;
  try {
    await button(page, 'Save changes').click();
    revision = (await (await pending.ready).json()).revision;
    await expect(page.locator('.workspace h1')).toHaveText('Confirmed by retry');
  } finally {
    pending.release();
  }
  await expect(page.locator('dialog [role=alert]')).toBeVisible();
  await expect(field(page, 'Project name')).toHaveValue('Confirmed by retry');
  await expect(button(page, 'Save changes')).toBeEnabled({ timeout: 3000 });
  await button(page, 'Save changes').click();
  await expect(page.locator('dialog')).toHaveCount(0);
  const current = await page.request.get(url + '/api/' + path);
  expect((await current.json()).revision).toBe(revision);
  expect(pending.keys).toEqual([pending.keys[0], pending.keys[0]]);
});
