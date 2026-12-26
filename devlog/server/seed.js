// Fixtures run only in a fresh, temporary database created by demo.js.
const { randomUUID } = require('node:crypto');
const User = require('./models/User');
const Project = require('./models/Project');
const Issue = require('./models/Issue');
const { nextNumber } = require('./services/db');

const people = [
  ['Alex Morgan', '1472099645785-5658abf4ff4e'],
  ['Maya Chen', '1534528741775-53994a69daeb'],
  ['Noah Kim', '1507003211169-0a1dd7228f2d'],
  ['Sofia Reed', '1494790108377-be9c29b29330'],
  ['Eli Lewis', '1500648767791-00dcc994a43e'],
  ['Amara Davis', '1531123897727-8f129e1688ce'],
  ['Leo Diaz', '1506794778202-cad84cf45f1d'],
];
const tasks = [
  ['backlog', 'Add dark mode to settings', 'Frontend', 'medium', 1, 3, 2],
  ['backlog', 'Optimize database queries for issue search', 'Backend', 'high', 2, 5, 1],
  ['backlog', 'Design empty states for projects', 'Design', 'low', 3, 8, 0],
  ['backlog', 'Document deployment steps', 'Docs', 'low', 4, 10, 1],
  ['backlog', 'Set up API rate limits', 'DevOps', 'medium', null, 12, 0],
  ['in-progress', 'Fix session timeout on refresh', 'Bug', 'high', 0, 1, 4],
  ['in-progress', 'Build reusable dropdown component', 'Frontend', 'medium', 3, 4, 2],
  ['in-progress', 'Implement Redis caching', 'Backend', 'high', 4, 6, 0],
  ['in-progress', 'Review mobile navigation', 'Design', 'low', 5, 9, 3],
  ['review', 'Redesign onboarding flow', 'Design', 'medium', 5, 2, 3],
  ['review', 'Add pagination to issues API', 'Backend', 'high', 0, 3, 1],
  ['review', 'Update component docs', 'Docs', 'low', 1, 5, 0],
  ['done', 'Set up CI/CD pipeline', 'DevOps', 'high', 2, -1, 2],
  ['done', 'Create team invite modal', 'Frontend', 'medium', 1, -3, 1],
  ['done', 'Fix sidebar layout on mobile', 'Bug', 'low', 0, -4, 3],
  ['done', 'Create project icons', 'Design', 'medium', 5, -5, 0],
  ['done', 'Write API integration tests', 'Backend', 'high', 4, -7, 1],
  ['done', 'Add keyboard shortcuts', 'Frontend', 'medium', 3, -8, 2],
];
const notes = [
  'I added the steps to reproduce this to our test plan.',
  'Let’s check the mobile layout before we close this.',
  'The latest build is ready for review.',
  'I’ll check the last edge case this afternoon.',
];

async function seed() {
  if (User.db.name !== 'devlog_demo' || (await User.exists({})))
    throw Error('Requires an empty demo database.');
  const users = await Promise.all(
    people.map(([name, photo]) =>
      User.create({
        name,
        avatar: '/avatars/' + photo + '.webp',
        email: name.split(' ')[0] + '@example.test',
        password: randomUUID(),
      })
    )
  );
  const createdBy = users[0]._id;
  const make = (name, icon, description, n) =>
    Project.create({ name, icon, description, createdBy, members: users.slice(0, n).map((u) => u._id) });
  const design = await make('Design System', 'pen', 'Shared colors, components, and guidelines.', 3);
  const mobile = await make('Mobile App', 'phone', 'DevLog for iOS and Android.', 4);
  const main = await make(
    'DevLog Platform',
    'layers',
    'Core product, infrastructure, and developer experience.',
    6
  );
  await User.db.collection('sequences').updateOne({ _id: 'DL' }, { $max: { counter: 111 } });
  const card = async (project, order, [status, title, label, priority, assigned, offset, comments]) => {
    const due = new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    const reporter = users[(order + 1) % project.members.length]._id;
    const detail = {
      Frontend:
        'Match the existing project controls. Check keyboard navigation, focus order, and a narrow screen before merging.',
      Bug: 'Reproduce with a fresh session and a second tab. Add a regression test and confirm the fix survives a reload.',
      Design:
        'Cover the first visit, loading, and recovery states. Review the layout at phone and desktop widths.',
      Backend:
        'Check permissions, query plans, and empty responses. Compare before and after timings with a large project.',
      DevOps: 'Verify the configuration in staging, then document the rollback steps for the team.',
      Docs: 'Include a complete example that a new contributor can run from a clean checkout.',
    };
    await Issue.create({
      issueId: await nextNumber(),
      project: project._id,
      order,
      title,
      label,
      status,
      description: detail[label],
      due,
      priority,
      reporter,
      assignee: users[assigned]?._id,
      comments: notes
        .slice(0, comments)
        .map((text, i) => ({ text, user: project.members[(i + order) % project.members.length] })),
    });
  };
  await card(design, 0, ['backlog', 'Audit focus rings', 'Design', 'medium', 1, 8, 0]);
  await card(mobile, 0, ['in-progress', 'Update the iOS launch screen', 'Frontend', 'medium', 0, 4, 1]);
  for (const task of tasks.slice().reverse()) {
    await card(main, tasks.filter((t) => t[0] === task[0]).indexOf(task), task);
  }
  return createdBy;
}
module.exports = seed;
