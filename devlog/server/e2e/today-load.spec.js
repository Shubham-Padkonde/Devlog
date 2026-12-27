const mongoose = require('mongoose');
const { test, expect, live, url } = require('./team')('Priya', 'Alex');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const Activity = require('../models/Activity');

function stats(times) {
  times.sort((a, b) => a - b);
  const p = q => +times[Math.ceil(times.length * q) - 1].toFixed(1);
  return { samples: times.length, p50: p(.5), p95: p(.95) };
}

// Opt-in so that a normal CI run doesn't launch ten measurement clients.
if (process.env.TODAY_TIMINGS) test('Today with 10,000 issues and ten signed-in readers', async ({ team }) => {
  test.setTimeout(300000);
  const readers = [team.owner, team.member];
  for (let i = 2; i < 10; i++) readers.push(await team.account('Reader ' + i));
  const ids = readers.map(r => new mongoose.Types.ObjectId(r.user._id));
  const projects = [];
  const start = Date.parse(new Date().toISOString().slice(0, 10));
  for (let p = 0; p < 4; p++) {
    const project = p ? new Project({ createdBy: ids[0] }) : await Project.findById(team.project._id);
    Object.assign(project, { members: ids, name: 'Checkout ' + p, revision: 2600, historyStartedAt: new Date(start) });
    await project.save();
    projects.push(project._id);
    const docs = [];
    for (let i = p ? 0 : 1; i < 2500; i++) {
      const n = p * 2500 + i;
      const updatedAt = new Date(start + i * 1000);
      docs.push({
        _id: new mongoose.Types.ObjectId(), issueId: 'DL-' + (10000 + n), project: project._id,
        title: 'Verify invoice validation ' + n, status: 'backlog', category: 'backlog', order: i,
        reporter: ids[0], assignee: ids[n % 10], createdAt: updatedAt, updatedAt, __v: 0,
        due: i % 17 ? '' : new Date(start + (i % 12 - 3) * 86400000).toISOString().slice(0, 10),
      });
    }
    await Issue.collection.insertMany(docs);
    await Activity.collection.insertMany(docs.map((issue, i) => ({
      project: project._id, revision: i + 100, sequence: 0, at: issue.updatedAt, issue: issue._id,
      actor: ids[(i + 3) % 10], kind: 'issue.created', subject: issue.assignee,
    })));
  }
  expect(await Issue.countDocuments()).toBe(10000);
  const target = url + '/api/today';
  async function read(reader, cursor, observations = []) {
    const then = performance.now();
    const res = await reader.page.request.get(target + (cursor ? '?cursor=' + cursor : ''));
    const raw = await res.body();
    observations.push(performance.now() - then);
    expect(res.status()).toBe(200);
    const value = JSON.parse(raw);
    expect(value.waiting.length).toBe(20);
    return { next: value.waitingNext, bytes: raw.byteLength };
  }
  let pipeline;
  mongoose.set('debug', (collection, method, stages) => {
    if (collection === 'issues' && method === 'aggregate' && stages[0].$match.assignee) pipeline = stages;
  });
  const first = await read(team.member);
  mongoose.set('debug', false);
  const explain = await Issue.aggregate(pipeline).explain('executionStats');
  const top = explain.stages[0].$cursor.executionStats;
  const join = explain.stages.flatMap(s => s.$facet?.rows ?? []).find(s => s.$lookup?.from === 'activities');
  console.log('Today assignment plan', JSON.stringify({
    keys: top.totalKeysExamined, docs: top.totalDocsExamined,
    indexes: [...new Set([...JSON.stringify(top.executionStages).matchAll(/"indexName":"(.*?)"/g)].map(m => m[1]))],
    activityKeys: join?.totalKeysExamined, activityDocs: join?.totalDocsExamined,
  }));
  const initial = [];
  for (let batch = 0; batch < 5; batch++)
    await Promise.all(readers.map(r => read(r, null, initial)));
  let deep = first;
  for (let n = 1; n < 40; n++) deep = await read(team.member, deep.next);
  const later = [];
  for (let n = 0; n < 20; n++) await read(team.member, deep.next, later);
  console.log('Today API', JSON.stringify({ initial: stats(initial), bytes: first.bytes, page41: stats(later), page40Bytes: deep.bytes }));
  const page = team.member.page;
  await page.goto(url + '/today');
  await live(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  for (const latency of [0, 200]) {
    if (latency) await cdp.send('Network.emulateNetworkConditions',
      { offline: false, latency, downloadThroughput: 500000, uploadThroughput: 200000 });
    const nav = [], render = [], heap = [];
    for (let n = 0; n < 5; n++) {
      await page.reload({ waitUntil: 'commit' });
      await page.waitForFunction(() => document.querySelectorAll('.waiting-row').length === 20);
      const measured = await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const end = performance.now();
        const request = performance.getEntriesByType('resource').filter(r => r.name.includes('/api/today')).at(-1);
        return { ms: end, render: end - request.responseEnd };
      });
      nav.push(measured.ms);
      render.push(measured.render);
      await live(page);
      await cdp.send('HeapProfiler.collectGarbage');
      heap.push((await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576);
    }
    console.log('Today Chromium', JSON.stringify({ latency, nav: stats(nav), render: stats(render), retainedMiB: stats(heap) }));
  }
});
