const { importedLane, withOpenLane } = require('./importWorkflow');
const { z } = require('zod');
const { fail } = require('./access');
const { categories } = require('./workflow');

const maxMs = 15000;
const invalid = (message) => fail(400, message);

// Decode across byte boundaries, including a split BOM or UTF-8 sequence.
// Hold only the current raw record. Quoted line breaks stay part of the cell.
async function readCsv(stream, receive, checkTime) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const boundary = /[,\r\n"\0]/g;
  let bytes = 0, records = 0, cells = [], value = '';
  let quoted = false, closed = false, bad = false, skipLF = false;
  function cell() {
    if (cells.length === 128) invalid('Use at most 128 CSV columns.');
    cells.push(value);
    value = '';
    closed = false;
  }
  function record() {
    if (!cells.length && !value && !closed && !bad) return;
    cell();
    if (records > 10000) invalid('Use at most 10,000 data rows.');
    if (records % 128 === 0) checkTime();
    receive(cells, records++, bad);
    cells = [];
    bad = false;
  }
  function consume(chunk) {
    let text;
    try {
      text = chunk ? decoder.decode(chunk, { stream: true }) : decoder.decode();
    } catch {
      invalid('Upload a UTF-8 CSV file.');
    }
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '\0') invalid('CSV cannot contain null bytes.');
      if (skipLF) {
        skipLF = false;
        if (c === '\n') continue;
      }
      if (c !== '"' && c !== ',' && c !== '\r' && c !== '\n') {
        // Slice runs of ordinary text instead of allocating a string per character.
        boundary.lastIndex = i + 1;
        const end = boundary.exec(text)?.index ?? text.length;
        if (closed) bad = true;
        closed = false;
        value += text.slice(i, end);
        i = end - 1;
      } else if (quoted) {
        if (c === '"') { quoted = false; closed = true; }
        else value += c;
      } else if (c === ',') cell();
      else if (c === '\n' || c === '\r') {
        record();
        skipLF = c === '\r';
      } else if (c === '"' && closed) {
        value += '"';
        quoted = true;
        closed = false;
      } else if (c === '"' && !value) quoted = true;
      else bad = true; // a quote in an unquoted value
      if (value.length > 16384) invalid('Each CSV cell must fit within 16,384 characters.');
    }
  }
  if (!stream?.[Symbol.asyncIterator]) invalid('Upload a CSV byte stream.');
  for await (const chunk of stream) {
    checkTime();
    if (!(chunk instanceof Uint8Array)) invalid('Upload a CSV byte stream.');
    bytes += chunk.byteLength;
    if (bytes > 8 * 1024 * 1024) invalid('CSV exceeds 8 MiB.');
    consume(chunk);
  }
  consume();
  if (quoted) invalid('An unclosed quote prevents identifying CSV rows.');
  record();
  if (!records) invalid('Include a header row.');
}

const titles = {
  key: 'Issue key', id: 'Issue ID', title: 'Summary', description: 'Description',
  status: 'Status', priority: 'Priority', type: 'Issue type', label: 'Label',
  assignee: 'Assignee', assigneeId: 'Assignee ID', reporter: 'Reporter', reporterId: 'Reporter ID',
  parent: 'Parent', blockedBy: 'Is blocked by',
  blocks: 'Blocks', comment: 'Comment', created: 'Created', updated: 'Updated',
  resolved: 'Resolved', due: 'Due date', ignore: 'Skip',
};
const fields = Object.entries(titles).map(([id, name]) => ({ id, name }));
const names = new Map(fields.map(({ id, name }) => [name.toLowerCase(), id]));
for (const [id, aliases] of Object.entries({
  key: ['work item key', 'key'], id: ['work item id', 'id'], title: ['title'],
  type: ['work type', 'work item type', 'type'], label: ['labels'],
  assigneeId: ['assignee account id', 'assignee accountid'], reporterId: ['reporter account id', 'reporter accountid'],
  parent: ['parent id', 'parent key', 'parent issue key', 'epic link'],
  blockedBy: ['blocked by', 'blockedby', 'inward issue link blocks', 'inward issue link is blocked by'],
  blocks: ['outward issue link blocks'], comment: ['comments'],
  created: ['created date', 'date created'], updated: ['updated date', 'date updated'],
  resolved: ['resolution date', 'resolved date'], due: ['due', 'duedate'],
})) for (const alias of aliases) names.set(alias, id);
const repeatable = new Set(['ignore', 'label', 'comment', 'blocks', 'blockedBy']);
const normalized = (s) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const keyPattern = /^([A-Z][A-Z0-9_]{0,31})-[0-9]{1,20}$/;
const idPattern = /^[a-zA-Z0-9_.-]{1,64}$/;
const typeOptions = ['Task', 'Story', 'Bug', 'Epic'];
const priorityOptions = ['low', 'medium', 'high', 'critical'];
const source = z.string().trim().min(1).max(160);
const target = (choices) => z.strictObject({ source, target: z.enum(choices) });
const optionsSchema = z.strictObject({
  columns: z.array(z.enum(Object.keys(titles))).max(128).optional(),
  statuses: z.array(z.strictObject({
    source, name: z.string().trim().min(1).max(40), category: z.enum(categories),
  })).max(100).optional(),
  types: z.array(target(typeOptions)).max(100).optional(),
  priorities: z.array(target(priorityOptions)).max(100).optional(),
  people: z.array(target(['me', 'unmapped']).extend({ accountId: source.optional() })).max(500).optional(),
});

