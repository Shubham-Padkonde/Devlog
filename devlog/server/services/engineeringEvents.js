// The webhook adapter admits signed requests. This layer accepts only the
// facts the worker needs. Never store raw PR bodies, commit messages or URLs.
const { fail } = require('./access');
const invalid = () => fail(400, 'Invalid GitHub event data.');
const integer = n => Number.isSafeInteger(n) && n > 0 ? n : invalid();
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/i.test(value) ? value.toLowerCase() : invalid();
const text = (value, max) => typeof value === 'string' && value.trim() && value.length <= max ? value : invalid();
function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(value) || !Number.isFinite(Date.parse(value))) invalid();
  return new Date(value);
}

// A branch delimiter (e.g. feature/dl-12-title) is fine. Partial numeric or
// alphanumeric tokens are not. Keep leading zeroes to avoid guessing aliases.
function issueKeys(...parts) {
  const keys = new Set();
  const pattern = /(?<![\p{L}\p{N}_])[A-Za-z][A-Za-z0-9_]{0,31}-[0-9]{1,20}(?![\p{L}\p{N}_])/gu;
  for (const part of parts) {
    if (part == null) continue;
    if (typeof part !== 'string') invalid();
    for (const [key] of part.matchAll(pattern)) {
      keys.add(key.toUpperCase());
      if (keys.size > 40) fail(400, 'Too many distinct issue references in this event.');
    }
  }
  return [...keys];
}

function pullSnapshot(p) {
  if (!['open', 'closed'].includes(p?.state) || (p.merged != null && typeof p.merged !== 'boolean') ||
      (p.draft != null && typeof p.draft !== 'boolean')) invalid();
  const merged = p.merged === true || !!p.merged_at;
  if (merged && p.state !== 'closed') invalid();
  return {
    number: integer(p.number), title: text(p.title, 512), author: text(p.user?.login ?? 'ghost', 128),
    state: merged ? 'merged' : p.state === 'closed' ? 'closed' : p.draft ? 'draft' : 'open',
    branch: text(p.head?.ref, 1024), sha: sha(p.head?.sha), updatedAt: instant(p.updated_at),
    ...(merged && p.merge_commit_sha && { mergeSha: sha(p.merge_commit_sha) }),
    trusted: !!p.base?.repo?.id && p.head?.repo?.id === p.base.repo.id,
  };
}

function checkSnapshot(c) {
  const id = integer(c?.id);
  const at = +instant(c.completed_at ?? c.updated_at ?? c.started_at ?? c.created_at);
  const app = c.app?.id == null ? 0 : integer(c.app.id);
  const name = text(c.name, 256);
  const suite = c.check_suite?.id ?? c.check_suite_id;
  const workflow = c.workflow_id ?? c.workflow_run?.workflow_id ?? c.check_suite?.workflow_id;
  const attempt = c.run_attempt ?? c.workflow_run?.run_attempt;
  const identities = [];
  if (suite != null) identities.push('suite #' + integer(suite));
  if (workflow != null) identities.push('workflow #' + integer(workflow));
  // The old run: prefix identifies evidence with no suite or workflow.
  // Keep that namespace separate from verifiable, scoped checks.
  const scoped = identities.length > 0;
  const key = scoped ? ['check', app, suite ?? 0, workflow ?? 0, name].join(':') : 'run:' + app + ':' + name;
  const value = !c.conclusion ? 'pending' : ['neutral', 'skipped', 'success'].includes(c.conclusion) ? 'success' : 'failure';
  return { key, id, at, value, ...(scoped && { label: [name, ...identities].join(' · ') }),
    ...(attempt != null && { attempt: integer(attempt) }) };
}
function statusSnapshot(c) {
  if (!['success', 'pending', 'failure', 'error'].includes(c?.state)) invalid();
  return {
    key: 'status:' + text(c.context, 256), id: integer(c.id), at: +instant(c.updated_at ?? c.created_at),
    value: c.state === 'error' ? 'failure' : c.state,
  };
}
function reviewSnapshot(r) {
  const value = text(r?.state, 32).toLowerCase();
  if (value === 'pending') return null;
  if (!['approved', 'changes_requested', 'commented', 'dismissed'].includes(value)) invalid();
  return {
    key: text(r.user?.login, 128), id: integer(r.id), at: +instant(r.submitted_at),
    ...(r.commit_id && { sha: sha(r.commit_id) }),
    value: value === 'dismissed' ? 'pending' : value,
  };
}

// The completion time describes the *end* of a run. Slow older runs can
// finish after their replacements. Within a context use attempt, then run ID.
function checkWinner(a, b) {
  const order = (a.attempt ?? 1) - (b.attempt ?? 1) || a.id - b.id;
  if (order) return order > 0 ? a : b;
  if (a.value === 'pending' && b.value !== 'pending') return b;
  if (b.value === 'pending' && a.value !== 'pending') return a;
  const last = a.at >= b.at ? a : b;
  return a.value === b.value ? last : { ...last, value: 'unknown' };
}

