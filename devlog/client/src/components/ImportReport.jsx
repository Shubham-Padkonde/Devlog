import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Download } from 'lucide-react';
import { downloadReport } from '../utils/transfer';
import { issueLink, when } from '../utils/handoff';
import { Status } from './Kit';

const format = new Intl.NumberFormat();
const title = (text) => text[0].toUpperCase() + text.slice(1);
const exceptions = (row) => row.unresolved || row.reasons.length > 0 ||
  ['excluded', 'rejected', 'conflict', 'preserved', 'deleted'].includes(row.outcome);

export function Totals({ totals, preview = false }) {
  const fields = preview ? ['ready'] : ['imported', 'unchanged', 'conflict'];
  fields.push('rejected', 'excluded', 'unresolved');
  for (const field of ['missing', 'removed', 'preserved', 'deleted']) if (totals[field]) fields.push(field);
  return (
    <dl className="transfer-totals">
      {fields.map((field) => (
        <div key={field}>
          <dt>{field === 'conflict' ? 'Conflicts' : title(field)}</dt>
          <dd>{format.format(totals[field] || 0)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function BoardPreview({ rows, workflow }) {
  const ready = rows.filter((row) => row.outcome === 'ready');
  if (!ready.length) return <p>No issues are ready. Review the rows below or adjust the mapping.</p>;
  const groups = Map.groupBy(ready, (row) => row.data.status);
  return (
    <section aria-label="Board preview">
      <h2>Board preview</h2>
      <p>Up to two issues per column. Nothing has been created.</p>
      <div className="transfer-board">
        {workflow.map((lane) => {
          const cards = groups.get(lane.id) || [];
          return (
            <div key={lane.id}>
              <h3><Status value={lane.category} iconOnly /> {lane.name} <span className="count">{cards.length}</span></h3>
              {cards.slice(0, 2).map(({ number, key, data }) => (
                <article key={number}>
                  <span className="ticket">{key}</span>
                  <strong>{data.title}</strong>
                  <small>{data.type} · {title(data.priority)} priority</small>
                </article>
              ))}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function RowDetail({ data, workflow }) {
  const person = (name, id, target) => {
    const source = [name, id && 'Jira ID ' + id].filter(Boolean).join(' · ');
    return [source, target === 'me' ? 'Me' : 'Unmapped'].filter(Boolean).join(' → ');
  };
  const details = [
    ['Jira alias', data.originalKey],
    ['Description', data.description],
    ['Status', workflow.find((lane) => lane.id === data.status)?.name],
    ['Story points', data.points?.toString()], ['Effort hours', data.hours?.toString()],
    ['Backlog order', data.planOrder?.toString()],
    ['Type', data.type], ['Priority', data.priority], ['Labels', data.labels.join(', ')],
    ['Assignee', person(data.sourceAssignee, data.sourceAssigneeId, data.assignee)],
    ['Reporter', person(data.sourceReporter, data.sourceReporterId, data.reporter)],
    ['Parent', data.parent], ['Blocked by', data.blockedBy.join(', ')],
    ['Due', data.due], ['Created', data.created && when(data.created)],
    ['Updated', data.updated && when(data.updated)], ['Resolved', data.resolved && when(data.resolved)],
  ];
  return (
    <details className="transfer-row-detail">
      <summary>{data.title}</summary>
      <dl>
        {details.map(([label, value]) => value && (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      {data.comments.map((comment, i) => (
        <blockquote key={i}>
          <strong>{comment.author || 'Unknown Jira author'}</strong>
          {comment.date && <time dateTime={comment.date}> · {when(comment.date)}</time>}
          <p>{comment.text}</p>
        </blockquote>
      ))}
    </details>
  );
}

export function Pager({ page, select, count, size }) {
  if (count <= size) return null;
  return (
    <div className="transfer-pages">
      <button type="button" className="btn" disabled={!page} onClick={() => select(page - 1)}>Previous</button>
      <span aria-live="polite">{page * size + 1}–{Math.min(count, (page + 1) * size)} of {count}</span>
      <button type="button" className="btn" disabled={(page + 1) * size >= count} onClick={() => select(page + 1)}>Next</button>
    </div>
  );
}

export default function ImportReport({ rows, workflow, project, absent = false }) {
  const preview = !!workflow;
  const [filter, choose] = useState('all');
  const [query, search] = useState('');
  const [page, select] = useState(0);
  const size = 20;
  const term = query.trim().toLowerCase();
  const shown = rows.filter((row) =>
    (filter === 'all' || (filter === 'exceptions' ? exceptions(row) : row.outcome === filter)) &&
    (!term || [row.number, row.key, row.sourceId, row.issueId, row.data?.title, ...row.reasons]
      .some((value) => String(value ?? '').toLowerCase().includes(term)))
  );
  const outcomes = [...new Set(rows.map((row) => row.outcome))];
  return (
    <section className="transfer-report" aria-label={absent ? 'Missing from upload' : 'Row report'}>
      <div className="transfer-heading">
        <h2>{absent ? 'Missing from upload' : 'Row report'}</h2>
        <button type="button" className="btn" onClick={() => downloadReport(rows, preview, absent)}>
          <Download size={15} /> {absent ? 'Download missing identities' : preview ? 'Download exceptions' : 'Download receipt'}
        </button>
      </div>
      <div className="transfer-controls">
        <input type="search" aria-label="Search rows" placeholder="Find a key, row or reason"
          value={query} onChange={(e) => { search(e.target.value); select(0); }} />
        <select aria-label="Filter by outcome" value={filter} onChange={(e) => { choose(e.target.value); select(0); }}>
          <option value="all">All outcomes</option>
          <option value="exceptions">Needs attention</option>
          {outcomes.map((outcome) => <option key={outcome} value={outcome}>{title(outcome)}</option>)}
        </select>
        <small aria-live="polite">{format.format(shown.length)} of {format.format(rows.length)} rows</small>
      </div>
      {shown.length ? (
        <ol className="transfer-rows">
          {shown.slice(page * size, (page + 1) * size).map((row) => (
            <li key={row.number}>
              <div>
                <small>{absent ? 'Original row' : 'Row'} {row.number}</small>
                <strong className="ticket">{row.key || row.sourceId || 'No key'}</strong>
              </div>
              <div className="transfer-result">
                <span className={'transfer-flag ' + row.outcome}>{title(row.outcome)}</span>
                {row.unresolved && <small>Unresolved</small>}
              </div>
              <div>
                {row.data && <RowDetail data={row.data} workflow={workflow} />}
                {row.issueId && (project && row.issue && !['removed', 'deleted'].includes(row.outcome)
                  ? <Link className="transfer-link" to={issueLink({ project, _id: row.issue })}>
                      {row.issueId}<ArrowUpRight size={14} />
                    </Link>
                  : <span className="ticket">{row.issueId}</span>)}
                {row.reasons.map((reason, i) => <p key={i}>{reason}</p>)}
              </div>
            </li>
          ))}
        </ol>
      ) : <p>No rows match this search.</p>}
      <Pager page={page} select={select} count={shown.length} size={size} />
    </section>
  );
}
