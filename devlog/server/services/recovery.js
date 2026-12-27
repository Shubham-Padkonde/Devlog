// Keep the original five collections readable. History starts with observed writes only.
const { BSON } = require('mongoose').mongo;
const legacy = ['users', 'projects', 'issues', 'sequences', 'receipts'];
const handoff = [...legacy, 'activities', 'reviews'];
const names = [...handoff, 'comments', 'savedviews'];
const format = 3;

function countsOf(records) {
  return Object.fromEntries(names.map((name) => [name, records[name].length]));
}

// The encrypted envelope stays DevLog/1 for the private copy job. Using a new
// payload key prevents an older restore tool silently dropping extra collections.
function unpack(bytes) {
  const data = BSON.deserialize(bytes, { promoteBuffers: true });
  const old = !Object.hasOwn(data, 'format') && !Object.hasOwn(data, 'records');
  if (!old && (![2, format].includes(data.format) || Object.hasOwn(data, 'collections'))) {
    throw Error('Unsupported snapshot payload');
  }
  const records = old ? data.collections : data.records;
  const expected = old ? legacy : data.format === 2 ? handoff : names;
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

// Validate before creating the destination. Former members can be authors, but
// only current members can be assigned work or hold an outstanding review.
function checkLinks(rows) {
  const users = byId(rows.users);
  const projects = byId(rows.projects);
  const issues = byId(rows.issues);
  const reviews = byId(rows.reviews);
  const account = (id) => users.has(String(id));
  const member = (project, id) => project.members.some((m) => same(m, id));
  const collaborator = (project, id) => member(project, id) &&
    !(project.viewers || []).some((viewer) => same(viewer, id));
  const counter = rows.sequences.find((row) => row._id === 'DL')?.counter;

  for (const project of rows.projects) {
    requireLink(Array.isArray(project.members) && project.members.every(account) &&
      member(project, project.createdBy));
    requireLink(collaborator(project, project.createdBy) &&
      (project.viewers || []).every((id) => member(project, id)) &&
      (project.mutedMentions || []).every((id) => member(project, id)) &&
      (project.invitations || []).every((invite) => account(invite.recipient) &&
        !member(project, invite.recipient) && ['viewer', 'member'].includes(invite.role)));
    for (const [viewer, position] of Object.entries(project.seenBy || {})) {
      // Deleting an issue can erase the original event without invalidating this cursor.
      requireLink(member(project, viewer) && Number(position.revision) <= Number(project.revision) &&
        Number(position.sequence) >= 0);
    }
  }
  const comments = byId(rows.comments);
  const threads = new Map();
  for (const comment of rows.comments) {
    const issue = issues.get(String(comment.issue));
    const position = Number(comment.position);
    requireLink(issue && same(issue.project, comment.project) && account(comment.user) &&
      (comment.mentions || []).every(account) && Number.isInteger(position) &&
      position >= 0 && position < Number(issue.commentCount));
    const key = String(issue._id);
    if (!threads.has(key)) threads.set(key, new Set());
    const positions = threads.get(key);
    requireLink(!positions.has(position));
    positions.add(position);
  }
  for (const view of rows.savedviews) {
    const project = projects.get(String(view.project));
    requireLink(project && account(view.owner) && (view.shared || member(project, view.owner)) &&
      (view.pinnedBy || []).every((id) => member(project, id)) && ['board', 'list'].includes(view.mode));
  }
  for (const issue of rows.issues) {
    if (issue.commentCount != null) {
      requireLink(!issue.comments?.length &&
        Number(issue.commentCount) === (threads.get(String(issue._id))?.size || 0));
    }
    const project = projects.get(String(issue.project));
    requireLink(project && account(issue.reporter) && (!issue.assignee || collaborator(project, issue.assignee)));
    if (Object.hasOwn(issue, 'contentVersion')) {
      const version = Number(issue.contentVersion);
      requireLink(issue.contentVersion != null && Number.isSafeInteger(version) &&
        version >= 0 && version <= Number(issue.__v));
    }
    for (const comment of issue.comments || []) requireLink(account(comment.user));
    if (/^DL-\d+$/.test(issue.issueId)) requireLink(Number(counter) >= Number(issue.issueId.slice(3)));
  }
  for (const review of rows.reviews) {
    const project = projects.get(String(review.project));
    const issue = issues.get(String(review.issue));
    requireLink(project && issue && same(issue.project, review.project) &&
      account(review.requester) && account(review.reviewer) && !same(review.requester, review.reviewer));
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
    requireLink(project && account(event.actor) && Number(event.revision) <= Number(project.revision) &&
      (!event.subject || account(event.subject)) &&
      (!event.issue || (issue && same(issue.project, event.project))) &&
      (!event.review || (review && same(review.issue, event.issue))) &&
      (!event.comment || (issue && (issue.comments?.some((c) => same(c._id, event.comment)) ||
        same(comments.get(String(event.comment))?.issue, issue._id)))));
  }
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