// Only a marked DevLog export may set these reserved values. A Jira custom
// heading with the same spelling is still an ordinary unmapped field.
const portable = new Map([
  ['status category', 'category'], ['story points', 'points'],
  ['effort hours', 'hours'], ['backlog order', 'planOrder'],
]);
function layout(headers, requested) {
  if (headers.some((s) => s.length > 160)) invalid('Keep column headings within 160 characters.');
  if (requested && requested.length !== headers.length) invalid('Map each CSV heading once.');
  const seen = new Set();
  const headings = headers.map(normalized);
  const devlog = headings.includes('devlog csv');
  if (devlog && headings.filter(name => name === 'devlog csv').length !== 1)
    invalid('Keep only one DevLog CSV marker.');
  if (devlog && headings.filter(name => name === 'original key').length > 1)
    invalid('Keep only one Original key column.');
  return headings.map((name, i) => {
    const original = names.get(name);
    const restricted = /securit|visibil|visible|restrict|confidential|private|internal|permission|sensitive|\b(groups?|roles?|audience|acl)\b/.test(name);
    const secret = /password|secret|token|credential|authorization|api key/.test(name);
    const marker = name === 'devlog csv';
    const alias = devlog && name === 'original key';
    const metadata = devlog && portable.get(name);
    if (metadata && headings.indexOf(name) !== i) invalid('Duplicate DevLog planning column.');
    const reference = devlog && ['release', 'release id', 'sprint', 'sprint id'].includes(name);
    const skipped = reference ? 'Sprint and release references are for inspection only.'
      : /attachment/.test(name) ? 'Attachments skipped.'
      : /sprint|history/.test(name) ? 'Sprint or history skipped.'
      : /custom field|customfield/.test(name) ? 'Custom field skipped.'
      : 'Unmapped field skipped.';
    const locked = restricted || secret || marker || alias || !!metadata || reference || /attachment|sprint|history/.test(name);
    let field = requested?.[i] ?? (locked ? 'ignore' : original || 'ignore');
    if (locked && field !== 'ignore') invalid('Protected or unsupported columns cannot be mapped.');
    if (!repeatable.has(field) && seen.has(field)) {
      if (requested) invalid('Map each single-value field only once.');
      field = 'ignore';
    }
    seen.add(field);
    return { field, locked, restricted, secret, marker, alias, metadata, reference, skipped, original };
  });
}

function warn(row, reason, unresolved = true) {
  if (unresolved) row.unresolved = true;
  if (row.reasons.length < 16 && !row.reasons.includes(reason)) row.reasons.push(reason);
}
function reject(row, reason) {
  row.outcome = 'rejected';
  row.unresolved = false;
  row.sourceId = '';
  warn(row, reason, false);
}

