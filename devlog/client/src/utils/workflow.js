import { labels, statuses } from './config';

export const columns = (project) =>
  project?.workflow?.length
    ? project.workflow
    : Object.entries(statuses).map(([id, name]) => ({ id, name, category: id }));
export const labelsOf = (project) => (project?.labels?.length ? project.labels : labels);
export const tags = (issue) => (issue.labels?.length ? issue.labels : issue.label ? [issue.label] : []);
