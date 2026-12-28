const { z } = require('zod');
const Project = require('../models/Project');
const Issue = require('../models/Issue');
const write = require('../services/write');
const { projectFor } = require('../services/access');
const { nextNumber } = require('../services/db');

// A private project with ordinary, editable issues. Never create users,
// fabricated comments, reviews or an alternative authentication path.
const cards = [
  ['backlog', 'Collect feedback on the route map', 'Design', 'medium'],
  ['in-progress', 'Show the next train on small screens', 'Frontend', 'high'],
  ['review', 'Check arrival times after midnight', 'Bug', 'high'],
  ['done', 'Document the timetable format', 'Docs', 'low'],
];

module.exports = async function sample(req, res) {
  z.strictObject({}).parse(req.body);
  const owner = req.user._id;
  const resource = await write(req, async (session) => {
    const [project] = await Project.create([{
      sample: true, name: 'Sample · Metro timetable', icon: 'phone',
      description: 'Fictional practice board. Only you can see it. Delete this project when finished.',
      createdBy: owner, members: [owner],
    }], { session });
    const events = [{ kind: 'project.created' }];
    for (const [status, title, label, priority] of cards) {
      const [issue] = await Issue.create([{
        project: project._id, issueId: await nextNumber(session), reporter: owner,
        status, title, label, priority, order: 0,
      }], { session });
      events.push({ kind: 'issue.created', issue: issue._id, status });
    }
    return { project, resource: project.id, events };
  });
  const project = await projectFor(req.user, resource, true);
  res.status(201).json(await project.populate('members', 'name avatar'));
};