// Visibility is decided from the original headers and values before mapping.
// A user cannot move a restricted comment to Description or skip its flag.
function stage(cells, number, bad, schema) {
  const row = { number, key: '', sourceId: '', outcome: 'ready', reasons: [], unresolved: false };
  if (bad || cells.length !== schema.length) {
    reject(row, bad ? 'Invalid quoting.' : 'Column count differs from the header.');
    return { row };
  }
  const version = cells[schema.findIndex(s => s.marker)];
  const marked = version === '1' || version === '2';
  const values = Object.create(null);
  for (let i = 0; i < cells.length; i++) {
    const { field, original, restricted, secret, marker, alias, metadata, skipped } = schema[i];
    let value = cells[i];
    if (marked && /^'[\s\p{Cc}\p{Cf}]*[=+@'\-\t\r\n＝＋－＠]/u.test(value)) value = value.slice(1);
    value = value.trim();
    if (marked && metadata) {
      if (value) values[metadata] = value;
      continue;
    }
    if (marked && alias) {
      // A blank alias identifies a native card. Parent and blocker references
      // always use the file's Issue key, even when an alias matches another row.
      values.originalKey = value.toUpperCase();
      continue;
    }
    if (!value || marker) continue;
    const privateComment = (original === 'comment' || field === 'comment') &&
      /(?:visibility|restricted(?: to)?|group|role|private|internal)["']?\s*[:=]|\[(?:private|internal|restricted)\]/i.test(value);
    if ((restricted && !/^(public|everyone|all users|unrestricted)$/i.test(value)) || privateComment) {
      row.outcome = 'excluded';
      row.reasons = ['Restricted or uncertain visibility. Review the source permissions.'];
      return { row };
    }
    if (field === 'ignore') warn(row, secret ? 'Sensitive field skipped.' : skipped, false);
    else if (repeatable.has(field)) (values[field] ??= []).push(value);
    else values[field] = value;
  }
  const key = values.key?.toUpperCase();
  if (!key || !keyPattern.test(key)) reject(row, 'Map a valid Jira issue key.');
  else {
    row.key = key;
    if (values.id && !idPattern.test(values.id)) reject(row, 'Invalid source issue ID.');
    else row.sourceId = values.id ? 'id:' + values.id : 'key:' + key;
  }
  if ((version === '2' || values.category) && (!values.status || !categories.includes(values.category)))
    reject(row, 'A DevLog status and valid reporting category are required.');
  for (const [field, max] of [['points', 1000], ['hours', 10000]]) {
    if (values[field] === undefined) continue;
    if (!/^\d+(?:\.\d{1,2})?$/.test(values[field]) || Number(values[field]) > max)
      reject(row, 'Invalid story points or effort hours.');
    else values[field] = Number(values[field]);
  }
  if (values.planOrder !== undefined) {
    const order = Number(values.planOrder);
    if (!/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(values.planOrder) || !(Math.abs(order) <= Number.MAX_SAFE_INTEGER))
      reject(row, 'Invalid backlog order.');
    else values.planOrder = order;
  }
  if (values.originalKey && !keyPattern.test(values.originalKey)) reject(row, 'Invalid original issue key.');
  if (!values.title || values.title.length > 200) reject(row, 'Summary must contain 1–200 characters.');
  if (values.description?.length > 6000) reject(row, 'Description exceeds 6,000 characters.');
  if (values.label?.some((s) => s.length > 30)) reject(row, 'Labels cannot exceed 30 characters.');
  if (['status', 'type', 'priority', 'assignee', 'reporter', 'assigneeId', 'reporterId'].some((key) => values[key]?.length > 160)) {
    reject(row, 'A mapping value exceeds 160 characters.');
  }
  return { row, values, marked };
}

const isoDay = z.iso.date();
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Date.parse guesses month/day order and local timezones. Only accept explicit
// formats and treat a missing timezone as UTC, preserving a due date's local day.
function parseDate(value, dateOnly = false) {
  if (!value) return '';
  const match = /^(?:(\d{4})-(\d\d)-(\d\d)|(\d{1,2})[\s/-]([a-z]{3}|\d{1,2})[\s/-](\d\d|\d{4}))(?:[T ](\d{1,2}):(\d\d)(?::(\d\d)(?:\.(\d{1,9}))?)?(?: ?([ap]m))?(?: ?(Z|[+-]\d\d:?\d\d))?)?$/i.exec(value);
  if (!match) return null;
  const [, year, month, day, d, m, y, h, min, sec, fraction, ampm, zone] = match;
  const yyyy = year || (y.length === 2 ? (+y < 70 ? '20' : '19') + y : y);
  const mm = month || (Number(m) || months.indexOf(m.toLowerCase()) + 1);
  const local = [yyyy, String(mm).padStart(2, '0'), (day || d).padStart(2, '0')].join('-');
  if (!isoDay.safeParse(local).success) return null;
  let hour = Number(h || 0);
  if (ampm) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (ampm.toLowerCase() === 'pm' ? 12 : 0);
  }
  if (hour > 23) return null;
  const stamp = local + 'T' + String(hour).padStart(2, '0') + ':' + (min || '00') + ':' + (sec || '00') +
    '.' + (fraction || '').padEnd(3, '0').slice(0, 3) + (zone || 'Z');
  const date = new Date(stamp);
  if (Number.isNaN(date.getTime())) return null;
  return dateOnly ? local : date.toISOString();
}

