const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createReadStream } = require('node:fs');
const { join } = require('node:path');
const { Readable } = require('node:stream');
const { parseJira } = require('../services/jira');

const parse = (csv, options) => parseJira(Readable.from([Buffer.from(csv)]), options);
const refused = (pattern) => (error) => error.status === 400 && error.safe && pattern.test(error.message);
const sample = () => createReadStream(join(__dirname, '../samples/jira.csv'), { highWaterMark: 7 });
const quote = (s) => '"' + s.replaceAll('"', '""') + '"';

test('sample is reproducible, counts all rows, resolves forward IDs and retains historical text', async () => {
  const preview = await parseJira(sample());
  assert.deepEqual(preview, await parseJira(sample()));
  assert.equal(preview.projectKey, 'ORBIT');
  const { rows } = preview;
  assert.deepEqual(rows.map((r) => r.number), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(rows.map((r) => r.outcome), [...Array(6).fill('ready'), 'excluded', 'rejected']);
  assert.match(rows[1].data.description, /नमस्ते.*\nCheck commas/);
  assert.equal(rows[1].data.parent, 'ORBIT-1');
  assert.equal(rows[1].sourceId, 'id:10002');
  assert.equal(rows[1].data.reporter, 'unmapped');
  assert.equal(rows[1].data.sourceReporter, 'Priya');
  assert.deepEqual(rows[1].data.labels, ['catalog', 'i18n']);
  assert.equal(rows[1].data.created, '2026-01-10T14:30:00.000Z');
  assert.deepEqual(rows[1].data.comments.map((c) => c.author), ['Priya', 'Alex']);
  assert.equal(rows[1].data.comments[1].date, '2026-01-12T16:30:00.000Z');
  assert.deepEqual(rows[2].data.blockedBy, ['ORBIT-2']);
  assert.equal(rows[3].data.created, '2026-01-13T03:50:00.000Z');
  assert.deepEqual(rows[5].data.blockedBy, []);
  assert.match(rows[4].reasons.join(), /Attachment/);
  assert.doesNotMatch(JSON.stringify(preview), /files\.example\.test|Restricted fictional row|Internal team/);
  for (const lane of preview.workflow) assert.match(lane.id, /^s-[0-9a-f]{24}$/);
  const remapped = await parseJira(sample(), {
    people: [{ source: 'Priya', target: 'me' }], statuses: preview.statuses,
    types: preview.types, priorities: preview.priorities, columns: preview.columns,
  });
  assert.deepEqual(remapped.workflow, preview.workflow);
  assert.equal(remapped.rows[1].data.reporter, 'me');
  assert.equal(remapped.rows[1].data.assignee, 'unmapped');
});

test('one-byte UTF-8 chunks survive BOM, CRLF, multiline, escaped quotes and Atlassian work item headings', async () => {
  const text = '\uFEFFWork item key,Work item ID,Summary,Work Type,Parent,Comment,Due date,Created\r\n' +
    'shop-4,42,"Fix ""पन""\r\nnext, ★",Bug,501,17/Aug/25 12:01 AM;K;one; two,2026-01-03,2025-08-16 11:02:59+0200\r\n' +
    'SHOP-5,501,Fix,Story,,plain text,31/Jan/26,2026-02-29';
  const result = await parseJira(Readable.from([...Buffer.from(text)].map((b) => Buffer.from([b]))));
  assert.deepEqual(result.rows.map((r) => r.outcome), ['ready', 'ready']);
  const [a, b] = result.rows.map((r) => r.data);
  assert.equal(a.title, 'Fix "पन"\r\nnext, ★');
  assert.equal(a.parent, 'SHOP-5');
  assert.equal(a.type, 'Bug');
  assert.equal(a.created, '2025-08-16T09:02:59.000Z');
  assert.deepEqual(a.comments, [{ date: '2025-08-17T00:01:00.000Z', author: 'K', text: 'one; two' }]);
  assert.equal(b.due, '2026-01-31');
  assert.equal(b.created, '');
  assert.equal(result.rows[1].unresolved, true);
  assert.deepEqual(b.comments, [{ text: 'plain text', author: '', date: '' }]);
});

test('custom headings can be previewed without mapping, then values explicitly remapped and merged', async () => {
  const header = 'Ticket,Title here,Kind,Stage,Rank,User';
  assert.deepEqual((await parse(header)).rows, []);
  const csv = header + '\nA-1,Ship,Improvement,Staging,P0,Riya\nA-2,Test,Task,Waiting,P0,Riya';
  const first = await parse(csv);
  assert.equal(first.projectKey, '');
  assert.equal(first.rows[0].outcome, 'rejected');
  const columns = ['key', 'title', 'type', 'status', 'priority', 'assignee'];
  const checked = await parse(csv, { columns });
  assert.equal(checked.rows[0].unresolved, true);
  assert.equal(checked.rows[0].sourceId, 'key:A-1');
  assert.equal(checked.rows[0].data.type, 'Task');
  const mapped = await parse(csv, {
    columns, types: [{ source: 'Improvement', target: 'Story' }],
    priorities: [{ source: 'P0', target: 'critical' }],
    people: [{ source: 'Riya', target: 'me' }],
    statuses: checked.statuses.map(({ source }) => ({ source, name: 'Pending', category: 'review' })),
  });
  assert.equal(mapped.workflow.length, 1);
  assert.equal(mapped.rows[0].data.status, mapped.rows[1].data.status);
  assert.equal(mapped.rows[0].data.type, 'Story');
  assert.equal(mapped.rows[0].data.priority, 'critical');
  assert.equal(mapped.rows[0].unresolved, false);
  await assert.rejects(parse(csv, { columns, people: [{ source: 'Riya', target: 'fake-id' }] }), refused(/mapping/));
  await assert.rejects(parse(csv, { columns: ['title'] }), refused(/heading/));
  await assert.rejects(parse(csv, { columns: Array(6).fill('title') }), refused(/only once/));
});

test('security and unsupported metadata cannot be remapped, and excluded data never enters preview or links', async () => {
  const text = [
    'Issue key,Summary,Comment,Comment visibility,Attachment,Parent,Assignee,Custom field (Cost),Sprint,API token',
    'A-1,SECRET_A,SECRET_B,Team,,,SECRET_C,,,',
    'A-2,SECRET_D,role:admins,,,,,,,',
    'A-3,Public,General,Everyone,https://example.test/private,A-1,,SECRET_E,SECRET_F,SECRET_G',
  ].join('\n');
  const first = await parse(text);
  assert.deepEqual(first.rows.map((r) => r.outcome), ['excluded', 'excluded', 'ready']);
  assert.doesNotMatch(JSON.stringify(first), /SECRET|admins|example\.test/);
  assert.equal(first.rows[2].data.parent, '');
  assert.equal(first.rows[2].unresolved, true);
  assert.match(first.rows[2].reasons.join(), /Sprint/);
  for (const position of [3, 4, 8, 9]) {
    const columns = first.columns.slice();
    columns[position] = 'description';
    await assert.rejects(parse(text, { columns }), refused(/Protected/));
  }
  const columns = first.columns.slice();
  columns[2] = 'description';
  assert.equal((await parse(text, { columns })).rows[1].outcome, 'excluded');
});

test('duplicate identifiers, invalid widths and quotes are rejected without losing adjacent records', async () => {
  const csv = [
    'Issue key,Issue ID,Summary', 'A-1,1,First', 'a-1,2,Duplicate', 'A-3,4,Conflict', 'A-4,4,Duplicate',
    'A-5,5,Wrong,width', 'A-6,6,bad"quote', 'A-7,7,Valid', 'A-8,8,""','A-9,9,' + 'x'.repeat(201),
  ].join('\n');
  const { rows } = await parse(csv);
  assert.equal(rows.length, 9);
  assert.deepEqual(rows.filter((r) => r.outcome === 'ready').map((r) => r.key), ['A-7']);
  for (const r of rows.filter((r) => r.outcome === 'rejected')) {
    assert.equal(r.sourceId, '');
    assert.ok(!r.data && r.reasons.length);
  }
  await assert.rejects(parse('Key,Summary\nAAA-1,One\nBBB-1,Two'), refused(/one Jira project/));
});

test('both dependency directions, missing targets, self-links and cycles are reconciled before publishing', async () => {
  const { rows } = await parse([
    'Issue key,Summary,Parent,Outward issue link (Blocks),Inward issue link (Blocks)',
    'X-1,A,X-2,X-2,X-3', 'X-2,B,X-1,X-3,X-1', 'X-3,C,X-3,X-99,', 'X-4,D,,X-5,',
    'X-5,E,,,X-4',
  ].join('\n'));
  assert.equal(rows.filter((r) => r.data.parent).length, 1);
  assert.equal(rows.slice(0, 3).flatMap((r) => r.data.blockedBy).length, 2);
  assert(rows.slice(0, 3).every((r) => r.unresolved));
  assert.deepEqual(rows[4].data.blockedBy, ['X-4']);
});

test('only marked exports reverse spreadsheet escaping and preserve structured comment metadata', async () => {
  const note = { text: 'Example; words', author: 'Alex; B', date: '2026-04-22T17:25:00Z' };
  const csv = 'DevLog CSV,Issue key,Summary,Comment,Labels,Original key\n' +
    "1,DL-123,'=1+1," + quote(JSON.stringify(note)) + ",'＋Tax,OLD-4";
  const { rows } = await parse(csv);
  assert.equal(rows[0].data.title, '=1+1');
  assert.deepEqual(rows[0].data.labels, ['＋Tax']);
  assert.equal(rows[0].data.comments[0].author, 'Alex; B');
  assert.equal((await parse("Issue key,Summary\nA-1,'=1+1")).rows[0].data.title, "'=1+1");
});

test('size, encoding, column, relationship and comment limits fail closed', async () => {
  await assert.rejects(parse(''), refused(/header/));
  await assert.rejects(parseJira(Readable.from(['text'])), refused(/byte stream/));
  await assert.rejects(parse(Buffer.from([0xc3, 0x28])), refused(/UTF-8/));
  await assert.rejects(parse('abc\0def'), refused(/null bytes/));
  await assert.rejects(parse('Key\n"bad'), refused(/unclosed/));
  await assert.rejects(parse(Buffer.alloc(8 * 1024 * 1024 + 1)), refused(/8 MiB/));
  await assert.rejects(parse('Key\n' + 'x'.repeat(16385)), refused(/16,384/));
  await assert.rejects(parse(Array(129).fill('Label').join(',')), refused(/128/));
  await assert.rejects(parse('Key,Summary,Blocks\nA-1,Many,' + 'B-2 '.repeat(101)), refused(/100 links/));
  await assert.rejects(parse('Key,Summary' + ',Comment'.repeat(101) + '\nA-1,Many' + ',note'.repeat(101)),
    refused(/100 comments/));
});

test('a 10,000-row chain is stack-safe, with a hard cap at the next row', async () => {
  const input = ['Key,Summary,Parent'];
  for (let i = 1; i <= 10000; i++) input.push('A-' + i + ',Test,A-' + (i === 10000 ? 1 : i + 1));
  const { rows } = await parse(input.join('\r\n'));
  assert.equal(rows.length, 10000);
  assert.equal(rows.at(-1).data.parent, '');
  assert.match(rows.at(-1).reasons.join(), /Cyclic/);
  await assert.rejects(parse(input.join('\n') + '\nA-10001,Limit,'), refused(/10,000/));
});

test('stalled streams time out even if the source never produces another chunk', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  async function* stalled() {
    yield Buffer.from('Issue key,Summary');
    await new Promise(() => {});
  }
  const pending = assert.rejects(parseJira(stalled()), refused(/15 seconds/));
  t.mock.timers.tick(15001);
  await pending;
});

