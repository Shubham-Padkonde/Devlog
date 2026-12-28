import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, ChevronRight, Clock3 } from 'lucide-react';
import { get, message } from '../utils/api';
import { statuses } from '../utils/config';
import { useDelayed } from '../hooks/data';
import { sprintLabel } from '../utils/sprintLabel';
import { issueLink } from '../utils/handoff';
import { Failure, Skeleton } from './Kit';
import './sprint-report.css';

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const short = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const stamp = (value) => time.format(new Date(value));
const labels = {
  committed: 'Committed', added: 'Added', removed: 'Removed', completed: 'Completed',
  remaining: 'Remaining', scope: 'In scope', carryover: 'Carryover',
  cycleMs: 'Median cycle time', leadMs: 'Median lead time', blockedMs: 'Blocked duration',
  completedPoints: 'Completed points', throughput: 'Throughput', ...statuses,
};
const actions = {
  commit: 'Committed', add: 'Added', remove: 'Removed', delete: 'Deleted',
  estimate: 'Estimate changed', move: 'Moved', finish: 'At close',
};
function duration(value) {
  if (value == null) return 'Unavailable';
  if (!value) return '0 min';
  if (value < 60000) return '<1 min';
  const [scale, unit] = value < 3600000 ? [60000, ' min'] :
    value < 86400000 ? [3600000, ' h'] : [86400000, ' d'];
  return number.format(value / scale) + unit;
}

const plots = {
  Burndown: ['remaining'],
  Burnup: ['scope', 'completed'],
  'Cumulative flow': ['done', 'review', 'in-progress', 'backlog'],
};
const descriptions = {
  Burndown: 'Unfinished issues in scope. Adding work or reopening an issue can raise this line.',
  Burnup: 'Completed issues against total scope. Reopening work can lower the completed count.',
  'Cumulative flow': 'Issues in each reporting category. The full height shows the scope at each observation.',
};

// Use exact step levels. Connecting observations with a diagonal would
// imply intermediate deliveries that the history never recorded.
function graphPaths(series, keys, ceiling, stacked) {
  const x = (i) => 100 * i / (series.length - 1);
  const y = (n) => 100 * (1 - n / ceiling);
  let base = series.map(() => 0);
  return keys.map((key) => {
    const top = series.map((sample, i) => base[i] + sample[key]);
    let path = 'M0 ' + y(top[0]);
    for (let i = 1; i < series.length; i++) path += 'H' + x(i) + 'V' + y(top[i]);
    if (stacked) {
      path += 'V' + y(base.at(-1));
      for (let i = series.length - 2; i >= 0; i--) path += 'V' + y(base[i]) + 'H' + x(i);
      path += 'Z';
      base = top;
    }
    return { key, path };
  });
}

function Velocity({ reports, active, choose, inspect }) {
  if (!reports.length) return <p>Velocity is available after the first sprint closes.</p>;
  const max = Math.max(1, ...reports.map(row => row.points));
  return (
    <div className="sr-velocity">
      <p>Completed story points in up to 12 closed sprints. Select a sprint to see its delivered issues.</p>
      {reports.map((row) => (
        <button key={row.sprint} onClick={() =>
          row.sprint === active ? inspect('completed') : choose(row.sprint, true)}>
          <span>{sprintLabel(row, reports)}</span>
          <span className="sr-meter"><i style={{ width: (row.points / max * 100) + '%' }} /></span>
          <span>{number.format(row.points)} pts · {row.completed} issues
            {!!row.unestimated && <small>{row.unestimated} without points</small>}
          </span>
        </button>
      ))}
    </div>
  );
}