function comments(row, values, marked) {
  const result = [];
  for (const value of values || []) {
    let text = value, author = '', date = '';
    const parts = /^([^;]{0,80});([^;]*);([\s\S]*)$/.exec(value);
    if (marked && value.startsWith('{')) {
      let item;
      try { item = JSON.parse(value); } catch { /* report a skipped comment below */ }
      if (!item || typeof item.text !== 'string' || typeof item.author !== 'string' ||
          typeof item.date !== 'string' || Object.keys(item).length !== 3) {
        warn(row, 'An invalid exported comment was skipped.');
        continue;
      }
      ({ text, author, date } = item);
    } else if (parts && (!parts[1] || /^\d{1,4}[\s/-]/.test(parts[1]))) {
      [, date, author, text] = parts;
    }
    if (!text.trim() || text.length > 6000 || author.length > 160) {
      warn(row, 'An empty or oversized comment was skipped.');
      continue;
    }
    const time = parseDate(date.trim());
    if (time === null) warn(row, 'Invalid comment date omitted.');
    result.push({ text: text.trim(), author: author.trim(), date: time || '' });
  }
  return result;
}

const typeMap = new Map(typeOptions.map((name) => [name.toLowerCase(), name]));
const priorityMap = new Map([
  ['blocker', 'critical'], ['highest', 'critical'], ['critical', 'critical'],
  ['high', 'high'], ['major', 'high'], ['medium', 'medium'], ['normal', 'medium'],
  ['minor', 'low'], ['low', 'low'], ['lowest', 'low'], ['trivial', 'low'],
]);
const categoryMap = new Map([
  ['backlog', 'backlog'], ['to do', 'backlog'], ['todo', 'backlog'], ['open', 'backlog'],
  ['in progress', 'in-progress'], ['doing', 'in-progress'], ['review', 'review'],
  ['in review', 'review'], ['code review', 'review'], ['done', 'done'],
  ['closed', 'done'], ['resolved', 'done'], ['complete', 'done'], ['completed', 'done'],
]);
// The ID is opaque and case-sensitive. Prefix the two namespaces so that a
// display name cannot accidentally select an ID-backed mapping or vice versa.
const personKey = (name, id) => id ? 'id:' + id : 'name:' + name;
function mappings(options, projectKey, identifiedNames) {
  const supplied = {}, used = {};
  for (const field of ['statuses', 'people', 'priorities', 'types']) {
    const values = options[field] || [];
    supplied[field] = new Map(values.map((entry) => [
      field === 'people' ? personKey(entry.source, entry.accountId) : entry.source, entry,
    ]));
    if (supplied[field].size !== values.length) invalid('Map each source value only once.');
    used[field] = new Map();
  }
  function remember(field, value, fallback) {
    const entry = supplied[field].get(value) || { source: value, ...fallback };
    used[field].set(value, entry);
    if (used[field].size > 100) invalid('Too many distinct mapping values.');
    return entry;
  }
  function person(name, accountId, row) {
    if (!name && !accountId) return 'unmapped';
    if (!accountId && identifiedNames.has(normalized(name))) {
      warn(row, 'Missing account ID for a matching display name. Kept unmapped.');
      return 'unmapped';
    }
    const key = personKey(name, accountId);
    const target = supplied.people.get(key)?.target ?? 'unmapped';
    // Only trust the label in this upload. A changed name still resolves to
    // the same source account across the Assignee and Reporter columns.
    if (!used.people.has(key)) {
      used.people.set(key, { source: name || accountId, ...(accountId && { accountId }), target });
      if (used.people.size > 500) invalid('Too many distinct mapping values.');
    }
    if (target === 'unmapped') warn(row, 'An unmapped person is retained as historical text.');
    return target;
  }
  function choice(field, lookup, value, fallback, row) {
    if (!value) return fallback;
    const known = lookup.get(normalized(value));
    if (!known && !supplied[field].has(value)) warn(row, 'Unknown value defaults to ' + fallback + '.');
    return remember(field, value, { target: known || fallback }).target;
  }
  const lanes = new Map();
  function lane(value, row, explicit) {
    const known = explicit || categoryMap.get(normalized(value));
    if (!supplied.statuses.has(value) && (!known || value.length > 40)) {
      warn(row, 'Review the proposed status mapping.');
    }
    const { name, category } = remember('statuses', value, {
      name: value.slice(0, 40).trim(), category: known || 'backlog',
    });
    const key = name.toLowerCase();
    if (!lanes.has(key)) {
      if (lanes.size === 12) {
        reject(row, 'Map statuses to at most 12 destination columns.');
        return;
      }
      lanes.set(key, importedLane(projectKey, name, category));
    }
    const result = lanes.get(key);
    if (result.category !== category) invalid('Columns with the same name need the same category.');
    return result;
  }
  function finish() {
    const result = withOpenLane(projectKey, [...lanes.values()]);
    for (const [field, entries] of Object.entries(used)) {
      result[field] = [...entries.values()];
    }
    return result;
  }
  return { lane, person, choice, finish };
}

