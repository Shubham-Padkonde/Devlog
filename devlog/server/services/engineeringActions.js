const Issue = require('../models/Issue');
const ImportRow = require('../models/ImportRow');
const { Link, Delivery } = require('../models/Engineering');
const { fail } = require('./access');
const { columns } = require('./workflow');
const { append } = require('./ranks');
const { transition } = require('./transition');
const { history } = require('./write');
const { latest, ciState, reviewState } = require('./engineeringEvents');

const scope = ({ project, repoId }) => ({ project, repoId });
const before = (a, b) => Math.floor(+a / 1000) < Math.floor(+b / 1000);
const ignored = message => ({ state: 'ignored', message });

// Treat all three namespaces as peers. A native and a historical key that
// identify different issues must never pick a winner by query order.
async function resolve(project, keys, session) {
  const ids = new Set();
  let ambiguous = 0;
  if (!keys?.length) return { ids, ambiguous };
  const receipts = await ImportRow.find({ project, key: { $in: keys }, issue: { $exists: true } })
    .select('key issue').session(session).lean();
  const rows = await Issue.find({ project, $or: [
    { issueId: { $in: keys } }, { originalKey: { $in: keys } }, { _id: { $in: receipts.map(r => r.issue) } },
  ] }).select('issueId originalKey').session(session).lean();
  const receiptKey = new Map(receipts.map(r => [String(r.issue), r.key]));
  const candidates = new Map(keys.map(key => [key, new Set()]));
  for (const row of rows) {
    const id = String(row._id);
    for (const key of [row.issueId, row.originalKey, receiptKey.get(id)]) candidates.get(key)?.add(id);
  }
  for (const found of candidates.values()) {
    if (found.size === 1) ids.add([...found][0]);
    else if (found.size > 1) ambiguous++;
  }
  return { ids, ambiguous };
}

// A close may arrive before the matching open, and its edited title may
// contain no issue key at all. Retain that ordering even without a link.
async function superseded(job, session) {
  const { data } = job;
  const updatedAt = new Date(data.updatedAt);
  const condition = [{ at: { $gt: updatedAt } }];
  if (data.state !== 'merged' && data.state !== 'closed')
    condition.push({ at: updatedAt, 'data.state': { $in: ['closed', 'merged'] } });
  return Delivery.exists({
    ...scope(job), generation: job.generation, kind: 'pull_request',
    'data.number': data.number, $or: condition,
  }).session(session);
}

async function linksFor(job, ids, session) {
  const { data } = job;
  const stale = data.number && await superseded(job, session);
  if (stale && job.kind !== 'pull_request_review') return { links: [] };
  const filter = data.number ? { number: data.number }
    : job.kind === 'deployment_status' ? { $or: [{ sha: data.sha }, { mergeSha: data.sha }] }
    : { sha: data.sha };
  const where = { ...scope(job), ...filter };
  const links = await Link.find({ ...where, hidden: { $ne: true } }).limit(101).session(session);
  let overflow = false;
  if (links.length > 100) fail(400, 'Too many linked issues.');
  // A newer title edit fences automatic linking. It cannot invalidate an
  // independently submitted review for an already linked, unchanged head.
  if (data.number && data.trusted && ids.size && !stale &&
      !links.some(l => l.updatedAt > new Date(data.updatedAt))) {
    // Suppressed links do not consume the visible limit. Avoid fetching a
    // lifetime of unlinks by asking only about the candidate issues.
    const hidden = await Link.find({ ...where, issue: { $in: [...ids] }, hidden: true })
      .select('issue').session(session).lean();
    for (const id of ids) {
      if (hidden.some(row => row.issue.equals(id)) || links.some(link => link.issue.equals(id))) continue;
      if (links.length >= 100 ||
          await Link.countDocuments({ ...scope(job), issue: id, hidden: { $ne: true } }).session(session) >= 20) {
        overflow = true;
        continue;
      }
      links.push(new Link({ ...scope(job), number: data.number, issue: id, manual: false, hidden: false }));
    }
  }
  return { links, overflow };
}

// CI can finish before GitHub sends the matching PR or synchronize webhook.
// Replay evidence only. Do not execute an earlier delivery's rule here.
async function previousChecks(job, session) {
  const rows = await Delivery.find({
    ...scope(job), generation: job.generation, 'data.sha': job.data.sha,
    kind: { $in: ['check_run', 'status'] }, state: { $in: ['ignored','done'] },
  }).sort({ at: -1 }).select('at data').limit(101).session(session).lean();
  return { partial: rows.length > 100, rows: rows.slice(0, 100).reverse() };
}