function Chart({ data, choose, inspect }) {
  const { series, sprint, byChange, step, velocity } = data;
  const [mode, setMode] = useState('Burndown');
  const [position, setPosition] = useState(null);
  const n = series.length - 1;
  const selected = Math.min(n, position ?? n);
  const sample = series[selected];
  const keys = plots[mode];
  const stacked = mode === 'Cumulative flow';
  const interval = Math.max(1, Math.ceil(Math.max(...series.map(p => p.scope)) / 4));
  const tick = (at) => at === 0 ? 'Start' : at === n ? (sprint.state === 'closed' ? 'Close' : 'Latest') :
    byChange ? 'Revision ' + series[at].revision : short.format(new Date(series[at].at));
  return (
    <section className="sr-chart" aria-label="Sprint charts">
      <div className="sr-modes" role="group" aria-label="Chart type">
        {[...Object.keys(plots), 'Velocity'].map(type => (
          <button key={type} aria-pressed={type === mode} onClick={() => setMode(type)}>{type}</button>
        ))}
      </div>
      {mode === 'Velocity' ? <Velocity reports={velocity} active={sprint._id} {...{ choose, inspect }} /> : (
        <>
          <p>{descriptions[mode]}</p>
          <div className="sr-plot" dir="ltr">
            {[4, 3, 2, 1, 0].map(i => (
              <span key={i} style={{ bottom: i * 25 + '%' }}>{number.format(i * interval)}</span>
            ))}
            <svg aria-label={mode + ' in issues'} role="img" viewBox="0 0 100 100" preserveAspectRatio="none">
              {graphPaths(series, keys, 4 * interval, stacked).map(({ key, path }) => (
                <path key={key} d={path} className={'sr-' + key} vectorEffect="non-scaling-stroke"
                  strokeWidth={stacked ? 0 : 3} stroke="currentColor" fill={stacked ? 'currentColor' : 'none'} />
              ))}
            </svg>
            <i style={{ left: (100 * selected / n) + '%' }} />
          </div>
          <div className="sr-axis" dir="ltr">
            <span>Start</span>
            <span>{byChange ? 'Changes in order' : step > 1 ? step + '-day intervals' : 'Daily · UTC'}</span>
            <span>{tick(n)}</span>
          </div>
          <input className="sr-scrub" aria-label="Chart observation" aria-valuetext={tick(selected) + ' · ' + stamp(sample.at) + ' UTC'}
            type="range" dir="ltr" min={0} max={n} value={selected} onChange={e => setPosition(Number(e.target.value))} />
          <div className="sr-caption">
            <span>{tick(selected)} · {stamp(sample.at)} UTC</span>
            <div aria-live="polite">
              {keys.map(key => (
                <button key={key} onClick={() => inspect(key, sample)} title="Inspect issues at this observation">
                  <i className={'sr-' + key} />{labels[key]} <strong>{number.format(sample[key])}</strong>
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function Timing({ totals, inspect }) {
  const stats = [
    ['throughput', number.format(totals.throughput) + ' issues', 'Completed in this sprint'],
    ['completedPoints', number.format(totals.completedPoints) + ' pts', totals.unestimated ?
      totals.unestimated + ' completed without points' : 'Sum of completed estimates'],
    ['cycleMs', duration(totals.cycleMs), totals.cycleCount + ' with observed start'],
    ['leadMs', duration(totals.leadMs), totals.leadCount + ' with observed creation'],
    ['blockedMs', duration(totals.blockedMs), 'Total across time in scope'],
  ];
  return (
    <section className="sr-times" aria-label="Delivery metrics">
      <h2>Delivery</h2>
      {stats.map(([key, value, note]) => (
        <button key={key} onClick={() => inspect(key)}>
          <span>{labels[key]}</span><strong>{value}</strong><small>{note}</small>
        </button>
      ))}
    </section>
  );
}

function reportQuery(project, sprint, params) {
  return {
    queryKey: ['issues', project, 'report', sprint, params],
    queryFn: ({ signal }) => get('/projects/' + project + '/sprints/' + sprint + '/report', params, signal),
    gcTime: 0,
  };
}

function History({ project, sprint, revision, issue }) {
  const [after, setAfter] = useState([0]);
  const query = useQuery(reportQuery(project, sprint, { issue, revision, after: after.at(-1) }));
  if (query.isError) return <Failure message={message(query.error)} retry={query.refetch} />;
  if (query.isPending) return <p role="status">Loading history…</p>;
  const { history, next } = query.data;
  const start = 25 * (after.length - 1);
  return (
    <>
      {history.map(event => (
        <div key={event.revision} className="sr-event">
          <time dateTime={event.at}>{stamp(event.at)} UTC</time>
          <span>{actions[event.kind]} · {statuses[event.category]}</span>
          <span>{event.points == null ? 'No points' : number.format(event.points) + ' pts'}
            {event.hours != null && ' · ' + number.format(event.hours) + ' h'}</span>
        </div>
      ))}
      {(start > 0 || next != null) && (
        <div className="sr-page">
          <button className="btn" disabled={!start} onClick={() => setAfter(after.slice(0, -1))}>Previous changes</button>
          <span role="status">Changes {start + 1}–{start + history.length}</span>
          <button className="btn" disabled={next == null} onClick={() => setAfter([...after, next])}>Next changes</button>
        </div>
      )}
    </>
  );
}

function ReportIssue({ project, sprint, revision, row, selection }) {
  const [open, expand] = useState(false);
  const { field, sample } = selection;
  const values = sample ? row.sample : field === 'committed' ? row.original : row;
  const removed = !sample && field !== 'committed' && !row.inScope;
  return (
    <li>
      <div className="sr-entry">
        {row.deleted ? <strong>{row.issueId} · Deleted issue</strong> : (
          <Link to={issueLink({ project, _id: row.issue })}>
            <span className="ticket">{row.issueId}</span> {row.title} <ArrowUpRight size={14} />
          </Link>
        )}
        <span>{removed ? 'Removed' : statuses[values.category]}</span>
        <span>{field.endsWith('Ms') ? duration(row[field]) :
          values.points == null ? 'No points' : number.format(values.points) + ' pts'}</span>
      </div>
      <details onToggle={event => expand(event.currentTarget.open)}>
        <summary>History</summary>
        <p>Lead {duration(row.leadMs)} · Cycle {duration(row.cycleMs)} · Blocked {duration(row.blockedMs)}</p>
        {open && <History key={revision} {...{ project, sprint, revision }} issue={row.issue} />}
      </details>
    </li>
  );
}

function Issues({ data, selection, clear, heading }) {
  const { field, sample } = selection;
  const { project, projectRevision: revision } = data;
  const sprint = data.sprint._id;
  const [page, go] = useState(1);
  const [term, search] = useState('');
  const q = useDelayed(term.trim());
  // The first scope page arrives with the report. Other selections and
  // pages require the same revision, including chart drilldowns.
  const initial = page === 1 && !sample && field === 'scope' && !q;
  const query = useQuery({
    ...reportQuery(project, sprint, { page, field, at: sample?.revision, revision, q }),
    enabled: !initial && term.trim() === q,
  });
  const result = initial ? data : query.data;
  const { rows, total, pageSize } = result || {};
  const last = Math.ceil(total / pageSize);
  const pending = term.trim() !== q || (!initial && query.isPending);
  return (
    <section className="sr-issues" aria-label="Underlying issues">
      <div className="sr-head">
        <h2 ref={heading} tabIndex={-1}>{labels[field]}{total != null &&
          ' · ' + total + (total === 1 ? ' issue' : ' issues')}</h2>
        <div>
          {field !== 'scope' || sample ? <button className="btn" onClick={clear}>Sprint scope</button> : null}
          <input type="search" aria-label="Search report issues" placeholder="Find key or title" value={term} maxLength={80}
            onChange={e => { search(e.target.value); go(1); }} />
        </div>
      </div>
      {sample && <p>{stamp(sample.at)} UTC · Revision {sample.revision}. Each row expands to its full sprint history.</p>}
      {field === 'committed' && <p>Categories and points at the start of the sprint.</p>}
      {['added', 'removed'].includes(field) && <p>Each issue appears once. Open its history to see repeated changes.</p>}
      {pending ? <p role="status">Loading issues…</p> : !initial && query.isError ?
        <Failure message={message(query.error)} retry={query.refetch} /> :
        !total ? <p>No issues match this selection.</p> : (
          <ol>
            {rows.map(row => <ReportIssue key={row.issue} {...{ project, sprint, revision, row, selection }} />)}
          </ol>
        )}
      {!pending && last > 1 && (
        <div className="sr-page">
          <button className="btn" disabled={page <= 1} onClick={() => go(page - 1)}>Previous</button>
          <span role="status">Page {page} of {last}</span>
          <button className="btn" disabled={page >= last} onClick={() => go(page + 1)}>Next</button>
        </div>
      )}
    </section>
  );
}

function ReportBody({ data, choose, delivered }) {
  const [selection, select] = useState({ field: delivered ? 'completed' : 'scope' });
  const heading = useRef(null);
  const { totals, observedAt, sprint } = data;
  const closed = sprint.state === 'closed';
  function inspect(field, sample) {
    select({ field, sample });
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: 'center' });
    });
  }
  return (
    <>
      <div className="sr-intro">
        <strong>{sprint.goal}</strong>
        <p><Clock3 size={15} />{closed ? 'Closed' : 'Active'} · {stamp(sprint.startedAt)} – {stamp(observedAt)} UTC</p>
      </div>
      <div className="sr-counts" role="group" aria-label="Sprint scope">
        {['committed', 'added', 'removed', 'completed', closed ? 'carryover' : 'remaining'].map(field => (
          <button key={field} aria-pressed={field === selection.field && !selection.sample}
            onClick={() => inspect(field)}>
            <span>{labels[field]}<ChevronRight size={15} /></span>
            <strong>{number.format(totals[field])}</strong>
          </button>
        ))}
      </div>
      <div className="sr-main">
        <Chart data={data} choose={choose} inspect={inspect} />
        <Timing totals={totals} inspect={inspect} />
      </div>
      <details className="sr-notes">
        <summary>How these numbers are calculated</summary>
        <p>Commitment is frozen at start. Each addition and removal changes scope, including deletion while active.
          Throughput counts issues in scope and Done at the observation time. Carryover is everything else in scope at close.
          Reopening before close reverses completion. Later edits leave the recorded results intact.</p>
        <p>Velocity sums known points on delivered issues. Lead time starts at observed creation.
          Cycle time starts at the first observed move into In progress. Both end on the last entry into Done.
          Medians omit unavailable history. Blocked duration sums elapsed time with unresolved dependencies while in scope.</p>
        <p>Chart dates are UTC. Earlier dates and imported history are unavailable. Links show current issue titles.
          Deleted issues retain only their keys and recorded measurements. Select a count or chart value to inspect its issues.</p>
      </details>
      <Issues key={selection.field + '-' + selection.sample?.revision + '-' + data.projectRevision} data={data}
        selection={selection} heading={heading} clear={() => inspect('scope')} />
    </>
  );
}

export default function SprintReport({ project, user, sprints, sprintId }) {
  const [params, setParams] = useSearchParams();
  const current = sprintId || sprints[0]?._id;
  const choose = (sprint, delivered = false) => setParams({
    tab: 'reports', sprint, ...(delivered && { show: 'completed' }),
  });
  const query = useQuery({
    queryKey: ['issues', project._id, 'report', current, user._id],
    queryFn: ({ signal }) => get('/projects/' + project._id + '/sprints/' + current + '/report', { field: 'scope' }, signal),
    enabled: sprints.some(s => s._id === current),
    gcTime: 0,
    refetchOnMount: 'always',
    refetchInterval: (q) => q.state.data?.sprint.state === 'active' ? 60000 : false,
  });
  const valid = sprints.some(s => s._id === current);
  return (
    <section className="sprint-report" aria-label="Delivery report">
      <div className="sr-head">
        <h1>Sprint report</h1>
        <select aria-label="Report sprint" value={valid ? current : ''} onChange={e => choose(e.target.value)}>
          {!valid && <option disabled value="">Choose a sprint</option>}
          {sprints.map(s => <option key={s._id} value={s._id}>{sprintLabel(s, sprints)} · {s.state}</option>)}
        </select>
      </div>
      {!valid ? <p role="alert">This sprint is unavailable. Choose another sprint.</p>
        : query.isPending ? <Skeleton /> : query.isError ?
          <Failure message={message(query.error)} retry={query.refetch} /> :
          <ReportBody key={current} data={query.data} choose={choose} delivered={params.get('show') === 'completed'} />}
    </section>
  );
}