// The same issue may be named by its key or by a numeric Jira ID. Only
// validated rows enter these dictionaries. Invert "Blocks" on the target.
function relationships(ready) {
  const byKey = new Map(ready.map(({ row }) => [row.key, row]));
  const byId = new Map(ready.filter(({ values }) => values.id).map(({ row, values }) => [values.id, row]));
  let total = 0;
  for (const { row, values } of ready) {
    let count = 0;
    for (const field of ['parent', 'blockedBy', 'blocks']) {
      const refs = field === 'parent' ? [values.parent] : values[field] || [];
      for (const cell of refs) {
        if (!cell) continue;
        const links = cell.split(/[,;\s]+/, 102).filter(Boolean);
        if (field === 'parent' && links.length !== 1) {
          warn(row, 'Ambiguous parent omitted.');
          continue;
        }
        for (const ref of links) {
          if (++count > 100 || ++total > 50000) invalid('Use up to 100 links per row and 50,000 per file.');
          const keyTarget = byKey.get(ref.toUpperCase());
          const idTarget = byId.get(ref);
          if (idTarget && keyTarget && idTarget !== keyTarget) {
            warn(row, 'Ambiguous issue reference omitted.');
            continue;
          }
          const target = keyTarget || idTarget;
          if (!target || target === row) {
            warn(row, field === 'parent' ? 'Parent unavailable or self-referencing.' : 'Dependency unavailable or self-referencing.');
          } else if (field === 'parent') {
            row.data.parent = target.key;
          } else {
            const [from, to] = field === 'blocks' ? [target, row] : [row, target];
            if (!from.data.blockedBy.includes(to.key)) {
              if (from.data.blockedBy.length >= 100) invalid('An issue cannot receive more than 100 blockers.');
              from.data.blockedBy.push(to.key);
            }
          }
        }
      }
    }
  }
  // Iterative depth-first traversal handles a 10,000-row chain without a
  // JavaScript stack overflow. Remove only back edges and flag both ends.
  for (const field of ['parent', 'blockedBy']) {
    const done = new Set(), visiting = new Set();
    for (const first of byKey.values()) {
      if (done.has(first)) continue;
      const stack = [first];
      while (stack.length) {
        const row = stack.at(-1);
        if (visiting.has(row) || done.has(row)) {
          done.add(row);
          visiting.delete(row);
          stack.pop();
          continue;
        }
        visiting.add(row);
        const edges = field === 'parent' ? [row.data.parent] : [...row.data.blockedBy];
        for (const key of edges) {
          if (!key) continue;
          const target = byKey.get(key);
          if (visiting.has(target)) {
            const reason = field === 'parent' ? 'Cyclic parent link omitted.' : 'Cyclic dependency omitted.';
            warn(row, reason);
            warn(target, reason);
            if (field === 'parent') row.data.parent = '';
            else row.data.blockedBy.splice(row.data.blockedBy.indexOf(key), 1);
          } else if (!done.has(target)) stack.push(target);
        }
      }
    }
  }
}

