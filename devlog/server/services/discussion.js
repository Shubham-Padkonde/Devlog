const { z } = require('zod');
const { id, text, fail, isViewer } = require('./access');
const Issue = require('../models/Issue');
const Comment = require('../models/Comment');

const pageSize = 20;
const bodySchema = z.strictObject({
  text: text.min(1),
  mentions: z.array(id).max(10).default([]),
});
const scope = (issue) => ({ project: issue.project, issue: issue._id });
const fields = '_id user text createdAt updatedAt mentions imported sourceAuthor';

// Move one thread atomically. A competing append must retry against the new
// count. Storage changes alone do not change the issue version or timestamps.
async function migrate(issue, session) {
  if (issue.commentCount != null) return issue.commentCount;
  const count = issue.comments.length;
  const result = await Issue.updateOne(
    { _id: issue._id, commentCount: { $exists: false } },
    { $set: { comments: [], commentCount: count } },
    { session, timestamps: false }
  );
  if (!result.matchedCount) throw Error('Discussion storage changed during migration');
  if (count) {
    const rows = issue.comments.map((item, position) => ({
      ...scope(issue), position, _id: item._id, user: item.user, text: item.text,
      createdAt: item.createdAt, updatedAt: item.updatedAt,
    }));
    await Comment.insertMany(rows, { ordered: true, session });
    // Compare in order before commit. Removing the source cannot leave a
    // partially migrated discussion, even after an interrupted worker.
    let index = 0;
    const cursor = Comment.find(scope(issue)).sort('position').session(session).lean().cursor();
    for await (const item of cursor) {
      const original = rows[index++];
      if (!original || !item._id.equals(original._id) || !item.user.equals(original.user) ||
        item.position !== original.position || item.text !== original.text ||
        item.createdAt?.getTime() !== original.createdAt?.getTime() ||
        item.updatedAt?.getTime() !== original.updatedAt?.getTime()) {
        throw Error('Discussion reconciliation failed');
      }
    }
    if (index !== count) throw Error('Missing comments after migration');
  }
  return count;
}

async function comment(issue, project, session, user, body) {
  if (isViewer(project, user)) fail(403, 'Viewers cannot comment.');
  const { text, mentions } = bodySchema.parse(body);
  if (new Set(mentions).size !== mentions.length ||
      mentions.some((member) => user._id.equals(member) || !project.members.includes(member))) {
    fail(400, 'Mention other current project members only once.');
  }
  const actor = user._id;
  if (!mentions.length && issue.commentCount == null && issue.comments.length < pageSize) {
    issue.comments.push({ user: actor, text });
    issue.contentVersion = Issue.contentVersionOf(issue) + 1;
    await issue.save({ session });
    return { kind: 'issue.commented', comment: issue.comments.at(-1)._id };
  }

  const position = await migrate(issue, session);
  const result = await Issue.updateOne(
    { _id: issue._id, commentCount: position },
    [{ $set: { commentCount: position + 1, ...Issue.versionFields(true) } }],
    { updatePipeline: true, session }
  );
  if (!result.matchedCount) fail(409, 'Discussion changed. Retry posting.');
  const now = new Date();
  const [item] = await Comment.create([{
    ...scope(issue), position, user: actor, text, mentions, createdAt: now, updatedAt: now,
  }], { session });
  return { kind: 'issue.commented', comment: item._id };
}

// The first ID on a displayed page is a stable boundary. New comments append
// after it, and a storage migration preserves that ID and its exact position.
async function detail(issue, session, { before, focus } = {}) {
  const embedded = issue.commentCount == null;
  const commentCount = embedded ? issue.comments.length : issue.commentCount;
  const anchor = before || focus;
  let end = commentCount;
  if (anchor) {
    const index = embedded
      ? issue.comments.findIndex((c) => c._id.equals(anchor))
      : (await Comment.findOne({ ...scope(issue), _id: anchor }).select('position').session(session))?.position;
    if (index == null || index < 0) fail(404, 'Comment unavailable.');
    end = focus ? index + 1 : index;
  }
  const start = Math.max(0, end - (focus ? 1 : pageSize));
  const comments = embedded
    ? issue.comments.slice(start, end).map((item) => item.toObject())
    : await Comment.find({ ...scope(issue), position: { $gte: start, $lt: end } })
      .select(fields).sort('position').limit(pageSize).session(session).lean();
  if (comments.length !== end - start) throw Error('Incomplete discussion');
  await Comment.populate(comments, { path: 'user', select: 'name avatar', options: { session, lean: true } });
  comments.forEach((item, index) => { item.position = start + index; });
  return { comments, commentCount, olderComments: !focus && start > 0 ? comments[0]._id : null };
}

module.exports = { comment, detail, migrate, pageSize };
