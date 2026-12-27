// Sprint facts are immutable and ordered by the project's write revision.
// Current issue fields only supply display text and a still-running block clock.
const { hundredths, fromHundredths } = require('./estimates');
const DAY = 86400000;
const sum = (items, read) => items.reduce((total, item) => total + read(item), 0);

function median(rows, key) {
  const values = rows.map(row => row[key]).filter(Number.isFinite).sort((a, b) => a - b);
  if (!values.length) return null;
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

// Sample actual observation boundaries, without extrapolating from planned dates.
// Very long overruns are coarsened to keep the graph within 120 interior samples.
function chart(start, end) {
  const step = Math.max(1, Math.ceil((end - start) / (120 * DAY)));
  const series = [];
  // For same-day rehearsals, show the actual order of changes instead of
  // hiding all scope movement between two identical date labels.
  const byChange = Math.floor(start / DAY) === Math.floor(end / DAY);
  // Keep bounded samples while replaying a cursor. Double the sampling
  // interval each time we exhaust the budget, always keeping the start.
  let stride = 1;
  let changes = 0;
  let lastTime = start;
  const counts = { backlog: 0, 'in-progress': 0, review: 0, done: 0 };
  const lanes = new Map();
  let revision = 0;
  function sample(at) {
    series.push({
      at: new Date(at), day: new Date(at).toISOString().slice(0, 10), revision,
      ...counts, scope: lanes.size, completed: counts.done, remaining: lanes.size - counts.done,
    });
  }
  let next = (Math.floor(start / DAY) + step) * DAY;
  let initial = true;
  function write(fact) {
    if (initial && fact.kind !== 'commit') {
      sample(start);
      initial = false;
    } else if (byChange && !initial && revision !== fact.revision) {
      if (++changes % stride === 0) {
        sample(lastTime);
        if (series.length > 121) {
          stride *= 2;
          const keep = series.filter((_, i) => i % 2 === 0);
          series.splice(0, series.length, ...keep);
        }
      }
    }
    lastTime = fact.at;
    while (next <= end && next <= fact.at) {
      sample(next - 1);
      next += step * DAY;
    }
    revision = fact.revision;
    const key = String(fact.issue);
    if (lanes.has(key)) counts[lanes.get(key)]--;
    if (fact.kind === 'remove' || fact.kind === 'delete') lanes.delete(key);
    else {
      lanes.set(key, fact.category);
      counts[fact.category]++;
    }
  }
  function finish() {
    if (initial) sample(start);
    while (next <= end) {
      sample(next - 1);
      next += step * DAY;
    }
    sample(end);
    return { series, step, byChange };
  }
  return { write, finish };
}

// The only growing state is one accumulator per distinct issue, regardless
// of how many times it left, returned, changed estimates or moved lanes.
function replay(sprint, at, now = new Date()) {
  const closed = sprint.state === 'closed';
  const observedAt = closed ? sprint.closedAt : now;
  const timeline = chart(sprint.startedAt, observedAt);
  const items = new Map();
  function write(fact) {
    timeline.write(fact);
    const key = String(fact.issue);
    if (!items.has(key)) {
      items.set(key, {
        issue: key, issueId: fact.issueId,
        committed: false, added: 0, removed: 0, inScope: false,
        blockedMs: 0, leadMs: null, cycleMs: null,
      });
    }
    const item = items.get(key);
    if (fact.kind === 'commit' || fact.kind === 'add') {
      if (fact.kind === 'commit') item.committed = true;
      else item.added++;
      item.inScope = true;
      item.baseline = fact.blockedMs ?? 0;
    }
    if (fact.kind === 'remove' || fact.kind === 'delete' || fact.kind === 'finish') {
      if (fact.kind !== 'finish') {
        item.removed++;
        item.inScope = false;
      }
      item.blockedMs += Math.max(0, (fact.blockedMs ?? 0) - item.baseline);
    }
    item.category = fact.category;
    item.points = fact.points ?? null;
    item.hours = fact.hours ?? null;
    // Never carry a previous completion's durations through a reopen or removal.
    if (!item.inScope || fact.category !== 'done') {
      item.leadMs = item.cycleMs = null;
    } else {
      item.leadMs = fact.leadMs ?? item.leadMs;
      item.cycleMs = fact.cycleMs ?? item.cycleMs;
    }
    if (fact.kind === 'commit') item.original = { category: item.category, points: item.points };
    if (at != null && fact.revision <= at) {
      item.sample = item.inScope ? { category: item.category, points: item.points } : null;
    }
  }
  function finish(issues) {
    const links = new Map(issues.map(issue => [String(issue._id), issue]));
    const rows = [...items.values()];
    for (const row of rows) {
      const live = links.get(row.issue);
      row.title = live?.title ?? null;
      row.deleted = !live;
      if (!closed && row.inScope && live) {
        const open = live.blockedSince ? Math.max(0, observedAt - live.blockedSince) : 0;
        row.blockedMs += Math.max(0, (live.blockedMs || 0) + open - row.baseline);
      }
      delete row.baseline;
      row.completed = row.inScope && row.category === 'done';
      row.carryover = closed && row.inScope && !row.completed;
    }
    const completed = rows.filter(row => row.completed);
    const scope = rows.filter(row => row.inScope).length;
    const totals = {
      committed: rows.filter(row => row.committed).length,
      added: sum(rows, row => row.added),
      removed: sum(rows, row => row.removed),
      completed: completed.length,
      carryover: closed ? scope - completed.length : null,
      scope,
      remaining: scope - completed.length,
      completedPoints: fromHundredths(sum(completed, row => hundredths(row.points))),
      unestimated: completed.filter(row => row.points == null).length,
      throughput: completed.length,
      leadMs: median(completed, 'leadMs'),
      cycleMs: median(completed, 'cycleMs'),
      leadCount: completed.filter(row => row.leadMs != null).length,
      cycleCount: completed.filter(row => row.cycleMs != null).length,
      blockedMs: sum(rows, row => row.blockedMs),
    };
    return { totals, observedAt, rows, ...timeline.finish() };
  }
  return { write, finish, items };
}

function sprintMetrics(sprint, facts, issues, now) {
  const state = replay(sprint, undefined, now);
  for (const fact of facts) state.write(fact);
  return state.finish(issues);
}

module.exports = { sprintMetrics, replay };
