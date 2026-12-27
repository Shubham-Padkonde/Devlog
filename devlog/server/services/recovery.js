// Keep the original five collections readable. History starts with observed writes only.
const { BSON } = require('mongoose').mongo;
const { categories, columns, statusKey } = require('./workflow');
const { filters } = require('./issueList');
const legacy = ['users', 'projects', 'issues', 'sequences', 'receipts'];
const handoff = [...legacy, 'activities', 'reviews'];
const teamwork = [...handoff, 'comments', 'savedviews'];
const migration = [...teamwork, 'importjobs', 'importrows'];
const planning = [...migration, 'sprints', 'sprintfacts', 'releases'];
const engineering = [...planning, 'engineeringconnections', 'pulllinks', 'engineeringdeliveries'];
const names = [...engineering, 'notifications'];
const format = 7;
const manifests = new Map([[2, handoff], [3, teamwork], [4, migration], [5, planning], [6, engineering], [format, names]]);

function countsOf(records) {
  return Object.fromEntries(names.map((name) => [name, records[name].length]));
}

// The encrypted envelope stays DevLog/1 for the private copy job. Using a new
// payload key prevents an older restore tool silently dropping extra collections.
function unpack(bytes) {
  const data = BSON.deserialize(bytes, { promoteBuffers: true });
  const old = !Object.hasOwn(data, 'format') && !Object.hasOwn(data, 'records');
  if (!old && (!manifests.has(data.format) || Object.hasOwn(data, 'collections'))) {
    throw Error('Unsupported snapshot payload');
  }
  const records = old ? data.collections : data.records;
  const expected = old ? legacy : manifests.get(data.format);
  if (typeof data.source !== 'string' || !data.source || !(data.createdAt instanceof Date) ||
      Object.keys(records || {}).length !== expected.length ||
      expected.some((name) => !Array.isArray(records[name]) ||
        (!old && records[name].length !== data.counts?.[name]))) {
    throw Error('Incomplete snapshot');
  }
  for (const name of names) if (!expected.includes(name)) records[name] = [];
  return { source: data.source, createdAt: data.createdAt, records, expected };
}

const byId = (rows) => new Map(rows.map((row) => [String(row._id), row]));
const same = (a, b) => String(a) === String(b);
function requireLink(ok) {
  if (!ok) throw Error('Inconsistent snapshot relationships');
}

const unique = (ids) => Array.isArray(ids) && new Set(ids.map(String)).size === ids.length;

// Check the two graphs independently. Removing roots iteratively handles a long
// parent chain without overflowing the stack, and visits each edge just twice.
function checkGraph(issues, links) {
  const incoming = new Map();
  for (const issue of issues.values()) {
    const edges = links(issue);
    requireLink(unique(edges));
    for (const id of edges) {
      const key = String(id);
      const other = issues.get(key);
      requireLink(other && same(issue.project, other.project));
      incoming.set(key, (incoming.get(key) || 0) + 1);
    }
  }
  const ready = [...issues.keys()].filter((id) => !incoming.has(id));
  let visited = 0;
  while (ready.length) {
    const issue = issues.get(ready.pop());
    visited++;
    for (const id of links(issue)) {
      const key = String(id);
      incoming.set(key, incoming.get(key) - 1);
      if (!incoming.get(key)) ready.push(key);
    }
  }
  requireLink(visited === issues.size);
}

function checkStatus(project, { status, category }, historical = false) {
  // Early snapshots and non-move events do not always carry a status.
  if (status == null) return requireLink(category == null);
  const lane = columns(project).find((item) => item.id === status);
  // Old events survive column archival. Current issues must use active columns.
  requireLink(statusKey.safeParse(status).success && (lane || historical) &&
    categories.includes(category ?? status) && (!lane || lane.category === (category ?? status)) &&
    (!categories.includes(status) || status === (category ?? status)));
}

function checkWorkflow(lanes) {
  requireLink(Array.isArray(lanes) && lanes.length > 0 && lanes.length <= 12 &&
    unique(lanes.map((lane) => lane.id)));
  for (const lane of lanes) {
    requireLink(statusKey.safeParse(lane.id).success && categories.includes(lane.category) &&
      (!categories.includes(lane.id) || lane.id === lane.category));
  }
}

function validEstimate(value, maximum) {
  if (value == null) return true;
  // The raw snapshot reader deliberately leaves BSON numeric wrappers intact.
  if (!['Double', 'Int32', 'Long'].includes(value._bsontype) && typeof value !== 'number') return false;
  const n = Number(value);
  return n >= 0 && n <= maximum && Math.round(n * 100) / 100 === n;
}