test('people map by source account ID across both roles even when display names coincide or change', async () => {
  const csv = [
    'Issue key,Summary,Assignee,Assignee ID,Reporter,Reporter ID',
    'A-1,One,Alex Singh,7120:x,Alex Singh,7120:y',
    'A-2,Two,Alex Singh,7120:y,Alex S,7120:x',
    'A-3,Three,Alex Singh,,,7120:z',
  ].join('\n');
  const preview = await parse(csv);
  assert.deepEqual(preview.columns.slice(2), ['assignee', 'assigneeId', 'reporter', 'reporterId']);
  assert.deepEqual(preview.people, [
    { source: 'Alex Singh', accountId: '7120:x', target: 'unmapped' },
    { source: 'Alex Singh', accountId: '7120:y', target: 'unmapped' },
    { source: '7120:z', accountId: '7120:z', target: 'unmapped' },
  ]);
  const people = preview.people.map((person) => person.accountId === '7120:x' ? { ...person, target: 'me' } : person);
  const { rows } = await parse(csv, { people });
  assert.deepEqual(rows.map(({ data }) => [data.assignee, data.reporter]), [
    ['me', 'unmapped'], ['unmapped', 'me'], ['unmapped', 'unmapped'],
  ]);
  assert.equal(rows[0].data.sourceAssigneeId, '7120:x');
  assert.equal(rows[0].data.sourceReporterId, '7120:y');
  assert.equal(rows[1].data.sourceReporter, 'Alex S');
  assert.match(rows[2].reasons.join(), /missing account ID/i);
  const byName = await parse(csv, { people: [{ source: 'Alex Singh', target: 'me' }] });
  assert.ok(byName.rows.every(r => r.data.assignee === 'unmapped' && r.data.reporter === 'unmapped'));
  await assert.rejects(parse(csv, { people: [...people, { ...people[0], source: 'Alex S' }] }), refused(/only once/));
});

