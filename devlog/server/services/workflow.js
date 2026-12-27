const { z } = require('zod');
const { fail } = require('./access');
const categories = ['backlog', 'in-progress', 'review', 'done'];
const template = ['Backlog', 'In progress', 'In review', 'Done'].map((name, i) => ({
  name,
  id: categories[i],
  category: categories[i],
}));
const statusKey = z.union([z.enum(categories), z.string().regex(/^s-[0-9a-f]{24}$/)]);
const defaults = ['Frontend', 'Backend', 'Design', 'Bug', 'Feature', 'DevOps', 'Docs', 'Research'];
const columns = (project) => (project.workflow?.length ? project.workflow : template);
const labelsOf = (project) => (project.labels?.length ? project.labels : defaults);
function column(project, key) {
  const found = columns(project).find((c) => c.id === key);
  if (!found) fail(400, 'Choose an active status in this project.');
  return found;
}
function normalizeLabels(project, input) {
  if (input.labels && input.label !== undefined) fail(400, 'Supply a single label or a label list.');
  if (input.label !== undefined) input.labels = input.label ? [input.label] : [];
  if (input.labels) {
    if (
      new Set(input.labels).size !== input.labels.length ||
      input.labels.some((l) => !labelsOf(project).includes(l))
    )
      fail(400, 'Select unique project labels.');
    input.label = input.labels[0] || '';
  }
}
module.exports = { columns, column, categories, statusKey, defaults, labelsOf, normalizeLabels };
