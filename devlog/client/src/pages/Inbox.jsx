import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCheck, ChevronLeft, ChevronRight, Mail, MailOpen, Settings2 } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { useWorkspace } from '../hooks/data';
import { useDraft, useDraftSave } from '../hooks/useDraft';
import { api, get, message, updateInbox } from '../utils/api';
import { issueLink, when } from '../utils/handoff';
import { Failure, Modal, Skeleton } from '../components/Kit';
import './inbox.css';

const preferences = {
  assignments: 'Assignments and reassignments',
  mentions: 'Mentions',
  reviews: 'Review requests and decisions',
  comments: 'Comments on relevant work',
  blockers: 'Blockers and dependencies resolved',
  invitations: 'Project invitations',
  deadlines: 'Due date reminders',
  automation: 'Automation failures',
};

const descriptions = {
  assigned: 'assigned this issue to you',
  unassigned: 'removed your assignment',
  mention: 'mentioned you in a comment',
  'review.requested': 'requested your review',
  'review.approved': 'approved the review',
  'review.changes': 'requested changes',
  'review.cancelled': 'cancelled the review',
  comment: 'left a comment',
  blocked: 'added a blocker',
  unblocked: 'cleared the last blocker',
  invitation: 'invited you to join',
};

function NotificationSettings({ current, close }) {
  const draft = useDraft(current);
  const [busy, save] = useDraftSave(close);
  const [error, report] = useState('');
  function submit(event) {
    event.preventDefault();
    if (!draft.canSave) return;
    report('');
    save(async () => {
      // Send only changed switches. Another tab can change other topics.
      await api.put('/inbox/preferences', { preferences: draft.patch });
      await updateInbox();
    }, () => {
      close();
      toast.success('Notification settings saved');
    }, err => report(message(err)));
  }
  return (
    <Modal label="Notification settings" close={close} busy={busy}>
      <p>Choose future in-app notifications. Existing messages stay in your inbox. No email is sent.</p>
      <form onSubmit={submit}>
        <fieldset disabled={busy} className="notification-settings">
          <legend className="sr-only">Notification types</legend>
          {Object.entries(preferences).map(([key, label]) => (
            <label key={key}>
              <input type="checkbox" checked={!!draft.values[key]}
                onChange={event => draft.change(key, event.target.checked)} />
              {label}
            </label>
          ))}
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>
          <button className="btn primary" disabled={busy || !draft.canSave}>{busy ? 'Saving…' : 'Save settings'}</button>
        </div>
      </form>
    </Modal>
  );
}

function describe(row) {
  if (row.kind === 'due') return row.due ? 'Due ' + row.due : 'Check the due date';
  if (row.kind === 'automation') return 'An automation needs attention';
  return (row.actor || 'A teammate') + ' ' + (descriptions[row.kind] || 'updated your project');
}

function target(row) {
  if (row.kind === 'invitation') return '/team';
  if (row.kind === 'automation') return '/projects/' + row.project + '/engineering';
  if (!row.issue) return '/projects/' + row.project + '/board';
  return issueLink({ ...row.issue, project: row.project }) + (row.comment ? '&comment=' + row.comment : '');
}

const subject = item => item.issue?._id || item.invitation || item.project;

function groups(items, projects, invitations) {
  const result = new Map();
  const visible = new Set(projects.map(p => p._id));
  for (const item of items) {
    if (item.kind === 'invitation') {
      if (!invitations?.some(invite => invite._id === item.invitation)) continue;
    } else if (!visible.has(item.project)) continue;
    const key = subject(item);
    if (!result.has(key)) result.set(key, []);
    result.get(key).push(item);
  }
  return [...result.values()];
}

function Group({ rows, busy, change, remember }) {
  const [first] = rows;
  const unread = rows.filter(row => !row.readAt);
  const hasUnread = unread.length > 0;
  const issue = first.issue;
  const title = issue ? issue.issueId + ' · ' + issue.title :
    first.kind === 'invitation' ? 'Project invitation' : 'GitHub automation';
  const toggle = () => change({ ids: (hasUnread ? unread : rows).map(row => row._id), read: hasUnread });
  return (
    <article aria-label={title} className={'inbox-group' + (hasUnread ? ' has-unread' : '')}>
      <header>
        <div>
          <p>{first.projectName}</p>
          <h2>
            <Link to={target(first)} state={{ fromInbox: true }} onClick={remember} data-return={subject(first)}>
              {title}
            </Link>
          </h2>
        </div>
        <button className="btn" disabled={busy} onClick={toggle}>
          {hasUnread ? <MailOpen size={15} /> : <Mail size={15} />}
          {hasUnread ? 'Mark as read' : 'Mark as unread'}
        </button>
      </header>
      <ul>
        {rows.map(row => (
          <li key={row._id}>
            <span className={'inbox-dot' + (row.readAt ? '' : ' new')}>
              <span className="sr-only">{row.readAt ? 'Read' : 'Unread'}</span>
            </span>
            <div>
              {row.comment || row.kind === 'automation' ? (
                <Link to={target(row)} state={{ fromInbox: true }} onClick={remember} data-return={'event-' + row._id}>
                  {describe(row)}
                </Link>
              ) : describe(row)}
            </div>
            <time dateTime={row.at}>{when(row.at)}</time>
            {rows.length > 1 && (
              <button className="icon-btn" disabled={busy}
                aria-label={row.readAt ? 'Mark this notification as unread' : 'Mark this notification as read'}
                title={row.readAt ? 'Mark as unread' : 'Mark as read'}
                onClick={() => change({ ids: [row._id], read: !row.readAt })}>
                {row.readAt ? <Mail /> : <MailOpen />}
              </button>
            )}
          </li>
        ))}
      </ul>
    </article>
  );
}

