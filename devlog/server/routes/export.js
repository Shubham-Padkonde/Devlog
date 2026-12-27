const { createHash } = require('node:crypto');
const { addBytes, csvWarning } = require('../services/exportLimits');
const mongoose = require('mongoose');
const { z } = require('zod');
const { projectFor, fail } = require('../services/access');
const { columns, labelsOf } = require('../services/workflow');
const Issue = require('../models/Issue');
const Comment = require('../models/Comment');
const User = require('../models/User');
const Sprint = require('../models/Sprint');
const Release = require('../models/Release');
const Fact = require('../models/SprintFact');

const formats = z.strictObject({ format: z.enum(['json', 'csv']) });
const headings = [
  'DevLog CSV', 'Issue key', 'Issue id', 'Original key', 'Summary', 'Description', 'Status', 'Status category',
  'Issue Type', 'Priority', 'Assignee', 'Reporter', 'Due date', 'Created', 'Updated',
  'Parent', 'Is blocked by',
];

// Quote every field, including multiline values and repeated headings. The
// marker lets the importer reverse our prefix without changing regular Jira CSV.
function line(values) {
  return values.map((value) => {
    let text = String(value ?? '');
    if (/^[\s\p{Cc}\p{Cf}]*[=+@'\-\t\r\n＝＋－＠]/u.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  }).join(',') + '\r\n';
}

// Resolve only references from this snapshot of the selected project. A mixed
// board must use DL keys throughout, including parent and blocker references.
async function layout(project, csv, session) {
  const entries = await Issue.aggregate([
    { $match: { project } },
    { $project: {
      issueId: 1, originalKey: 1, sourceAssigneeId: 1, sourceReporterId: 1, sourceResolved: 1,
      sprint: 1, release: 1, planOrder: 1, points: 1, hours: 1,
      labels: { $size: { $ifNull: ['$labels', []] } },
      comments: { $ifNull: ['$commentCount', { $size: { $ifNull: ['$comments', []] } }] },
    } },
  ]).session(session);
  const prefix = entries[0]?.originalKey?.split('-')[0];
  const originals = csv && prefix && entries.every((item) => item.originalKey?.startsWith(prefix + '-')) &&
    new Set(entries.map((item) => item.originalKey)).size === entries.length;
  const keys = new Map();
  let labels = 1;
  let comments = 1;
  for (const item of entries) {
    keys.set(String(item._id), originals ? item.originalKey : item.issueId);
    labels = Math.max(labels, item.labels);
    comments = Math.max(comments, item.comments);
  }
  // Keep unpopulated planning and attribution fields out of wide files.
  const optional = [
    ['Resolved', 'sourceResolved'], ['Assignee ID', 'sourceAssigneeId'], ['Reporter ID', 'sourceReporterId'],
    ['Story points', 'points'], ['Effort hours', 'hours'], ['Backlog order', 'planOrder'],
    ['Sprint ID', 'sprint'], ['Release ID', 'release'],
  ].filter(([, field]) => entries.some(item => item[field] != null && item[field] !== ''));
  if (entries.some(item => item.sprint)) optional.push(['Sprint', 'sprintName']);
  if (entries.some(item => item.release)) optional.push(['Release', 'releaseName']);
  if (csv && headings.length + optional.length + labels + comments > 128) {
    fail(413, 'This project needs more than 128 CSV columns. Download JSON for all comments and labels.');
  }
  function key(id) {
    const value = keys.get(String(id));
    if (!value) fail(409, 'An issue link needs repair before export.');
    return value;
  }
  return { key, labels, comments, optional };
}

async function planningIndex(model, scope, session) {
  const rows = await model.find(scope).select('name').session(session).lean();
  const names = new Map(rows.map(r => [String(r._id), r.name]));
  return id => {
    if (!id) return null;
    const name = names.get(String(id));
    if (!name) fail(409, 'A planning link needs repair before export.');
    return name;
  };
}

// Read facts in index order and enforce the byte limit as each row is encoded.
// Only the issue key survives deletion. Credentials, user IDs and provider
// metadata do not belong to the portable representation.
async function writePlanning(append, scope, session, nameOf, sprintName) {
  async function array(field, query, encode) {
    append(',"' + field + '":[');
    let first = true;
    for await (const row of query.session(session).lean().cursor({ batchSize: 250 })) {
      append((first ? '' : ',') + JSON.stringify(encode(row)));
      first = false;
    }
    append(']');
  }
  await array('sprints', Sprint.find(scope).sort('_id'), s => {
    if (s.destination) sprintName(s.destination);
    return {
      id: s._id, name: s.name, description: s.description, goal: s.goal,
      startDate: s.startDate, endDate: s.endDate, capacity: s.capacity ?? null,
      state: s.state, startedAt: s.startedAt, closedAt: s.closedAt, destination: s.destination,
      createdAt: s.createdAt, updatedAt: s.updatedAt,
    };
  });
  await array('releases', Release.find(scope).sort('targetDate _id'), r => ({
    id: r._id, name: r.name, description: r.description, targetDate: r.targetDate,
    owner: nameOf(r.owner), createdAt: r.createdAt, updatedAt: r.updatedAt,
  }));
  await array('sprintFacts', Fact.find(scope).sort('sprint revision issue'), f => {
    sprintName(f.sprint);
    return {
      sprint: f.sprint, issueId: f.issueId, actor: nameOf(f.actor), revision: f.revision,
      at: f.at, kind: f.kind, category: f.category, points: f.points ?? null, hours: f.hours ?? null,
      unassigned: f.unassigned, blockedMs: f.blockedMs, cycleMs: f.cycleMs, leadMs: f.leadMs,
    };
  });
}

async function build(req, format, session) {
  const project = await projectFor(req.user, req.params.id, true, session);
  const scope = { project: project._id };
  const csv = format === 'csv';
  const { key, labels, comments, optional } = await layout(project._id, csv, session);
  const sprintName = await planningIndex(Sprint, scope, session);
  const releaseName = await planningIndex(Release, scope, session);
  const members = await User.find({ _id: { $in: project.members } }).select('name').lean().session(session);
  const names = new Map(members.map((person) => [String(person._id), person.name]));
  const nameOf = (id) => id ? names.get(String(id)) || 'Former member' : null;
  const workflow = columns(project).map(({ id, name, category, wip }) => ({ id, name, category, wip }));
  const info = { name: project.name, description: project.description, workflow, labels: labelsOf(project), planning: !!project.planning };
  const totals = { comments: 0, links: 0 };
  const parts = [];
  let size = 0;
  function append(text) {
    size = addBytes(size, text);
    parts.push(Buffer.from(text));
  }
  if (csv) append(line([...headings, ...optional.map(([title]) => title), ...Array(labels).fill('Labels'), ...Array(comments).fill('Comment')]));
  else append('{"format":2,"project":' + JSON.stringify(info) + ',"issues":[');

  // Read both streams in issue-ID order. No per-issue comment queries and no
  // lookup array that could hit MongoDB's 16 MiB document limit.
  const cards = Issue.find(scope).sort('_id').session(session).lean().cursor({ batchSize: 100 });
  const external = Comment.find(scope).sort('issue position').session(session).lean().cursor({ batchSize: 100 });
  let first = true;
  try {
    for await (const issue of cards) {
      const lane = workflow.find((column) => column.id === issue.status);
      if (!lane) fail(409, 'An issue status needs repair before export.');
      const tags = issue.labels?.length ? issue.labels : issue.label ? [issue.label] : [];
      const card = {
        issueId: issue.issueId, originalKey: issue.originalKey, title: issue.title,
        description: issue.description || '', status: lane.id, category: lane.category, order: issue.order,
        type: issue.type || 'Task', priority: issue.priority, labels: tags, due: issue.due || '',
        assignee: nameOf(issue.assignee), reporter: issue.reporterMapped === false ? null : nameOf(issue.reporter),
        sourceAssignee: issue.sourceAssignee, sourceReporter: issue.sourceReporter,
        sourceAssigneeId: issue.sourceAssigneeId, sourceReporterId: issue.sourceReporterId,
        reporterMapped: issue.reporterMapped, sourceCreated: issue.sourceCreated,
        sourceUpdated: issue.sourceUpdated, sourceResolved: issue.sourceResolved,
        createdAt: issue.createdAt, updatedAt: issue.updatedAt,
        parent: issue.parent ? key(issue.parent) : null, blockedBy: (issue.blockedBy || []).map(key),
        blockedSince: issue.blockedSince, blockedMs: issue.blockedMs,
        points: issue.points ?? null, hours: issue.hours ?? null, planOrder: issue.planOrder ?? null,
        sprint: issue.sprint ?? null, sprintName: sprintName(issue.sprint),
        release: issue.release ?? null, releaseName: releaseName(issue.release),
      };
      const count = issue.commentCount ?? issue.comments?.length ?? 0;
      if (!csv) append((first ? '' : ',') + JSON.stringify(card).slice(0, -1) + ',"comments":[');
      first = false;
      const cells = [];
      for (let i = 0; i < count; i++) {
        const row = issue.commentCount == null ? issue.comments[i] : await external.next();
        if (!row || (issue.commentCount != null && (!row.issue.equals(issue._id) || row.position !== i))) {
          fail(409, 'A discussion needs repair before export.');
        }
        const author = row.imported ? row.sourceAuthor || '' : nameOf(row.user);
        if (csv) {
          cells.push(JSON.stringify({ text: row.text, author, date: row.createdAt || '' }));
        } else {
          append((i ? ',' : '') + JSON.stringify({
            id: row._id, text: row.text, author, imported: !!row.imported, sourceAuthor: row.sourceAuthor,
            createdAt: row.createdAt, updatedAt: row.updatedAt, mentions: (row.mentions || []).map(nameOf),
          }));
        }
      }
      if (csv) {
        totals.comments += cells.length;
        totals.links += card.blockedBy.length + Number(!!card.parent);
        append(line([
          2, key(issue._id), issue.issueId, issue.originalKey, card.title, card.description, lane.name, lane.category,
          card.type, card.priority,
          // An old Jira ID belongs to its source name, even after reassignment.
          card.sourceAssigneeId ? card.sourceAssignee : card.assignee || card.sourceAssignee,
          card.sourceReporterId ? card.sourceReporter : card.reporter || card.sourceReporter,
          card.due, card.sourceCreated || card.createdAt?.toISOString(), card.sourceUpdated || card.updatedAt?.toISOString(),
          card.parent, card.blockedBy.join(','),
          ...optional.map(([, field]) => card[field]),
          ...tags, ...Array(labels - tags.length).fill(''), ...cells, ...Array(comments - cells.length).fill(''),
        ]));
      } else append(']}');
    }
    if (await external.next()) fail(409, 'A discussion needs repair before export.');
    if (!csv) {
      append(']');
      await writePlanning(append, scope, session, nameOf, sprintName);
      append('}');
    }
    return { file: Buffer.concat(parts, size), totals };
  } finally {
    await external.close();
  }
}

module.exports = async function exportProject(req, res) {
  const { format } = formats.parse(req.query);
  // A transaction may retry. Send the attachment only after one complete read.
  const { file, totals } = await mongoose.connection.transaction((session) => build(req, format, session), {
    readConcern: { level: 'snapshot' },
  });
  res.set('Cache-Control', 'private, no-store');
  if (format === 'csv') {
    // The first incompatible request sends no attachment. If the board changes
    // between warning and confirmation, get consent again for the new bytes.
    const digest = createHash('sha256').update(file).digest('hex');
    if (req.get('X-DevLog-Accept-CSV') !== digest) {
      const reason = await csvWarning(file, totals);
      if (reason) return res.status(422).json({
        message: 'This CSV cannot be fully re-imported as is. ' + reason, digest,
      });
    }
  }
  res.attachment('devlog-' + req.params.id + '.' + format)
    .type(format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8')
    .send(file);
};
