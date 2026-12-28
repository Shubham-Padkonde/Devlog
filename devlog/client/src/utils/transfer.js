import { api } from './api';

export function canImport(projects, user) {
  const real = projects.filter((project) => !project.sample);
  return !real.length || real.some((project) => project.createdBy === user._id);
}

export async function upload(action, options, file) {
  // Keep the CSV bytes intact, including quoting, line endings and a possible BOM.
  const type = 'application/vnd.devlog.csv';
  const body = new Blob([JSON.stringify(options) + '\n', file], { type });
  return (await api.post('/imports/' + action, body, {
    headers: { 'Content-Type': type }, timeout: 60000,
  })).data;
}

export function saveFile(blob, filename) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

// Quoting handles CSV syntax. A leading apostrophe separately protects
// spreadsheet readers that interpret formula prefixes inside quoted cells.
function cell(value) {
  const text = String(value ?? '');
  const unsafe = /^[\s\p{C}]*[=+@'\-\t\r\n]/u.test(text.normalize('NFKC'));
  return '"' + (unsafe ? "'" : '') + text.replaceAll('"', '""') + '"';
}

export function downloadReport(rows, preview, absent = false) {
  const lines = [['Row', 'Jira key', 'Source ID', 'DevLog key', 'Result', 'Unresolved', 'Details']];
  for (const row of rows) {
    if (preview && row.outcome === 'ready' && !row.unresolved && !row.reasons.length) continue;
    lines.push([row.number, row.key, row.sourceId, row.issueId, row.outcome,
      row.unresolved ? 'Yes' : 'No', row.reasons.join(' · ')]);
  }
  const csv = lines.map((line) => line.map(cell).join(',')).join('\r\n');
  saveFile(new Blob(['\uFEFF', csv, '\r\n'], { type: 'text/csv;charset=utf-8' }),
    absent ? 'jira-missing.csv' : preview ? 'jira-exceptions.csv' : 'jira-receipt.csv');
}
