// Use a signed server-generated continuation at a known depth. The test
// avoids measuring 1,199 previous page loads or offset traversal as API work.
const mongoose = require('mongoose');
const { test, expect, url, headers } = require('./team')();
const { continuation } = require('../services/continuation');
const { ObjectId } = mongoose.Types;
const mib = n => +(n / 1048576).toFixed(1);

async function seed(team) {
  const recipient = new ObjectId(team.owner.user._id);
  const actor = new ObjectId(team.member.user._id);
  const projects = [new ObjectId(team.project._id)];
  for (let i = 1; i <= 3; i++) {
    const p = await mongoose.model('Project').create({ name: 'Catalog ' + i, createdBy: recipient,
      members: [recipient, actor] });
    projects.push(p._id);
  }
  const cards = Array.from({ length: 100 }, (_, i) => ({ _id: new ObjectId(), project: projects[i % 4],
    issueId: 'DL-' + (900 + i), title: 'Review catalog batch ' + i, reporter: recipient, assignee: actor }));
  await mongoose.model('Issue').insertMany(cards);
  const collection = mongoose.model('Notification').collection;
  const start = Date.now();
  let boundary;
  for (let offset = 0; offset < 25000; offset += 500) {
    const batch = Array.from({ length: 500 }, (_, i) => {
      const card = cards[i % cards.length];
      return { _id: new ObjectId(), project: card.project, issue: card._id, recipient,
        source: 'synthetic:' + (i + offset), actor, kind: 'assigned', readAt: null,
        at: new Date(start - 60000 * Math.floor((offset + i) / 5)) };
    }).sort((a,b) => b.at - a.at || String(b._id).localeCompare(String(a._id)));
    await collection.insertMany(batch);
    if (offset === 23500) boundary = batch.at(-1);
  }
  const { at, _id } = boundary;
  const { next } = continuation(['inbox', recipient, false], null, { newestId: true })
    .page(Array.from({ length: 21 }, () => ({ rank: 0, at, key: _id })));
  const plan = await collection.find({ recipient, project: { $in: projects }, at: { $lte: new Date() },
    $and: [{ $or: [{ at: { $lt: at } }, { at, _id: { $lt: _id } }] }] })
    .sort({ at: -1, _id: -1 }).limit(21).explain('executionStats');
  const { totalKeysExamined: keys, totalDocsExamined: docs } = plan.executionStats;
  console.log('Inbox data page 1201', { keys, docs });
  const totals = await collection.aggregate([
    { $match: { recipient, readAt: null, project: { $in: projects }, at: { $lte: new Date() } } },
    { $count: 'total' },
  ]).explain('executionStats');
  const stats = totals.executionStats || totals.stages?.[0].$cursor.executionStats;
  console.log('Inbox unread count', { keys: stats.totalKeysExamined, docs: stats.totalDocsExamined });
  expect(keys).toBeLessThanOrEqual(26);
  expect(docs).toBeLessThanOrEqual(22);
  return { next, boundary, projects };
}

test('25,000 notices across four projects remain pageable, visible and actionable at depth', async ({ team }) => {
  test.setTimeout(180000);
  const page = team.owner.page;
  const { next, boundary } = await seed(team);
  const deep = '?cursor=' + next;
  const rss = process.memoryUsage().rss;
  for (const suffix of ['', deep, '/count']) {
    const timings = [];
    let bytes = 0;
    for (let i = 0; i <= 20; i++) {
      const start = performance.now();
      const response = await page.request.get(url + '/api/inbox' + suffix);
      const body = await response.json();
      if (i > 0) timings.push(performance.now() - start);
      expect(response.status()).toBe(200);
      expect(body.unread).toBe(25000);
      if (suffix !== '/count') {
        expect(body.items.length).toBe(20);
        if (suffix) expect(+new Date(body.items[0].at)).toBeLessThan(+boundary.at);
      }
      bytes = (await response.body()).length;
    }
    timings.sort((a,b) => a-b);
    console.log('Inbox ' + (suffix === deep ? 'deep' : suffix || 'initial'), JSON.stringify({
      n: 20, p50: +timings[9].toFixed(1), p95: +timings[18].toFixed(1), bytes,
    }));
    expect(bytes).toBeLessThan(18000);
  }
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 150, downloadThroughput: 200000, uploadThroughput: 90000,
  });
  await page.addInitScript(() => {
    const monitor = new MutationObserver(() => {
      if (document.querySelectorAll('.inbox-group').length !== 20) return;
      monitor.disconnect();
      requestAnimationFrame(() => requestAnimationFrame(() => { window.readyTime = performance.now(); }));
    });
    monitor.observe(document, { childList: true, subtree: true });
  });
  await page.goto(url + '/inbox' + deep);
  await page.waitForFunction(() => window.readyTime, null, { timeout: 40000 });
  const browser = await page.evaluate(() => {
    const data = performance.getEntriesByType('resource').find(e => e.name.includes('/api/inbox?'));
    return { navigationMs: Math.round(window.readyTime), afterResponseMs: Math.round(window.readyTime - data.responseEnd),
      documentAndResources: [performance.getEntriesByType('navigation')[0], ...performance.getEntriesByType('resource')]
        .reduce((n,e) => n + e.encodedBodySize, 0) };
  });
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = await cdp.send('Runtime.getHeapUsage');
  await cdp.detach();
  console.log('Slow Inbox', JSON.stringify({ ...browser, chromiumHeapMiB: mib(heap.usedSize),
    startRssMiB: mib(rss), endRssMiB: mib(process.memoryUsage().rss) }));
  const response = await page.request.post(url + '/api/inbox/read', { headers, data: { all: true } });
  expect(response.status()).toBe(204);
  expect(await (await page.request.get(url + '/api/inbox/count')).json()).toEqual({ unread: 0 });
});
