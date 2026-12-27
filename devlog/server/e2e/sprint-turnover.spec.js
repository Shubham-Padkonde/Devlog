const mongoose = require('mongoose');
const { test, expect, button, url } = require('./team')();
const { ObjectId } = mongoose.Types;

// Synthetic history for a real report endpoint, including a separate revision
// for every change. Batches avoid retaining 52,000 test documents in the runner.
async function seed(team) {
  const project = new ObjectId(team.project._id);
  const actor = new ObjectId(team.owner.user._id);
  const startedAt = new Date('2026-04-01T10:00:00Z');
  const closedAt = new Date('2026-04-01T11:00:00Z');
  const sprint = new ObjectId();
  const revision = 50011;
  const issues = Array.from({ length: 1000 }, (_, i) => ({
    project, _id: new ObjectId(), reporter: actor, title: 'Search catalog item ' + (1000 + i),
    issueId: 'DL-' + (1000 + i), __v: 51, category: i < 600 ? 'done' : 'review',
    status: i < 600 ? 'done' : 'review', points: [0.1, 0.2, 0, null][i] ?? (i === 3 ? null : 1),
    order: i, planOrder: i * 1024, createdAt: startedAt, updatedAt: closedAt,
  }));
  await mongoose.model('Issue').collection.insertMany(issues);
  await mongoose.model('Sequence').updateOne({ _id: 'DL' }, { $set: { counter: 1999 } });
  await mongoose.model('Project').updateOne({ _id: project }, { $set: { planning: true, revision } });
  await mongoose.model('Sprint').create({
    project, _id: sprint, state: 'closed', startedAt, closedAt, startDate: '2026-04-01', endDate: '2026-04-14',
    name: 'Index maintenance', goal: 'Keep catalog answers current', destination: null,
  });
  const facts = mongoose.model('SprintFact').collection;
  for (let round = 0; round <= 51; round++) {
    const rows = issues.map(({ _id, issueId, points, category }, i) => {
      const n = (round - 1) * issues.length + i + 1;
      return {
        project, actor, sprint, issue: _id, issueId, points, blockedMs: 0, unassigned: true,
        at: round === 0 ? startedAt : round === 51 ? closedAt : new Date(+startedAt + n * 60),
        revision: round === 0 ? 10 : round === 51 ? revision : n + 10,
        kind: round === 0 ? 'commit' : round === 51 ? 'finish' : 'move',
        category: round === 0 ? 'backlog' : round >= 50 ? category : round % 2 ? 'in-progress' : 'review',
      };
    });
    await facts.insertMany(rows);
  }
  const endpoint = url + '/api/projects/' + project + '/sprints/' + sprint + '/report';
  const route = url + '/projects/' + project + '/planning?tab=reports&sprint=' + sprint;
  return { revision, endpoint, route, issue: String(issues[0]._id) };
}