// Snapshots, live deliveries and ledger replay must choose the same winner.
function combine(a, b) {
  if (/^(check|run|status):/.test(a.key)) {
    const winner = checkWinner(a, b);
    // Without scope, a success may belong to an unrelated workflow. Keep
    // pending signals distinguishable so their own final result can arrive.
    if (a.key.startsWith('run:') && (a.id !== b.id || a.unscoped || b.unscoped)) {
      if (winner.value === 'success') return { ...winner, value: 'unknown' };
      if (winner.value === 'pending' && !winner.unscoped) return { ...winner, unscoped: true };
    }
    return winner;
  }
  // Decisions have their own clock. Comments are useful only when there
  // is no decision. A dismissal replaces exactly its submitted review.
  if (a.value === 'commented' && b.value !== 'commented') return b;
  if (b.value === 'commented' && a.value !== 'commented') return a;
  if (a.id === b.id && a.value !== b.value) {
    const rank = ['commented', 'approved', 'changes_requested', 'pending'];
    return rank.indexOf(a.value) > rank.indexOf(b.value) ? a : b;
  }
  return a.at > b.at || (a.at === b.at && a.id >= b.id) ? a : b;
}

function latest(entries, head) {
  const grouped = new Map();
  for (const entry of entries) {
    if (!entry || (head && entry.sha && entry.sha !== head)) continue;
    const current = grouped.get(entry.key);
    grouped.set(entry.key, current ? combine(current, entry) : entry);
  }
  if (grouped.size > 100) fail(400, 'Too many checks or reviewers to resolve safely.');
  return [...grouped.values()].sort((a, b) => b.at - a.at || b.id - a.id);
}
function ciState(checks) {
  if (checks.some(c => c.value === 'failure')) return 'failure';
  if (checks.some(c => c.value === 'unknown')) return 'unknown';
  if (checks.some(c => c.value === 'pending')) return 'pending';
  return checks.length ? 'success' : 'unknown';
}
function reviewState(reviews) {
  return ['changes_requested', 'approved', 'commented'].find(state => reviews.some(r => r.value === state)) || 'pending';
}

function normalize(kind, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) invalid();
  const { action } = payload;
  if (kind === 'pull_request' || kind === 'pull_request_review') {
    if (kind === 'pull_request' && !['opened', 'closed', 'reopened', 'synchronize', 'edited',
      'converted_to_draft', 'ready_for_review'].includes(action)) return null;
    if (kind === 'pull_request_review' && !['submitted', 'dismissed'].includes(action)) return null;
    const p = payload.pull_request;
    const snap = pullSnapshot(p);
    if (payload.number != null && payload.number !== snap.number) invalid();
    if (p.base?.repo?.id && p.base.repo.id !== payload.repository?.id) invalid();
    const data = { ...snap, updatedAt: snap.updatedAt.toISOString(), action,
      keys: snap.trusted ? issueKeys(snap.branch, snap.title, p.body) : [] };
    if (kind === 'pull_request') return { kind, at: snap.updatedAt, data };
    const review = reviewSnapshot(payload.review);
    if (!review) return null;
    const association = payload.review.author_association;
    const at = new Date(action === 'dismissed' ? Math.max(review.at, +snap.updatedAt) : review.at);
    const trustedReview = (!association || ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(association)) &&
      (!payload.review.commit_id || sha(payload.review.commit_id) === snap.sha);
    return { kind, at, data: { ...data, review: action === 'dismissed' ? 'pending' : review.value,
      reviewer: review.key, reviewId: review.id, reviewSubmittedAt: review.at,
      ...(review.sha && { reviewSha: review.sha }), trustedReview } };
  }
  if (kind === 'push') {
    const ref = text(payload.ref, 1040);
    if (payload.deleted || !ref.startsWith('refs/heads/')) return null;
    const branch = text(ref.slice(11), 1024);
    const commits = payload.commits ?? [];
    if (!Array.isArray(commits) || commits.length > 2048) invalid();
    const keys = issueKeys(branch, payload.head_commit?.message, ...commits.map(c => c?.message));
    // Push is informational only. Commit author dates do not order PR state.
    const at = payload.head_commit?.timestamp ? instant(payload.head_commit.timestamp) : new Date();
    return { kind, at, data: { branch, sha: sha(payload.after), keys } };
  }
  if (kind === 'check_run' || kind === 'status') {
    if (kind === 'check_run' && !['created', 'completed', 'in_progress'].includes(action)) return null;
    const c = kind === 'status' ? statusSnapshot(payload) : checkSnapshot(payload.check_run);
    const head = kind === 'status' ? payload.sha : payload.check_run.head_sha;
    return { kind, at: new Date(c.at), data: { sha: sha(head), check: c.key, checkId: c.id, ci: c.value,
      ...(c.label && { checkLabel: c.label }), ...(c.attempt && { attempt: c.attempt }) } };
  }
  if (kind === 'deployment_status') {
    const d = payload.deployment;
    const s = payload.deployment_status;
    if (!s || !d) invalid();
    if (s.state !== 'success') return null;
    return { kind, at: instant(s.created_at), data: {
      sha: sha(d.sha), deploymentId: integer(d.id), statusId: integer(s.id),
      environment: text(s.environment ?? d.environment, 255),
    } };
  }
  return null;
}

module.exports = {
  normalize, issueKeys, pullSnapshot, checkSnapshot, statusSnapshot, reviewSnapshot, latest, ciState, reviewState,
};
