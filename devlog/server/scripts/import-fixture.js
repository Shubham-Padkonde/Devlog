// Generated data is entirely fictional. The final six rows exercise exceptions.
function fixture(total, key = 'NOV') {
  const header = [
    'Issue key', 'Issue id', 'Summary', 'Description', 'Status', 'Issue Type', 'Priority',
    'Labels', 'Labels', 'Parent', 'Is blocked by', 'Assignee', 'Reporter', 'Created', 'Resolved',
    'Comment', 'Comment', 'Attachment', 'Security level',
  ];
  const data = [header];
  for (let i = 1; i <= total; i++) {
    const done = i % 5 === 0;
    const row = [
      key + '-' + i, '' + (90000 + i), 'Catalog task ' + i, 'Two lines, with "quotes"\nनमस्ते ' + i,
      done ? 'Done' : 'In Progress', i === 1 ? 'Epic' : 'Task', 'High',
      'catalog', 'qa', i === 2 ? key + '-1' : '', i === 3 ? key + '-2' : '', i === 1 ? 'Unknown' : '', i === 1 ? 'Alex' : '',
      '2020-04-11', done ? '2020-04-13' : '', i % 10 ? '' : 'First reply', i % 10 ? '' : 'Second reply',
      i === 4 ? 'https://attachments.example.test/file' : '', '',
    ];
    if (i === total - 5) row[9] = key + '-999999';
    if (i === total - 4) row[10] = key + '-' + (i + 1);
    if (i === total - 3) row[10] = key + '-' + (i - 1);
    if (i === total - 2) row[18] = 'Restricted';
    if (i === total) row[0] = key + '-' + (i - 1);
    data.push(row);
  }
  return data.map(row => row.map(value => '"' + value.replaceAll('"', '""') + '"').join(',')).join('\r\n');
}

function send(api, action, options, csv) {
  return api.post('/api/imports/' + action)
    .set('Content-Type', 'application/vnd.devlog.csv')
    .send(Buffer.from(JSON.stringify(options) + '\n' + csv));
}
module.exports = { fixture, send };