function validate(staged, options, checkTime) {
  const projects = new Set(), keys = new Map(), ids = new Map();
  const identifiedNames = new Set();
  for (const { row, values } of staged) {
    if (!values) continue;
    if (row.key) {
      projects.add(row.key.split('-')[0]);
      keys.set(row.key, (keys.get(row.key) || 0) + 1);
    }
    if (values.id) ids.set(values.id, (ids.get(values.id) || 0) + 1);
    if (values.assigneeId && values.assignee) identifiedNames.add(normalized(values.assignee));
    if (values.reporterId && values.reporter) identifiedNames.add(normalized(values.reporter));
  }
  if (projects.size > 1) invalid('Upload one Jira project at a time.');
  const projectKey = projects.values().next().value || '';
  const map = mappings(options, projectKey, identifiedNames);
  const labels = new Map(), ready = [];
  let commentCount = 0;
  for (const item of staged) {
    checkTime();
    const { row, values: v, marked } = item;
    if (!v) continue;
    if (keys.get(row.key) > 1) reject(row, 'Duplicate issue key.');
    if (ids.get(v.id) > 1) reject(row, 'Duplicate source issue ID.');
    if (row.outcome !== 'ready') continue;
    const lane = map.lane(v.status || 'Backlog', row, v.category);
    if (!lane) continue;
    const tags = new Map(labels);
    for (const label of v.label || []) if (!tags.has(label.toLowerCase())) tags.set(label.toLowerCase(), label);
    if (tags.size > 40) {
      reject(row, 'Use at most 40 distinct project labels.');
      continue;
    }
    for (const [name, value] of tags) labels.set(name, value);
    commentCount += v.comment?.length || 0;
    if (v.comment?.length > 100 || commentCount > 20000) invalid('Use up to 100 comments per row and 20,000 per file.');
    function date(field) {
      const value = parseDate(v[field], field === 'due');
      if (value === null) warn(row, 'Invalid ' + field + ' date omitted.');
      return value || '';
    }
    row.data = {
      title: v.title, description: v.description || '', status: lane.id, category: lane.category,
      type: map.choice('types', typeMap, v.type, 'Task', row),
      priority: map.choice('priorities', priorityMap, v.priority, 'medium', row),
      labels: [...new Set((v.label || []).map((tag) => labels.get(tag.toLowerCase())))],
      due: date('due'), created: date('created'), updated: date('updated'), resolved: date('resolved'),
      assignee: map.person(v.assignee, v.assigneeId, row), reporter: map.person(v.reporter, v.reporterId, row),
      sourceAssignee: v.assignee || '', sourceReporter: v.reporter || '',
      // Keep the prior digest stable for unmarked, name-only Jira imports.
      ...(v.points != null && { points: v.points }),
      ...(v.hours != null && { hours: v.hours }),
      ...(v.planOrder != null && { planOrder: v.planOrder }),
      ...(v.assigneeId && { sourceAssigneeId: v.assigneeId }),
      ...(v.reporterId && { sourceReporterId: v.reporterId }),
      ...(v.originalKey !== undefined && v.originalKey !== row.key && { originalKey: v.originalKey }),
      comments: comments(row, v.comment, marked), parent: '', blockedBy: [],
    };
    ready.push(item);
  }
  relationships(ready);
  checkTime();
  return { projectKey, ...map.finish(), labels: [...labels.values()], rows: staged.map((item) => item.row) };
}

async function parseJira(stream, options = {}) {
  const parsed = optionsSchema.safeParse(options);
  if (!parsed.success) invalid('Invalid CSV mapping settings.');
  const end = performance.now() + maxMs;
  const checkTime = () => {
    if (performance.now() > end) invalid('CSV parsing exceeded 15 seconds.');
  };
  let timer, headers, schema;
  const staged = [];
  try {
    await Promise.race([
      readCsv(stream, (cells, number, bad) => {
        if (number === 0) {
          if (bad) invalid('Invalid CSV header quoting.');
          headers = cells.map((heading) => heading.trim());
          schema = layout(headers, parsed.data.columns);
        } else staged.push(stage(cells, number, bad, schema));
      }, checkTime),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          try { invalid('CSV parsing exceeded 15 seconds.'); } catch (err) { reject(err); }
        }, maxMs);
      }),
    ]);
    return {
      headers, fields, columns: schema.map((s) => s.field), locked: schema.map((s) => s.locked),
      aliasColumn: schema.findIndex((s) => s.alias),
      ...(schema.some(s => s.metadata) && { fixedColumns: schema.map(s =>
        s.metadata ? 'DevLog field' : s.marker ? 'DevLog format' : s.reference ? 'Reference only' : null) }),
      ...validate(staged, parsed.data, checkTime),
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { parseJira };
