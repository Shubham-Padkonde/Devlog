const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sprintMetrics } = require('../services/sprintMetrics');

const start = new Date('2026-03-07T23:30:00Z');
const at = hours => new Date(start.getTime() + hours * 3600000);
const sprint = { state: 'closed', startedAt: start, closedAt: at(49) };
function event(issue, revision, kind, hours, category = 'backlog', extra = {}) {
  return {
    issue, issueId: 'DL-' + issue, revision, kind, at: at(hours), category, points: 3, blockedMs: 0, ...extra,
  };
}

test('UTC scope, actual reopening, repeated entries and median clocks survive deleted issues and workflow changes', () => {
  const facts = [
    event(1, 2, 'commit', 0, 'review', { blockedMs: 10 }),
    event(2, 2, 'commit', 0), event(3, 2, 'commit', 0), event(4, 2, 'commit', 0),
    event(1, 3, 'move', 0.25, 'done', { leadMs: 4, cycleMs: 3 }),
    event(1, 4, 'move', 0.5, 'review'),
    event(2, 5, 'remove', 3, 'backlog', { blockedMs: 2 }),
    event(3, 6, 'delete', 4),
    event(2, 7, 'add', 6, 'in-progress', { blockedMs: 21 }),
    event(2, 8, 'remove', 8, 'in-progress', { blockedMs: 30 }),
    event(2, 9, 'add', 10, 'review', { blockedMs: 50 }),
    event(2, 10, 'move', 28, 'done', { leadMs: 30 }),
    event(1, 11, 'move', 40, 'done', { leadMs: 50, cycleMs: 15 }),
    event(1, 12, 'estimate', 44, 'done', { points: 5 }),
    event(1, 13, 'finish', 49, 'done', { points: 5, blockedMs: 60 }),
    event(2, 13, 'finish', 49, 'done', { points: null, blockedMs: 55 }),
    event(4, 13, 'finish', 49, 'review'),
  ];
  const { totals, series, rows } = sprintMetrics(sprint, facts, []);
  assert.deepEqual(totals, {
    committed: 4, added: 2, removed: 3, completed: 2, carryover: 1, scope: 3, remaining: 1,
    completedPoints: 5, unestimated: 1, throughput: 2, leadMs: 40, cycleMs: 15, leadCount: 2,
    cycleCount: 1, blockedMs: 66,
  });
  assert.deepEqual(series.map(p => [p.day, p.scope, p.completed, p.remaining]), [
    ['2026-03-07', 4, 0, 4], ['2026-03-07', 4, 1, 3], ['2026-03-08', 3, 0, 3],
    ['2026-03-09', 3, 2, 1], ['2026-03-10', 3, 2, 1],
  ]);
  for (const p of series) assert.equal(p.backlog + p['in-progress'] + p.review + p.done, p.scope);
  assert(rows.every(r => r.deleted && !r.title));
  assert.deepEqual(rows.map(r => r.blockedMs), [50, 16, 0, 0]);
  const later = sprintMetrics(sprint, facts, [{ _id: 1, status: 'reopened', blockedMs: 9999 }], at(400));
  assert.deepEqual(later.totals, totals);
  assert.deepEqual(later.series, series);
});

test('active sprint uses observed blocking intervals only, preserves tied revisions and omits unknown times', () => {
  const facts = [
    event(1, 1, 'commit', 0, 'review', { blockedMs: 50 }),
    event(2, 2, 'add', 0.1), event(2, 3, 'move', 0.1, 'done'),
    event(2, 4, 'move', 0.1, 'in-progress'),
  ];
  const { totals, series } = sprintMetrics({ state: 'active', startedAt: start }, facts,
    [{ _id: 1, title: 'Upgrade', blockedSince: at(0.1), blockedMs: 70 }], at(0.2));
  assert.deepEqual(series.map(p => [p.revision, p.completed]), [[1, 0], [2, 0], [3, 1], [4, 0]]);
  assert.equal(totals.carryover, null);
  assert.equal(totals.remaining, 2);
  assert.equal(totals.leadMs, null);
  assert.equal(totals.cycleMs, null);
  assert.equal(totals.blockedMs, 360020);
});

test('overdue sprints have bounded samples, no future points and no assumed dates', () => {
  const facts = [event(1, 1, 'commit', 0)];
  const live = sprintMetrics({ state: 'active', startedAt: start }, facts, [], at(10000));
  assert(live.series.length <= 122);
  assert.deepEqual(live.series[0].at, start);
  assert.deepEqual(live.series.at(-1).at, at(10000));
  assert(live.series.every(p => p.remaining === 1));
});

test('same-day changes sample complete revisions and preserve the latest totals with high churn', () => {
  const events = [event(1, 1, 'commit', 0), event(2, 1, 'commit', 0)];
  for (let revision = 2; revision <= 500; revision++) {
    const category = revision % 2 ? 'review' : 'done';
    for (const issue of [1, 2]) events.push(event(issue, revision, 'move', .05, category));
  }
  const report = sprintMetrics({ state: 'active', startedAt: start }, events, [], at(.1));
  assert(report.series.length <= 122);
  assert(report.series.every(p => p.completed === (p.revision % 2 ? 0 : 2)));
  assert.equal(report.series.at(-1).revision, 500);
  assert.equal(report.totals.completed, 2);
});