const estimates = row => validEstimate(row.hours, 10000) && validEstimate(row.points, 1000);

// A queued job has a reserved project ID but no visible board. Its normalized
// rows use source keys until prepared, then issue IDs. Validate both against
// the same reservation, including edges crossing the last batch boundary.
function checkStaging(job, rows) {
  requireLink(rows.length > 0 && Number(job.totals?.ready) === rows.length);
  const keys = new Map(rows.map((row) => [row.key, row.issue]));
  const graph = new Map();
  function resolve(key) {
    requireLink(keys.has(key));
    return keys.get(key);
  }
  for (const row of rows) {
    const prepared = Number(row.number) <= Number(job.processed);
    requireLink(prepared ? row.prepared?.card && !row.data : row.data && !row.prepared);
    const card = prepared ? row.prepared.card : row.data;
    requireLink(card.status && card.category && Array.isArray(card.blockedBy) && estimates(card) &&
      !card.sprint && !card.release && (card.planOrder == null || Number.isFinite(Number(card.planOrder))));
    checkStatus(job.mapping, card);
    if (prepared) {
      requireLink(same(card._id, row.issue) && same(card.project, job.project) &&
        (card.originalKey || '') === (row.originalKey ?? row.key) && same(card.reporter, job.owner) &&
        Array.isArray(row.prepared.comments) && row.prepared.comments.length === Number(card.commentCount) &&
        !card.comments?.length &&
        (!card.assignee || same(card.assignee, job.owner)));
    } else {
      requireLink(Array.isArray(card.comments) && ['me', 'unmapped'].includes(card.reporter) &&
        ['me', 'unmapped'].includes(card.assignee));
    }
    graph.set(String(row.issue), {
      project: job.project,
      parent: !card.parent ? null : prepared ? card.parent : resolve(card.parent),
      blockedBy: prepared ? card.blockedBy : card.blockedBy.map(resolve),
    });
  }
  checkGraph(graph, (card) => card.parent ? [card.parent] : []);
  checkGraph(graph, (card) => card.blockedBy || []);
}

function checkImports({ importjobs, importrows }, account, projects, issues) {
  const grouped = new Map(importjobs.map((job) => [String(job._id), []]));
  requireLink(grouped.size === importjobs.length && unique(importjobs.map((job) => job.project)));
  const reservations = new Set();
  const assigned = new Set();
  for (const row of importrows) {
    const rows = grouped.get(String(row.job));
    requireLink(rows);
    rows.push(row);
  }
  for (const job of importjobs) {
    const rows = grouped.get(String(job._id));
    const project = projects.get(String(job.project));
    const published = ['completed', 'rolledBack'].includes(job.state);
    requireLink(account(job.owner) && job.project && job.site && job.projectKey);
    if (job.state === 'cancelled') {
      requireLink(!job.active && !project && !rows.length && !job.mapping);
      continue;
    }
    const reservation = JSON.stringify([String(job.owner), job.site, job.projectKey]);
    requireLink(job.active && !reservations.has(reservation));
    reservations.add(reservation);
    requireLink(published ? project && !project.sample && same(project.createdBy, job.owner) :
      !project && ['queued', 'processing', 'paused', 'failed'].includes(job.state));
    const processed = Number(job.processed);
    requireLink(rows.length > 0 && rows.length === Number(job.total) && unique(rows.map((row) => row.number)) &&
      Number.isInteger(processed) && processed >= 0 && processed <= rows.length && (!published || processed === rows.length));
    checkWorkflow(job.mapping?.workflow);
    const originals = [];
    for (const row of rows) {
      const n = Number(row.number);
      requireLink(same(job.project, row.project) && job.site === row.site && job.projectKey === row.projectKey &&
        Number.isInteger(n) && n > 0 && n <= rows.length);
      if (['rejected', 'excluded'].includes(row.outcome)) {
        requireLink(!row.issue && !row.issueId && !row.sourceId && !row.data && !row.prepared);
        continue;
      }
      const id = String(row.issue);
      requireLink(row.issue && row.key?.startsWith(job.projectKey + '-') && row.hash && !assigned.has(id) &&
        (row.sourceId === 'key:' + row.key || /^id:[a-zA-Z0-9_.-]{1,64}$/.test(row.sourceId)));
      assigned.add(id);
      originals.push(row);
      const issue = issues.get(id);
      if (published) {
        requireLink(!row.data && !row.prepared && row.issueId);
        if (['removed', 'deleted'].includes(row.outcome)) {
          // A tombstone retains the original mapping and prevents recreation.
          requireLink(!issue);
        } else {
          requireLink(['imported', 'preserved'].includes(row.outcome) && issue &&
            same(issue.project, row.project) && issue.issueId === row.issueId && (issue.originalKey || '') === (row.originalKey ?? row.key));
        }
      } else requireLink(row.outcome === 'ready' && !issue && !row.issueId);
    }
    requireLink(unique(originals.map((row) => row.key)) && unique(originals.map((row) => row.sourceId)));
    if (!published) checkStaging(job, originals);
  }
}

