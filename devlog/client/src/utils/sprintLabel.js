// A short reference stays visible even if a narrow select truncates the name.
// Expand the suffix only when another sprint in the chooser would collide.
const key = sprint => sprint._id ?? sprint.sprint;
export function sprintLabel(sprint, sprints) {
  const id = key(sprint);
  const others = sprints.filter(other => other.name === sprint.name && key(other) !== id);
  if (!others.length) return sprint.name;
  let length = 6;
  while (length < id.length && others.some(other => key(other).endsWith(id.slice(-length)))) length++;
  const dates = sprint.startDate && sprint.endDate ? ' · ' + sprint.startDate + ' – ' + sprint.endDate : '';
  return '#' + id.slice(-length) + ' · ' + sprint.name + dates;
}