export default function Inbox() {
  const { projects, invitations, returnToInboxRef } = useWorkspace();
  const [params] = useSearchParams();
  const { key, state } = useLocation();
  const go = useNavigate();
  const unread = params.get('unread') === 'true';
  const cursor = params.get('cursor') || undefined;
  const [settings, configure] = useState(false);
  const [error, report] = useState('');
  const [busy, save] = useDraftSave();
  const heading = useRef(null);
  const inbox = useQuery({
    queryKey: ['inbox', 'page', unread, cursor],
    queryFn: ({ signal }) => get('/inbox', { cursor, unread: unread || undefined }, signal),
    gcTime: 0,
  });
  const { data } = inbox;
  const rows = groups(data?.items || [], projects, invitations.data);
  const firstPage = '/inbox' + (unread ? '?unread=true' : '');
  function remember(event) {
    if (event.ctrlKey || event.metaKey || !returnToInboxRef) return;
    returnToInboxRef.current = { key, id: event.currentTarget.dataset.return };
  }
  useEffect(() => {
    if (!data || !returnToInboxRef?.current || returnToInboxRef.current.key !== key) return;
    const id = returnToInboxRef.current.id;
    returnToInboxRef.current = null;
    const link = [...document.querySelectorAll('.inbox-page [data-return]')].find(el => el.dataset.return === id);
    (link || heading.current)?.focus();
  }, [key, returnToInboxRef, data]);
  function change(body) {
    report('');
    save(async () => {
      await api.post('/inbox/read', body);
      await updateInbox();
    }, () => {
      if (unread || body.all) heading.current?.focus();
      if (body.all && cursor) go(firstPage, { replace: true });
    }, err => {
      report(message(err));
      updateInbox();
    });
  }
  function nextPage() {
    const query = new URLSearchParams();
    if (unread) query.set('unread', 'true');
    query.set('cursor', data.next);
    go('/inbox?' + query, { state: { previous: true } });
    heading.current?.focus();
  }
  return (
    <div className="inbox-page">
      <header className="inbox-title">
        <h1 ref={heading} tabIndex={-1}>Inbox</h1>
        <span role="status">{data && !inbox.isError ? data.unread + ' unread' : ''}</span>
        <button className="btn" disabled={!data || busy || inbox.isError} onClick={() => configure(true)}>
          <Settings2 size={16} /> Notification settings
        </button>
      </header>
      <div className="inbox-controls">
        <nav aria-label="Notification filters">
          <Link to="/inbox" aria-current={!unread ? 'page' : undefined}>All</Link>
          <Link to="/inbox?unread=true" aria-current={unread ? 'page' : undefined}>Unread</Link>
        </nav>
        <button className="btn" disabled={!data?.unread || busy || inbox.isError} onClick={() => change({ all: true })}>
          <CheckCheck size={16} /> Mark all as read
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {inbox.isPending ? <Skeleton /> : inbox.isError ? (
        cursor && [400, 409].includes(inbox.error.response?.status) ? (
          <Failure retry={() => go(firstPage, { replace: true })} message="This page has expired. Restart from the latest notifications." />
        ) : <Failure retry={inbox.refetch} message="Could not load notifications. Check your connection and try again." />
      ) : (
        <>
          {!rows.length ? (
            <div className="inbox-empty">
              <h2>{cursor ? 'No more notifications' : unread ? 'All caught up' : 'No notifications yet'}</h2>
              <p>{cursor ? 'Messages may have been read or removed.'
                : unread ? 'You can still find earlier updates under All.'
                : 'Assignments, mentions, invitations and review requests will appear here.'}</p>
              <Link className="btn" to={cursor ? firstPage : unread ? '/inbox' : '/today'}>
                {cursor ? 'Back to newest' : unread ? 'View all notifications' : 'Open Today'}
              </Link>
            </div>
          ) : (
            <div className="inbox-list">
              {rows.map(group => <Group key={subject(group[0])} rows={group} busy={busy} change={change} remember={remember} />)}
            </div>
          )}
          {(cursor || data.next) && (
            <nav className="inbox-paging" aria-label="Inbox pages">
              {cursor && <button className="btn" onClick={() => {
                if (state?.previous) go(-1);
                else go(firstPage);
                heading.current?.focus();
              }}><ChevronLeft size={16} /> Newer</button>}
              {data.next && <button className="btn" onClick={nextPage}>Older <ChevronRight size={16} /></button>}
            </nav>
          )}
        </>
      )}
      {settings && data && <NotificationSettings current={data.preferences} close={() => configure(false)} />}
    </div>
  );
}