// Validate before creating the destination. Former members can be authors, but
// only current members can be assigned work or hold an outstanding review.
// Check the immutable scope log independently of the mutable board. A deleted
// card may leave measurements, but never a reference in an active scope.
function checkPlanning(rows, projects, issues, collaborator, author) {
  const sprints = byId(rows.sprints);
  const releases = byId(rows.releases);
  const active = new Set();
  const history = new Map();
  const assigned = new Map();
  const date = value => value instanceof Date && Number.isFinite(+value);
  const day = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().startsWith(value);
  const measure = (value, max = Number.MAX_SAFE_INTEGER) =>
    value == null || (Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= max);
  requireLink(sprints.size === rows.sprints.length && releases.size === rows.releases.length);
  for (const r of rows.releases) {
    const project = projects.get(String(r.project));
    requireLink(project && collaborator(project, r.owner) && r.name && day(r.targetDate));
  }
  for (const [key, s] of sprints) {
    const p = projects.get(String(s.project));
    const days = (Date.parse(s.endDate) - Date.parse(s.startDate)) / 86400000;
    requireLink(p && s.name && s.goal && day(s.startDate) && day(s.endDate) && days >= 0 && days < 90 &&
      validEstimate(s.capacity, 1000000) && ['planned','active','closed'].includes(s.state));
    requireLink(s.state === 'planned' ? !s.startedAt : date(s.startedAt));
    if (s.state === 'active') {
      requireLink(p.planning && !active.has(String(s.project)));
      active.add(String(s.project));
    }
    if (s.state === 'closed') {
      requireLink(date(s.closedAt) && s.closedAt >= s.startedAt && (!s.destination ||
        (!same(s.destination, key) && same(sprints.get(String(s.destination))?.project, s.project))));
    } else requireLink(!s.closedAt && !s.destination);
    history.set(key, []);
    assigned.set(key, new Set());
  }
  for (const i of rows.issues) {
    requireLink(estimates(i) && (i.planOrder == null || Number.isFinite(Number(i.planOrder))));
    if (i.release) requireLink(same(releases.get(String(i.release))?.project, i.project));
    if (i.sprint) {
      const sprint = sprints.get(String(i.sprint));
      requireLink(sprint && same(sprint.project, i.project) && sprint.state !== 'closed' && i.planOrder != null);
      assigned.get(String(i.sprint)).add(String(i._id));
    }
  }
  for (const f of rows.sprintfacts) {
    const s = sprints.get(String(f.sprint));
    const i = issues.get(String(f.issue));
    const p = projects.get(String(f.project));
    requireLink(s && same(s.project, f.project) && author(p, f.actor) && f.issue && f.issueId &&
      (!i || (same(i.project, f.project) && i.issueId === f.issueId)) &&
      Number.isSafeInteger(Number(f.revision)) && Number(f.revision) > 0 && Number(f.revision) <= Number(p.revision) &&
      date(f.at) && f.at >= s.startedAt && (!s.closedAt || f.at <= s.closedAt) &&
      categories.includes(f.category) && estimates(f) && f.blockedMs != null && measure(f.blockedMs) &&
      measure(f.cycleMs) && measure(f.leadMs));
    history.get(String(f.sprint)).push(f);
  }
  for (const [key, facts] of history) {
    const s = sprints.get(key);
    const current = assigned.get(key);
    requireLink(current.size <= 1000);
    if (s.state === 'planned') { requireLink(!facts.length); continue; }
    facts.sort((a,b) => Number(a.revision) - Number(b.revision));
    requireLink(facts[0]?.kind === 'commit');
    const open = new Set();
    const last = new Map();
    let finish;
    for (const f of facts) {
      const id = String(f.issue);
      const revision = Number(f.revision);
      requireLink(last.get(id) !== revision && (!finish || f.kind === 'finish'));
      last.set(id, revision);
      if (f.kind === 'commit' || f.kind === 'add') {
        requireLink(!open.has(id) && f.category !== 'done');
        if (f.kind === 'commit') requireLink(revision === Number(facts[0].revision) && +f.at === +s.startedAt);
        open.add(id);
      } else {
        requireLink(open.has(id) && ['delete','remove','move','estimate','finish'].includes(f.kind));
        if (f.kind === 'finish') {
          finish ??= revision;
          requireLink(s.state === 'closed' && +f.at === +s.closedAt && revision === finish);
        }
        if (['delete','remove','finish'].includes(f.kind)) open.delete(id);
      }
    }
    requireLink(open.size === current.size && [...open].every(id => current.has(id)));
  }
}