function updatePull(link, job, prior) {
  const { data, at } = job;
  const updatedAt = new Date(data.updatedAt);
  if (updatedAt < link.updatedAt || (link.state === 'merged' && data.state !== 'merged')) return false;
  if (link.state === 'closed' && data.state !== 'merged' && updatedAt <= link.updatedAt) return false;
  if (job.kind === 'pull_request' && link.pullAt >= at) {
    // GitHub timestamps have one-second precision. A terminal state wins
    // ties over an open state. A repeated transition never executes twice.
    if (+link.pullAt !== +at || !['closed','merged'].includes(data.state) || data.state === link.state) return false;
  }
  if (link.sha !== data.sha || link.headPending) {
    link.set({ checks: [], reviews: [], ci: 'unknown', review: 'pending', warning: false,
      headPending: false, syncedSha: undefined, syncGeneration: undefined,
      ciAt: undefined, ciPartial: prior.partial, reviewAt: undefined, deployed: false, deployedAt: undefined, environment: undefined });
    for (const evidence of prior.rows) updateSignal(link, evidence, false);
  }
  const { title, author, state, branch, sha, mergeSha, trusted } = data;
  link.set({ title, author, state, branch, sha, mergeSha, trusted, updatedAt });
  if (job.kind === 'pull_request') link.pullAt = at;
  return true;
}

function updateSignal(link, job, review) {
  const { data, at } = job;
  const field = review ? 'reviews' : 'checks';
  let values = link[field] || [];
  const next = review
    ? { key: data.reviewer, id: data.reviewId, at: data.reviewSubmittedAt ?? +at, value: data.review,
      ...(data.reviewSha && { sha: data.reviewSha }) }
    : { key: data.check, id: data.checkId, at: +at, value: data.ci,
      ...(data.checkLabel && { label: data.checkLabel }), ...(data.attempt && { attempt: data.attempt }) };
  const old = values.find(v => v.key === next.key);
  // Reaching the live bound must invalidate any apparent all-green result.
  // Retain failing contexts first and require reconciliation for a clean bill.
  if (!review && !old && values.length >= 100) {
    link.ciPartial = true;
    values = [...values].sort((a, b) => Number(b.value === 'failure') - Number(a.value === 'failure')).slice(0, 99);
  }
  const entries = latest([...values, next], review ? link.sha : undefined);
  const winner = entries.find(v => v.key === next.key);
  if (!winner || winner === old) return false;
  link.set(field, entries);
  if (review) {
    link.review = reviewState(entries);
    link.reviewAt = new Date(entries[0].at);
  } else {
    const state = ciState(entries);
    link.ci = link.ciPartial && state !== 'failure' ? 'unknown' : state;
    if (link.ci !== 'failure') link.warning = false;
    if (!link.ciAt || at > link.ciAt) link.ciAt = at;
  }
  return true;
}

// Apply independent streams by their own clocks. CI for an older head SHA
// cannot update this link. Reviews and checks keep a watermark per subject.
function capture(link, job, prior) {
  const { kind, data, at } = job;
  if (link.headPending && (kind !== 'pull_request' || !before(link.updatedAt, at))) return null;
  if (kind === 'pull_request') {
    if (!updatePull(link, job, prior)) return null;
    if (data.action === 'opened' && link.state === 'open' && (!link.reviewAt || at > link.reviewAt)) return 'opened';
    if (data.action === 'closed' && link.state === 'merged') return 'merged';
    return 'observed';
  }
  if (kind === 'pull_request_review') {
    // A review includes a nested PR snapshot. It may bootstrap a link but
    // must never reopen a closed PR or roll back a newer head or title.
    if (link.isNew && !updatePull(link, job, prior)) return null;
    if (link.sha !== data.sha || !updateSignal(link, job, true)) return null;
    if (link.state === 'open' && data.state === 'open' && data.trusted && data.trustedReview &&
        data.review === 'changes_requested' && data.action === 'submitted' &&
        at >= link.reviewAt && at >= link.updatedAt && (!link.pullAt || at >= link.pullAt)) return 'changes_requested';
    return 'observed';
  }
  if (kind === 'deployment_status') return link.deployedAt >= at ? null : 'deployed';
  if (!updateSignal(link, job, false)) return null;
  return data.ci === 'failure' && link.ci === 'failure' ? 'failed' : 'observed';
}

