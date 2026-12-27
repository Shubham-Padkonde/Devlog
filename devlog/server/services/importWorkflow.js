const { createHash } = require('node:crypto');

function importedLane(projectKey, name, category) {
  const digest = createHash('sha256')
    .update(JSON.stringify([projectKey, name.toLowerCase(), category])).digest('hex');
  return { id: 's-' + digest.slice(0, 24), name, category };
}

// Preserve every mapped Done column. Keep the extra lane in the preview so
// publication creates exactly the workflow the owner approved.
function withOpenLane(projectKey, workflow) {
  if (!workflow.length || workflow.some(lane => lane.category !== 'done')) return { workflow };
  if (workflow.length >= 12) return {
    workflow, workflowWarning: 'All 12 columns are complete. Merge two Done statuses under one name to leave room for open work.',
  };
  const names = new Set(workflow.map(lane => lane.name.toLowerCase()));
  let name = 'Backlog';
  for (let n = 2; names.has(name.toLowerCase()); n++) name = 'Backlog ' + n;
  return { workflow: [importedLane(projectKey, name, 'backlog'), ...workflow], addedBacklog: name };
}

module.exports = { importedLane, withOpenLane };