function checkLinks(rows) {
  const users = byId(rows.users);
  const projects = byId(rows.projects);
  const issues = byId(rows.issues);
  const reviews = byId(rows.reviews);
  const account = (id) => users.has(String(id));
  const author = (project, id) => account(id) && (!project.sample || same(project.createdBy, id));
  const member = (project, id) => project.members.some((m) => same(m, id));
  const collaborator = (project, id) => member(project, id) &&
    !(project.viewers || []).some((viewer) => same(viewer, id));
  const counter = rows.sequences.find((row) => row._id === 'DL')?.counter;

  for (const project of rows.projects) {
    requireLink(unique(project.members) && project.members.every(account) &&
      member(project, project.createdBy));
    requireLink(!project.sample || (project.members.length === 1 && !project.invitations?.length));
    requireLink(unique(project.viewers || []) && unique(project.mutedMentions || []) &&
      collaborator(project, project.createdBy) &&
      (project.viewers || []).every((id) => member(project, id)) &&
      (project.mutedMentions || []).every((id) => member(project, id)) &&
      (project.invitations || []).every((invite) => account(invite.recipient) &&
        invite.expiresAt instanceof Date && Number.isFinite(+invite.expiresAt) &&
        !member(project, invite.recipient) && ['viewer', 'member'].includes(invite.role)));
    if (project.workflow != null) checkWorkflow(project.workflow);
    for (const [viewer, position] of Object.entries(project.seenBy || {})) {
      // Deleting an issue can erase the original event without invalidating this cursor.
      requireLink(member(project, viewer) && Number(position.revision) <= Number(project.revision) &&
        Number(position.sequence) >= 0);
    }
  }
  checkGraph(issues, (issue) => issue.parent == null ? [] : [issue.parent]);
  checkGraph(issues, (issue) => issue.blockedBy ?? []);
  checkImports(rows, account, projects, issues);
  checkPlanning(rows, projects, issues, collaborator, author);
  const comments = byId(rows.comments);
  requireLink(comments.size === rows.comments.length);
  const threads = new Map();
  for (const comment of rows.comments) {
    const issue = issues.get(String(comment.issue));
    const project = projects.get(String(comment.project));
    const position = Number(comment.position);
    const mentions = comment.mentions || [];
    requireLink(project && issue && same(issue.project, comment.project) && author(project, comment.user) &&
      unique(mentions) && mentions.length <= 10 &&
      mentions.every((id) => author(project, id) && !same(id, comment.user)) &&
      comment._id && comment.position != null && Number.isSafeInteger(position) &&
      position >= 0 && position < Number(issue.commentCount));
    const key = String(issue._id);
    if (!threads.has(key)) threads.set(key, new Set());
    const positions = threads.get(key);
    requireLink(!positions.has(position));
    positions.add(position);
  }
  for (const view of rows.savedviews) {
    const project = projects.get(String(view.project));
    const pins = view.pinnedBy || [];
    requireLink(project && author(project, view.owner) && typeof view.shared === 'boolean' &&
      (view.shared || member(project, view.owner)) && unique(pins) &&
      pins.every((id) => member(project, id) && (view.shared || same(id, view.owner))) &&
      ['board', 'list'].includes(view.mode) && filters.safeParse(view.query || {}).success &&
      (!view.query?.status || columns(project).some((lane) => lane.id === view.query.status)));
    for (const person of [view.query?.assignee, view.query?.reviewer]) {
      if (person && !['me', 'none'].includes(person)) requireLink(author(project, person));
    }
  }
  for (const issue of rows.issues) {
    if (issue.commentCount != null) {
      requireLink(!issue.comments?.length &&
        Number(issue.commentCount) === (threads.get(String(issue._id))?.size || 0));
    }
    const project = projects.get(String(issue.project));
    requireLink(project && author(project, issue.reporter) && (!issue.assignee || collaborator(project, issue.assignee)));
    checkStatus(project, issue);
    if (Object.hasOwn(issue, 'contentVersion')) {
      const version = Number(issue.contentVersion);
      requireLink(issue.contentVersion != null && Number.isSafeInteger(version) &&
        version >= 0 && version <= Number(issue.__v));
    }
    for (const comment of issue.comments || []) {
      requireLink(author(project, comment.user));
      if (comment._id) {
        requireLink(!comments.has(String(comment._id)));
        comments.set(String(comment._id), { issue: issue._id, user: comment.user });
      }
    }
    if (/^DL-\d+$/.test(issue.issueId)) requireLink(Number(counter) >= Number(issue.issueId.slice(3)));
  }
  for (const review of rows.reviews) {
    const project = projects.get(String(review.project));
    const issue = issues.get(String(review.issue));
    requireLink(project && issue && same(issue.project, review.project) &&
      author(project, review.requester) && author(project, review.reviewer) && !same(review.requester, review.reviewer));
    const content = Number(issue.contentVersion ?? issue.__v);
    requireLink(Number(review.requestedVersion) <= content);
    if (review.status === 'approved' || review.status === 'changes') {
      requireLink(Number(review.requestedVersion) <= Number(review.reviewedVersion) &&
        Number(review.reviewedVersion) <= content);
    }
    if (review.status === 'open') {
      requireLink(collaborator(project, review.requester) && collaborator(project, review.reviewer));
    }
  }
  for (const event of rows.activities) {
    const project = projects.get(String(event.project));
    const issue = issues.get(String(event.issue));
    const review = reviews.get(String(event.review));
    const comment = comments.get(String(event.comment));
    requireLink(project && author(project, event.actor) && Number(event.revision) <= Number(project.revision) &&
      (!event.subject || author(project, event.subject)) &&
      (!event.issue || (issue && same(issue.project, event.project))) &&
      (!event.review || (review && same(review.issue, event.issue))) &&
      (!event.comment || (issue && comment && same(comment.issue, issue._id) && same(comment.user, event.actor))));
    checkStatus(project, event, true);
    if (event.previousCategory != null) {
      requireLink(event.kind === 'issue.moved' && categories.includes(event.previousCategory));
    }
  }
  const Notification = require('../models/Notification');
  const allowed = Object.keys(Notification.optionsFor());
  for (const user of users.values()) requireLink(Object.entries(user.inboxPreferences || {})
    .every(([key, value]) => allowed.includes(key) && typeof value === 'boolean'));
  requireLink(unique(rows.notifications.map(n => n.recipient + '/' + n.source)));
  for (const n of rows.notifications) {
    const p = projects.get(String(n.project));
    requireLink(p && account(n.recipient) && (!n.actor || account(n.actor)) &&
      Object.hasOwn(Notification.categories, n.kind) && n.at instanceof Date &&
      (n.readAt == null || n.readAt instanceof Date) && typeof n.source === 'string');
    if (n.kind === 'invitation') {
      requireLink(!n.issue && !n.comment && p.invitations?.some(i => same(i._id, n.invitation) &&
        same(i.recipient, n.recipient) && +i.expiresAt === +n.expiresAt));
    } else {
      requireLink(member(p, n.recipient) && !n.invitation);
      if (n.kind === 'automation') requireLink(!n.issue && same(p.createdBy, n.recipient));
      else {
        const issue = issues.get(String(n.issue));
        requireLink(issue && same(issue.project, n.project));
        if (n.kind === 'due') requireLink(same(n.recipient, issue.assignee) && n.due === issue.due);
      }
    }
  }
  require('./recoverEngineering').validate(rows, projects, issues, requireLink);
  // Receipts may refer to deleted resources, so retries can still be recognized.
}

// Use the same checks before publishing a new checkpoint and before recovery.
function decodeAndCheck(bytes) {
  const { records, source } = unpack(bytes);
  for (const name of names) {
    records[name] = records[name].map((row) => BSON.deserialize(row, { promoteValues: false }));
  }
  checkLinks(records);
  return { records, source };
}

function registeredSchemas() {
  const { models } = require('./db');
  const schemas = new Map(models.map((model) => [model.collection.collectionName, model.schema]));
  if (schemas.size !== names.length || names.some((name) => !schemas.has(name))) {
    throw Error('Recovery manifest does not match application models');
  }
  return schemas;
}

async function createCollections(target) {
  const schemas = registeredSchemas();
  for (const name of names) {
    const collection = await target.createCollection(name);
    for (const [fields, options] of schemas.get(name).indexes()) {
      await collection.createIndex(fields, options);
    }
  }
}

module.exports = { format, names, countsOf, unpack, decodeAndCheck, registeredSchemas, createCollections };
