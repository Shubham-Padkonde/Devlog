const { z } = require('zod');
const Project = require('../models/Project');
const Issue = require('../models/Issue');

const id = z.string().regex(/^[0-9a-f]{24}$/);
const name = z.string().trim().min(1).max(90);
const text = z.string().trim().max(6000);
const search = z.string().trim().max(80);
const escape = (value) => RegExp.escape(value);
function fail(status, message) {
  throw Object.assign(new Error(message), { status, safe: true });
}

async function projectFor(user, projectId, ownerOnly = false, session = null) {
  const p = await Project.findOne({ _id: id.parse(projectId), members: user._id }).session(session);
  if (!p) fail(404, 'Project unavailable');
  if (ownerOnly && !p.createdBy.equals(user._id)) fail(403, 'Only the project owner can do that.');
  return p;
}

async function issueFor(user, issueId, ownerOnly, session) {
  const issue = await Issue.findById(id.parse(issueId)).session(session);
  if (!issue) fail(404, 'Issue unavailable');
  const project = await projectFor(user, String(issue.project), ownerOnly, session);
  return { issue, project };
}
module.exports = { id, name, text, search, escape, fail, projectFor, issueFor };
