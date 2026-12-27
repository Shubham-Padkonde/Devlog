const { test, expect, button, post, live, headers, url } = require('./team')('Priya', 'Alex', {
  Priya: { timezoneId: 'Asia/Kolkata' }, Alex: { timezoneId: 'America/Los_Angeles' },
});

// Exercise the same write paths as the board. No direct writes to sprint
// history and no report payloads intercepted by Playwright.
async function scenario(team) {
  const page = team.owner.page;
  const { _id: projectId } = team.project;
  const base = 'projects/' + projectId;
  const planning = base + '/planning';
  const read = async (client, path) => {
    const response = await client.request.get(url + '/api/' + path);
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  const revision = async () => (await read(page, planning)).projectRevision;
  const plan = async (action, data) => post(page, planning, { action, ...data, expectedRevision: await revision() });
  const create = async name => (await plan('create', {
    name, goal: 'Ship a faster release preview for large projects',
    startDate: '2026-03-07', endDate: '2026-03-16',
  })).id;
  const move = async (card, status) => post(page, 'issues/' + card._id + '/move', {
    status, expectedRevision: await revision(),
  });
  async function assign(cards, sprint, points) {
    const items = [];
    for (const card of cards) {
      const { __v } = await read(page, 'issues/' + card._id);
      items.push({ id: card._id, expectedVersion: __v });
    }
    return plan('plan', { items, change: { sprint, points } });
  }
  await plan('toggle', { enabled: true });
  const first = await create('Sprint 01 · Discovery');
  await assign([team.issue], first, 5);
  await plan('start', { sprint: first });
  await move(team.issue, 'done');
  await plan('close', { sprint: first, destination: null });

  const sprint = await create('Sprint 02 · Release preview');
  const path = base + '/sprints/' + sprint + '/report';
  const endpoint = url + '/api/' + path;
  expect((await page.request.get(endpoint)).status()).toBe(404);
  const cards = [];
  for (const title of [
    'Index project history', 'Limit the preview to completed work', 'Show the target date',
    'Improve keyboard focus', 'Fix missing links', 'Translate date formats', 'Load notes on demand',
    'Collect preview feedback', 'Allow copying release notes',
  ]) cards.push(await post(page, 'issues', { projectId, title }));
  await post(page, 'issues/' + cards[1]._id + '/links', {
    kind: 'blockedBy', target: cards[0]._id, expectedVersion: cards[1].__v,
  });
  await assign(cards.slice(0, 8), sprint, 3);
  await plan('start', { sprint });
  await move(cards[0], 'in-progress');
  await move(cards[2], 'in-progress');
  await move(cards[0], 'review');
  await move(cards[0], 'done');
  await assign([cards[8]], sprint, 5);
  await move(cards[1], 'in-progress');
  await move(cards[2], 'review');
  await move(cards[3], 'in-progress');
  await move(cards[2], 'done');
  await move(cards[1], 'review');
  await assign([cards[7]], null);
  await move(cards[1], 'done');
  await move(cards[6], 'in-progress');
  await move(cards[3], 'done');
  await move(cards[4], 'in-progress');
  await move(cards[5], 'in-progress');
  await move(cards[4], 'review');
  await move(cards[8], 'review');
  await move(cards[4], 'done');
  await move(cards[5], 'done');
  const active = await read(team.member.page, path);
  expect(active.totals).toMatchObject({ remaining: 2, completed: 6, carryover: null });
  expect(active.velocity.map(v => v.points)).toEqual([5]);
  await plan('close', { sprint, destination: null });
  const result = await read(page, path);
  expect(result.totals).toMatchObject({
    committed: 8, added: 1, removed: 1, completed: 6, carryover: 2, throughput: 6,
    completedPoints: 18, cycleCount: 6, leadCount: 6,
  });
  expect(result.totals.blockedMs).toBeGreaterThan(0);
  expect(result.velocity.map(v => v.points)).toEqual([5, 18]);
  await move(cards[0], 'backlog');
  const reopened = await read(team.member.page, path);
  expect(reopened.totals).toEqual(result.totals);
  expect(reopened.series).toEqual(result.series);
  return { cards, first, sprint, endpoint, revision, report: url + '/' + planning + '?tab=reports&sprint=' + sprint };
}

test('UTC reports allow keyboard inspection of charts, scoped history and earlier velocity', async ({ team }) => {
  const { sprint, first, report, cards, revision, endpoint } = await scenario(team);
  const page = team.member.page;
  const member = url + '/api/' + team.members + '/' + team.member.user._id;
  const viewer = await team.owner.page.request.put(member, {
    headers, data: { role: 'viewer', expectedRevision: await revision() },
  });
  expect(viewer.ok()).toBeTruthy();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(report);
  await live(page);
  const scope = page.getByRole('group', { name: 'Sprint scope' });
  const underlying = page.getByRole('region', { name: 'Underlying issues' });
  const charts = page.getByRole('region', { name: 'Sprint charts' });
  const observation = charts.getByRole('slider', { name: 'Chart observation' });
  const screenshot = async (name) => {
    if (!process.env.REPORT_EVIDENCE) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: process.env.REPORT_EVIDENCE + '/' + name + '.png' });
  };
  await expect(page.getByLabel('Report sprint')).toHaveValue(sprint);
  await expect(scope.getByRole('button')).toHaveText(['Committed8', 'Added1', 'Removed1', 'Completed6', 'Carryover2']);
  await expect(underlying.getByRole('listitem')).toHaveCount(8);
  await expect(charts.getByRole('img', { name: 'Burndown in issues' })).toBeVisible();
  await screenshot('sprint-report');
  await button(charts, 'Burnup').press('Enter');
  await screenshot('sprint-burnup');
  await button(charts, 'Cumulative flow').click();
  await screenshot('sprint-flow');
  const checkLayout = async () => {
    // A chart can fit on the page and still split a two-digit tick over two lines.
    const ticks = charts.locator('.sr-plot > span');
    await expect(ticks).toHaveCount(5);
    expect(await ticks.evaluateAll(nodes => nodes.every(tick =>
      tick.offsetHeight <= parseFloat(getComputedStyle(tick).lineHeight) + 1
    ))).toBe(true);
    expect(await charts.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  };
  await checkLayout();
  const dark = page.getByRole('switch', { name: 'Dark mode' });
  await dark.click();
  await expect(page.locator('[data-theme]')).toHaveAttribute('data-theme', 'dark');
  await screenshot('sprint-flow-dark');
  await page.evaluate(() => { document.body.style.zoom = '2'; });
  await checkLayout();
  await screenshot('sprint-report-zoom');
  await page.evaluate(() => { document.body.style.zoom = ''; });
  await dark.click();
  await button(charts, 'Burnup').click();
  await observation.press('Home');
  await expect(observation).toHaveAttribute('aria-valuetext', /Start .* UTC/);
  await button(charts, 'In scope 8').press('Enter');
  await expect(underlying.getByRole('heading')).toBeFocused();
  await expect(underlying).toContainText('Collect preview feedback');
  await expect(underlying).not.toContainText('Allow copying release notes');
  await observation.press('End');
  await button(charts, 'Cumulative flow').press('Enter');
  await button(charts, 'In review 1').press('Enter');
  await expect(underlying.getByRole('listitem')).toHaveCount(1);
  await expect(underlying).toContainText('Allow copying release notes');
  await underlying.getByText('History', { exact: true }).press('Enter');
  await expect(underlying).toContainText('Added · Backlog');
  await expect(underlying).toContainText('At close · In review');
  await scope.getByRole('button', { name: /Completed/ }).press('Enter');
  await expect(underlying.getByRole('listitem')).toHaveCount(6);
  await underlying.getByRole('searchbox').fill(cards[0].issueId);
  await expect(underlying.getByRole('link')).toHaveAttribute('href', new URL(team.board).pathname + '?issue=' + cards[0]._id);
  await page.getByRole('button', { name: /Blocked duration/ }).press('Enter');
  await expect(underlying.getByRole('listitem')).toHaveCount(1);
  await expect(underlying).toContainText(cards[1].title);
  await button(charts, 'Velocity').press('Enter');
  await charts.getByRole('button', { name: /Discovery.*5 pts/ }).press('Enter');
  await expect(page.getByLabel('Report sprint')).toHaveValue(first);
  await expect(underlying.getByRole('heading')).toHaveText('Completed · 1 issue');
  await page.getByLabel('Report sprint').selectOption(sprint);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.reload();
  await expect(underlying.getByRole('listitem')).toHaveCount(8);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await checkLayout();
  await screenshot('sprint-report-phone');
  const revoked = await team.owner.page.request.delete(member, { headers });
  expect(revoked.ok()).toBeTruthy();
  expect((await page.request.get(endpoint)).status()).toBe(404);
  await expect(scope).toHaveCount(0);
});