test('IDs stay opaque, inaccessible people stay excluded and name-only mappings require an explicit choice', async () => {
  const csv = [
    'Issue key,Summary,Assignee,Assignee account ID,Reporter,Reporter Account Id,Visibility',
    'A-1,One,Alex Singh,X,Alex Singh,x,',
    'A-2,Two,Alex Singh,,Priya,,',
    'A-3,Secret,Private,hidden,Private,hidden,Restricted',
    'A-4,Four,Alex,' + 'i'.repeat(161) + ',,,',
  ].join('\n');
  const plan = await parse(csv, { people: [{ source: 'Alex Singh', accountId: 'X', target: 'me' }] });
  assert.equal(plan.rows[0].data.assignee, 'me');
  assert.equal(plan.rows[0].data.reporter, 'unmapped');
  assert.equal(plan.rows[1].data.reporter, 'unmapped');
  assert.equal(plan.rows[2].outcome, 'excluded');
  assert.equal(plan.rows[3].outcome, 'rejected');
  assert.doesNotMatch(JSON.stringify(plan), /hidden|Private/);
});

test('DevLog mixed exports use transfer keys to link rows and preserve historical aliases independently', async () => {
  const csv = [
    'DevLog CSV,Issue key,Issue id,Original key,Summary,Parent,Is blocked by',
    '1,DL-9,DL-9,SUP-11,One,DL-10,DL-11',
    '1,DL-10,DL-10,,Native,,',
    '1,DL-11,DL-11,DL-10,Three,,',
    '1,DL-12,DL-12,,Foreign,SUP-11,',
    '1,DL-13,DL-13,not a ticket,Invalid,,',
    '0,DL-14,DL-14,SUP-13,Unmarked,,',
  ].join('\n');
  const { rows, projectKey } = await parse(csv);
  assert.equal(projectKey, 'DL');
  assert.equal(rows[0].sourceId, 'id:DL-9');
  assert.equal(rows[0].key, 'DL-9');
  assert.equal(rows[0].data.originalKey, 'SUP-11');
  assert.equal(rows[0].data.parent, 'DL-10');
  assert.equal(rows[1].data.originalKey, '');
  assert.deepEqual(rows[0].data.blockedBy, ['DL-11']);
  assert.equal(rows[2].data.originalKey, 'DL-10');
  assert.equal(rows[3].data.parent, '');
  assert.equal(rows[3].unresolved, true);
  assert.equal(rows[4].outcome, 'rejected');
  assert.equal(rows[5].data.originalKey, undefined);
});
