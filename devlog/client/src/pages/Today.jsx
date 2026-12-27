import { useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, CheckCheck, ClipboardPenLine, Eye, UserRound } from 'lucide-react';
import { useWorkspace } from '../hooks/data';
import useContinuation from '../hooks/useContinuation';
import { api, cache, get, message } from '../utils/api';
import { pathFor } from '../utils/config';
import { describe, issueLink, nameOf, when } from '../utils/handoff';
import { Failure, ProjectIcon, Skeleton } from '../components/Kit';
import Handoff from '../components/Handoff';
import { Mentions } from '../components/Discussion';
import './today.css';

const fromToday = { fromToday: true };
function Waiting({ item, project, user }) {
  const { issue, assigned, review, latest, blockers = [] } = item;
  return (
    <article className="waiting-row">
      <span className={'reason-icon' + (review ? ' review' : '')}>
        {review ? <Eye size={19} /> : <UserRound size={18} />}
      </span>
      <div>
        <div className="today-meta">
          <span className="ticket">{issue.issueId}</span>
          <span>{project.name}</span>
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
            <Link to={issueLink(card)} state={fromToday}>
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
      <Link className={'btn' + (review ? ' tinted' : '')} to={issueLink(issue)} state={fromToday}>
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
    <article className="update-group">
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
              <Link to={issueLink(issue)} state={fromToday}>
                <span className="ticket">{issue.issueId}</span> {issue.title}
              </Link>
            ) : (
              <Link to={pathFor(project)}>Project updates</Link>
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

export default function Today() {
  const { user, projects, returnToTodayRef } = useWorkspace();
  const { key } = useLocation();
  const container = useRef(null);
  const pref = 'start:' + user._id;
  const [home, setHome] = useState(() => localStorage.getItem(pref) === '/today');
  const [projectId, prepare] = useState('');
  const today = useQuery({
    queryKey: ['today'],
    queryFn: ({ signal }) => get('/today', {}, signal),
    refetchOnMount: 'always',
    gcTime: 0,
  });
  const queue = useContinuation('/today', today.data, 'waiting', 'waitingNext', 'cursor');
  // Keep only layout information in the signed-in shell. A removed project
  // must never leave issue names or stale links behind for a later visit.
  function rememberPosition(e) {
    const link = e.target.closest('a');
    if (!link || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const index = [...container.current.querySelectorAll('a')].indexOf(link);
    returnToTodayRef.current = { key, index, y: window.scrollY };
  }
  useLayoutEffect(() => {
    const saved = returnToTodayRef.current;
    if (!container.current || !saved) return;
    returnToTodayRef.current = null;
    if (key !== saved.key) return;
    const links = container.current.querySelectorAll('a');
    (links[saved.index] || container.current).focus({ preventScroll: true });
    window.scrollTo(0, saved.y);
  }, [key, returnToTodayRef, today.isPending]);
  if (today.isPending) return <Skeleton />;
  if (!today.data) return <Failure retry={today.refetch} />;
  const byId = new Map(projects.map((p) => [p._id, p]));
  const waiting = queue.items.filter((item) => byId.has(item.issue.project));
  const total = Object.keys(today.data.revisions).every((id) => byId.has(id))
    ? today.data.waitingTotal ?? waiting.length
    : waiting.length;
  const updates = today.data.updates.filter((page) => byId.has(page.project));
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
      {today.isError && (
        <button className="notice" onClick={() => today.refetch()}>
          Updates may be out of date. Retry
        </button>
      )}
      <section aria-label="Waiting on you">
        <h2>
          Waiting on you <span className="count">{total}</span>
        </h2>
        {waiting.length ? (
          <div className="waiting-list">
            {waiting.map((item) => (
              <Waiting key={item.issue._id} item={item} project={byId.get(item.issue.project)} user={user} />
            ))}
          </div>
        ) : (
          <p>No open reviews or unfinished assignments.</p>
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
      <Mentions />
      <section aria-label="Since you left">
        <h2>Since you left</h2>
        {updates.length ? (
          updates.map((page) => (
            <CatchUp key={page.project} page={page} project={byId.get(page.project)} user={user} />
          ))
        ) : (
          <p>You’re caught up.</p>
        )}
      </section>
      {byId.has(projectId) && (
        <Handoff project={byId.get(projectId)} select={prepare} close={() => prepare('')} />
      )}
    </div>
  );
}
