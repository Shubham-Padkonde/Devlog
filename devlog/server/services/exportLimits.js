const { Readable } = require('node:stream');
const { fail } = require('./access');
const { parseJira } = require('./jira');

// Count bytes of the actual encoded records, including CSV quoting and CRLF.
function addBytes(current, text) {
  const bytes = current + Buffer.byteLength(text);
  if (bytes > 64 * 1024 * 1024) fail(413, 'Project export exceeds 64 MiB.');
  return bytes;
}

// Exercise the same size, cell, mapping, discussion and graph rules as upload.
// The parser can accept a file but exclude a row or skip part of its contents.
async function csvWarning(file, totals) {
  try {
    const { rows, workflowWarning } = await parseJira(Readable.from([file]));
    if (workflowWarning) return workflowWarning;
    if (!rows.length) return 'This CSV contains only column headings.';
    if (rows.some(row => row.outcome !== 'ready')) {
      return 'Some issues would be rejected or excluded. Check field lengths and visibility.';
    }
    let comments = 0, links = 0;
    for (const { data } of rows) {
      comments += data.comments.length;
      links += data.blockedBy.length + Number(!!data.parent);
    }
    if (comments !== totals.comments || links !== totals.links) {
      return 'Some comments or issue links would be omitted.';
    }
    return '';
  } catch (error) {
    if (error.safe && error.status === 400) return error.message;
    throw error;
  }
}

module.exports = { addBytes, csvWarning };
