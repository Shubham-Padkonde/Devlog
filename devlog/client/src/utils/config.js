export const statuses = {
  backlog: 'Backlog',
  'in-progress': 'In progress',
  review: 'In review',
  done: 'Done',
};
export const priorities = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };
export const labels = ['Frontend', 'Backend', 'Design', 'Bug', 'Feature', 'DevOps', 'Docs', 'Research'];
export const pathFor = (p) => '/projects/' + p._id + '/board';
export const dateText = (value) =>
  value && new Date(value + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

export function canEdit(project, user) {
  const id = user?._id ?? user;
  return !!project?.members.some((m) => (m._id ?? m) === id) && !project.viewers?.includes(id);
}