async function execute(context, issue, link, trigger) {
  const { conn, project, job, session, events } = context;
  const rule = conn.rules.find(rule => rule.trigger === trigger && rule.enabled);
  if (!link.trusted) return 'Fork activity is informational only.';
  if (trigger === 'observed') return 'Development activity recorded.';
  if (!rule) return 'No enabled rule for this activity.';
  if (!rule.enabledAt || before(job.at, rule.enabledAt) || rule.enabledAt > job.createdAt)
    return 'Activity predates the current rule.';
  if (rule.from && rule.from !== issue.status) return 'Source status condition did not match.';
  if (trigger === 'deployed') {
    link.set({ deployed: true, deployedAt: job.at, environment: job.data.environment });
    return;
  }
  if (trigger === 'failed') {
    link.warning = true;
    return;
  }
  const lane = columns(project).find(c => c.id === rule.target);
  if (!lane) {
    context.needsOwner = true;
    return 'Target status is no longer in the workflow. Update the rule.';
  }
  if (lane.id === issue.status) return 'Already in the requested status.';
  const previous = await Link.findOne({ ...scope(job), issue: issue._id, moveAt: { $exists: true } })
    .select('moveAt movedVersion').sort({ moveAt: -1 }).session(session).lean();
  // Within a timestamp tie, a review after opening and a verified merge
  // are forward transitions on the same PR. Different PRs cannot order ties.
  const proceeds = previous?._id.equals(link._id) && +previous.moveAt === +job.at &&
    ['changes_requested', 'merged'].includes(trigger);
  if (previous?.moveAt >= job.at && !proceeds) return 'A newer automation already moved the issue.';
  if (previous?.movedVersion !== issue.__v &&
      (issue.updatedAt > job.createdAt || before(job.at, issue.updatedAt)))
    return 'The issue changed after the event. Review it manually.';
  const order = await append(project._id, lane.id, session);
  events.push(...await transition(issue, lane, order, session));
  link.set({ moveAt: job.at, movedVersion: issue.__v });
}

async function apply(job, conn, project, session) {
  if (conn.connectedAt && job.kind !== 'push' && before(job.at, conn.connectedAt))
    return ignored('Activity predates this connection.');
  const { ids, ambiguous } = await resolve(project._id, job.data.keys, session);
  const events = [];
  const context = { conn, project, job, session, events };
  let limit;
  if (job.kind === 'push') {
    const issues = await Issue.find({ project: project._id, _id: { $in: [...ids] } }).select('issueId').session(session);
    for (const issue of issues) job.results.push({
      issue: issue._id, issueId: issue.issueId, action: 'observed', message: 'Branch or commit referenced this issue.',
    });
  } else {
    const { links, overflow } = await linksFor(job, ids, session);
    if (overflow) limit = 'Link limit reached. Remove unused links and link manually.';
    const prior = job.data.number && links.some(link => link.sha !== job.data.sha || link.headPending)
      ? await previousChecks(job, session) : null;
    for (const link of links) {
      const trigger = capture(link, job, prior);
      if (!trigger) continue;
      // Earlier moves in the same transaction can change a dependent's
      // version and blocked clock. Always load the current version here.
      const issue = await Issue.findOne({ _id: link.issue, project: project._id }).session(session);
      if (!issue) continue;
      const message = await execute(context, issue, link, trigger);
      await link.save({ session });
      job.results.push({
        issue: issue._id, issueId: issue.issueId, action: message ? 'observed' : trigger,
        message: message || (trigger === 'deployed' ? 'Verified successful deployment.'
          : trigger === 'failed' ? 'CI warning added.' : 'Issue moved by the enabled rule.'),
      });
    }
  }
  if (events.length) {
    project.revision++;
    await project.save({ session });
    await history({ project, events }, conn.owner, session);
  }
  const caution = ambiguous ? 'Ambiguous issue keys skipped. Link the pull request manually.' : limit;
  if (!job.results.length) return ignored(caution || 'No matching link or newer activity already recorded.');
  return { state: 'done', needsOwner: context.needsOwner, message: caution || 'Activity processed.', moved: !!events.length };
}

module.exports = { apply };