async function measure(page, endpoint, route) {
  const cookie = (await page.context().cookies()).map(c => c.name + '=' + c.value).join('; ');
  const times = [];
  let bytes, peakHeap = 0, peakRss = 0;
  const baseline = process.memoryUsage();
  function sample() {
    const { heapUsed, rss } = process.memoryUsage();
    peakHeap = Math.max(heapUsed, peakHeap);
    peakRss = Math.max(rss, peakRss);
  }
  const timer = setInterval(sample, 20);
  try {
    const samples = process.env.PILOT_LOAD === '1' ? 20 : 3;
    for (let i = 0; i <= samples; i++) {
      const start = performance.now();
      const res = await fetch(endpoint, { headers: { cookie, 'Accept-Encoding': 'identity' } });
      expect(res.status).toBe(200);
      bytes = (await res.arrayBuffer()).byteLength;
      if (i) times.push(Math.round(performance.now() - start));
      sample();
    }
  } finally {
    clearInterval(timer);
  }
  // Record a paint opportunity after the first full report page, independent
  // of polling by the assertion below. Use the actual response timing.
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (document.querySelectorAll('.sr-entry').length !== 20) return;
      observer.disconnect();
      requestAnimationFrame(() => requestAnimationFrame(() => {
        window.reportReady = performance.now();
      }));
    });
    observer.observe(document, { subtree: true, childList: true });
  });
  const devtools = await page.context().newCDPSession(page);
  await page.goto(route);
  await page.waitForFunction(() => window.reportReady, null, { timeout: 45000 });
  const paint = await page.evaluate(endpoint => {
    const response = performance.getEntriesByType('resource')
      .filter(r => r.name.startsWith(endpoint) && r.responseEnd <= window.reportReady).at(-1);
    return {
      navigationMs: Math.round(window.reportReady),
      renderMs: Math.round(window.reportReady - response.responseEnd),
      transferBytes: response.encodedBodySize,
    };
  }, endpoint);
  await devtools.send('HeapProfiler.collectGarbage');
  const heap = await devtools.send('Runtime.getHeapUsage');
  await devtools.detach();
  const mib = n => Number((n / (1024 * 1024)).toFixed(1));
  console.log('52k report', JSON.stringify({ times, bytes, ...paint, chromiumHeapMiB: mib(heap.usedSize),
    nodePeakHeapMiB: mib(peakHeap), nodePeakRssMiB: mib(peakRss), nodeStartHeapMiB: mib(baseline.heapUsed),
  }));
  if (process.env.REPORT_EVIDENCE) await page.screenshot({ path: process.env.REPORT_EVIDENCE + '/turnover.png' });
  return bytes;
}

test('1,000 issues and 50,000 changes keep the report bounded and history independently pageable', async ({ team }) => {
  test.setTimeout(180000);
  const { page } = team.owner;
  const { revision, endpoint, route, issue } = await seed(team);
  const size = await measure(page, endpoint, route);
  expect(size).toBeLessThan(80000);
  const res = await page.request.get(endpoint);
  const summary = await res.json();
  expect(summary.totals).toMatchObject({ completed: 600, carryover: 400, completedPoints: 596.3, unestimated: 1 });
  expect(summary.velocity[0]).toMatchObject({ points: 596.3, unestimated: 1 });
  expect(summary.series.length).toBeLessThanOrEqual(122);
  expect(summary.rows).toHaveLength(20);
  expect(summary.rows[0]).not.toHaveProperty('history');
  expect(summary.total).toBe(1000);
  const underlying = page.getByRole('region', { name: 'Underlying issues' });
  await expect(underlying).toContainText('Page 1 of 50');
  await button(underlying, 'Next').click();
  await expect(underlying).toContainText('DL-1020');
  await button(underlying, 'Previous').click();
  await expect(underlying).toContainText('DL-1000');
  const row = underlying.getByRole('listitem').first();
  await row.getByText('History', { exact: true }).click();
  await expect(row.locator('.sr-event')).toHaveCount(25);
  await button(row, 'Next changes').click();
  await expect(row).toContainText('Changes 26–50');
  await button(row, 'Next changes').click();
  await expect(row.locator('.sr-event')).toHaveCount(2);
  await expect(row).toContainText('At close · Done');
  await button(row, 'Previous changes').click();
  await expect(row).toContainText('Changes 26–50');
  const request = params => page.request.get(endpoint, { params: { issue, revision, ...params } });
  const history = [];
  let after = 0;
  do {
    const response = await request({ after });
    expect(response.ok()).toBeTruthy();
    const data = await response.json();
    expect(data.history.length).toBeLessThanOrEqual(25);
    history.push(...data.history.map(e => e.revision));
    after = data.next;
  } while (after);
  expect(history).toEqual([10, ...Array.from({ length: 50 }, (_, i) => i * 1000 + 11), revision]);
  expect((await request({ issue: team.issue._id })).status()).toBe(404);
  expect((await request({ revision: revision - 1 })).status()).toBe(409);
  const outsider = await team.account('Other');
  expect((await outsider.page.request.get(endpoint, { params: { issue, revision } })).status()).toBe(404);
});
