// Sprint facts are immutable and ordered by the project's write revision.
// Current issue fields only supply display text and a still-running block clock.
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
function chart(start, end, facts) {
  const step = Math.max(1, Math.ceil((end - start) / (120 * DAY)));
  const series = [];
  // For same-day rehearsals, show the actual order of changes instead of
  // hiding all scope movement between two identical date labels.
  const byChange = Math.floor(start / DAY) === Math.floor(end / DAY);
  const stride = byChange ? Math.ceil(new Set(facts.map(f => f.revision)).size / 120) : 1;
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
  for (const fact of facts) {
    if (initial && fact.kind !== 'commit') {
      sample(start);
      initial = false;
    } else if (byChange && !initial && revision !== fact.revision) {
      if (++changes % stride === 0) sample(lastTime);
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
  if (initial) sample(start);
  while (next <= end) {
    sample(next - 1);
    next += step * DAY;
  }
  sample(end);
  return { series, step, byChange };
}

function sprintMetrics(sprint, facts, issues, now = new Date()) {
  const closed = sprint.state === 'closed';
  const observedAt = closed ? sprint.closedAt : now;
  const links = new Map(issues.map(issue => [String(issue._id), issue]));
  const items = new Map();
  for (const fact of facts) {
    const key = String(fact.issue);
    const link = links.get(key);
    if (!items.has(key)) {
      items.set(key, {
        issue: key, issueId: fact.issueId, title: link?.title ?? null, deleted: !link,
        committed: false, added: 0, removed: 0, inScope: false,
        blockedMs: 0, leadMs: null, cycleMs: null, history: [],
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
    item.history.push({
      revision: fact.revision, at: fact.at, kind: fact.kind, category: fact.category,
      points: item.points, hours: item.hours,
    });
  }
  const rows = [...items.values()];
  for (const row of rows) {
    const live = links.get(row.issue);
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
    completedPoints: sum(completed, row => row.points ?? 0),
    unestimated: completed.filter(row => row.points == null).length,
    throughput: completed.length,
    leadMs: median(completed, 'leadMs'),
    cycleMs: median(completed, 'cycleMs'),
    leadCount: completed.filter(row => row.leadMs != null).length,
    cycleCount: completed.filter(row => row.cycleMs != null).length,
    blockedMs: sum(rows, row => row.blockedMs),
  };
  return { totals, observedAt, rows, ...chart(sprint.startedAt, observedAt, facts) };
}

module.exports = { sprintMetrics };
