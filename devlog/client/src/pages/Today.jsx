import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, CheckCheck, ClipboardPenLine, Eye, UserRound } from 'lucide-react';
import { useWorkspace } from '../hooks/data';
import useToday, { focusOptions } from '../hooks/useToday';
import { api, cache, message } from '../utils/api';
import { pathFor } from '../utils/config';
import { describe, issueLink, nameOf, when } from '../utils/handoff';
import { Failure, ProjectIcon, Skeleton } from '../components/Kit';
import Handoff from '../components/Handoff';
import { Mentions } from '../components/Discussion';
import './today.css';

const fromToday = { fromToday: true };
function Waiting({ item, project, user, day }) {
  const { issue, assigned, review, latest, blockers = [] } = item;
  const { activeSprint, due } = issue;
  return (
    <article className="waiting-row" data-project={project._id}>
      <span className={'reason-icon' + (review ? ' review' : '')}>
        {review ? <Eye size={19} /> : <UserRound size={18} />}
      </span>
      <div>
        <div className="today-meta">
          <span className="ticket">{issue.issueId}</span>
          <span>{project.name}</span>
          {assigned && due && (
            <time className={due < day ? 'past-due' : ''} dateTime={due}>
              {due < day ? 'Overdue' : due === day ? 'Due today' : 'Due'} · {due}
            </time>
          )}
          {activeSprint && (
            <Link data-source={issue._id + '-sprint'} to={'/projects/' + project._id + '/planning?sprint=' + activeSprint._id}>
              Sprint · {activeSprint.name} · ends {activeSprint.endDate}
            </Link>
          )}
        </div>
        <h3>{issue.title}</h3>
        <p>
          {review && <>{nameOf(project, review.requester)} requested your review. </>}
          {assigned &&
            (latest?.subject === user._id && ['issue.assigned', 'issue.created'].includes(latest.kind)
              ? describe(latest, project, user) + '.'
              : 'Assigned to you.')}
        </p>
        {blockers.map((card) => (
          <p key={card._id}>
            Blocked by{' '}
            <Link data-source={issue._id + '-' + card._id} to={issueLink(card)} state={fromToday}>
              <span className="ticket">{card.issueId}</span> {card.title}
            </Link>
            {card.assignee && ' · ' + nameOf(project, card.assignee)}
          </p>
        ))}
        {latest && (
          <small>
            {(!review || latest.review !== review._id) &&
              !['issue.assigned', 'issue.created'].includes(latest.kind) && (
                <>{describe(latest, project, user)} · </>
              )}
            <time dateTime={latest.at}>{when(latest.at)}</time>
          </small>
        )}
      </div>
      <Link
        className={'btn' + (review ? ' tinted' : '')}
        data-source={issue._id}
        to={issueLink(issue)}
        state={fromToday}
      >
        {review ? 'Review issue' : latest?.kind === 'issue.unblocked' && !blockers.length ? 'Resume work' : 'Open issue'} <ArrowUpRight size={15} />
      </Link>
    </article>
  );
}

function CatchUp({ page, project, user }) {
  const [busy, setBusy] = useState(false);
  const [error, report] = useState('');
  async function mark() {
    setBusy(true);
    report('');
    // Capture this rendered page's end before any socket refresh.
    const eventId = page.events.at(-1)._id;
    try {
      await api.post('/projects/' + project._id + '/seen', { eventId });
    } catch (e) {
      report(message(e));
    } finally {
      await cache.invalidateQueries({ queryKey: ['today'] });
      setBusy(false);
    }
  }
  const groups = Map.groupBy(page.events, (event) => event.issue?._id || 'project');
  return (
    <article className="update-group" data-project={project._id}>
      <header>
        <h3>
          <ProjectIcon icon={project.icon} />
          {project.name}
        </h3>
        {page.historyStartedAt && <small>History since {when(page.historyStartedAt)}</small>}
      </header>
      {[...groups].map(([key, events]) => {
        const { issue } = events[0];
        return (
          <div className="update-line" key={key}>
            {issue ? (
              <Link data-source={issue._id} to={issueLink(issue)} state={fromToday}>
                <span className="ticket">{issue.issueId}</span> {issue.title}
              </Link>
            ) : (
              <Link data-source={project._id} to={pathFor(project)}>Project updates</Link>
            )}
            {events.map((event) => (
              <div className="event" key={event._id}>
                <p>{describe(event, project, user)}</p>
                <time dateTime={event.at}>{when(event.at)}</time>
              </div>
            ))}
          </div>
        );
      })}
      <footer>
        {page.more && (
          <small>Showing the oldest {page.events.length} updates. Mark these seen to continue.</small>
        )}
        {error && <p role="alert">{error}</p>}
        <button className="btn" onClick={mark} disabled={busy}>
          <CheckCheck size={16} />
          {busy ? 'Saving…' : 'Mark shown as seen'}
        </button>
      </footer>
    </article>
  );
}

function Recent({ rows, byId }) {
  const issues = rows?.filter(issue => byId.has(issue.project));
  if (!issues?.length) return null;
  return (
    <section aria-label="Recently viewed" data-stream="recent">
      <h2 tabIndex={-1}>Recently viewed</h2>
      <ul className="recent-issues">
        {issues.map(issue => (
          <li key={issue._id} data-project={issue.project}>
            <Link data-source={issue._id} to={issueLink(issue)} state={fromToday}>
              <span className="ticket">{issue.issueId}</span> {issue.title}
              <small>{byId.get(issue.project).name}</small>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function Today() {
  const { user, projects } = useWorkspace();
  const { today, queue, inbox, mentions, container, rememberPosition, filter, filters } = useToday();
  const pref = 'start:' + user._id;
  const [home, setHome] = useState(() => localStorage.getItem(pref) === '/today');
  const [projectId, prepare] = useState('');
  const { data } = today;
  const filtered = !!(filters.focus || filters.project);
  const byId = new Map(projects.map((p) => [p._id, p]));
  const waiting = queue.items.filter((item) => byId.has(item.issue.project));
  const total = Object.keys(data?.revisions ?? {}).every((id) => byId.has(id))
    ? data?.waitingTotal ?? waiting.length
    : waiting.length;
  const updates = data?.updates.filter((page) => byId.has(page.project));
  function toggleHome() {
    if (home) localStorage.removeItem(pref);
    else localStorage.setItem(pref, '/today');
    setHome(!home);
  }
  return (
    <div className="today" ref={container} tabIndex={-1} onClickCapture={rememberPosition}>
      <header className="today-header">
        <div>
          <h1>Today</h1>
          <label className="start-view">
            <input type="checkbox" checked={home} onChange={toggleHome} />
            Start here on this device
          </label>
        </div>
        {!!projects.length && (
          <button className="btn" onClick={() => prepare(projects[0]._id)}>
            <ClipboardPenLine size={17} />
            Prepare handoff
          </button>
        )}
      </header>
      {today.isError && data && (
        <button className="notice" onClick={() => today.refetch()}>
          Updates may be out of date. Retry
        </button>
      )}
      <section aria-label="Waiting on you" data-stream="waiting">
        <div className="today-tools">
          <h2 tabIndex={-1}>
            Waiting on you {data && <span className="count" aria-live="polite">{total}</span>}
          </h2>
          <div role="group" aria-label="Filter waiting work">
            <select aria-label="Focus" value={filters.focus || ''} onChange={e => filter('focus', e.target.value)}>
              <option value="">All waiting work</option>
              {Object.entries(focusOptions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
            <select aria-label="Waiting project" value={filters.project || ''} onChange={e => filter('project', e.target.value)}>
              <option value="">All projects</option>
              {projects.map(p => <option key={p._id} value={p._id}>{p.name}</option>)}
            </select>
          </div>
        </div>
        {filters.focus === 'attention' && <p className="focus-help">
          Review requests, blocked assignments and work overdue or due within seven days (UTC).
        </p>}
        {today.isPending ? <Skeleton /> : !data ? <Failure retry={today.refetch} /> : waiting.length ? (
          <div className="waiting-list">
            {waiting.map((item) => (
              <Waiting key={item.issue._id} item={item} day={data.day} project={byId.get(item.issue.project)} user={user} />
            ))}
          </div>
        ) : (
          <p>{filtered ? 'No work matches these filters. Try all waiting work or all projects.' :
            'No open reviews or unfinished assignments.'}</p>
        )}
        {queue.more && (
          <div className="waiting-pages">
            <small aria-live="polite">Showing {waiting.length} of {total}</small>
            <button className="btn" onClick={queue.load} disabled={queue.loading || today.isFetching}>
              {queue.loading ? 'Loading…' : queue.failed ? 'Retry loading issues' : 'Load more waiting issues'}
            </button>
          </div>
        )}
      </section>
      <Recent rows={data?.recent} byId={byId} />
      <Mentions inbox={inbox} pages={mentions} />
      {data && <section aria-label="Since you left" data-stream="updates">
        <h2 tabIndex={-1}>Since you left</h2>
        {updates.length ? (
          updates.map((page) => (
            <CatchUp key={page.project} page={page} project={byId.get(page.project)} user={user} />
          ))
        ) : (
          <p>You’re caught up.</p>
        )}
      </section>}
      {byId.has(projectId) && (
        <Handoff project={byId.get(projectId)} select={prepare} close={() => prepare('')} />
      )}
    </div>
  );
}
