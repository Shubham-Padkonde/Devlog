import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { FileText, Send } from 'lucide-react';
import { useWorkspace } from '../hooks/data';
import useContinuation from '../hooks/useContinuation';
import { api, cache, get, message, requestKey } from '../utils/api';
import { issueLink, nameOf, when } from '../utils/handoff';
import { Avatar } from './Kit';
import './discussion.css';

function Entry({ item, project, highlighted }) {
  const source = useRef(null);
  useEffect(() => {
    if (highlighted) source.current?.scrollIntoView({ block: 'center' });
  }, [highlighted]);
  return (
    <div className={'comment' + (highlighted ? ' mention-source' : '')} ref={source}>
      {item.imported ? <FileText size={18} aria-hidden="true" /> : <Avatar user={item.user} />}
      <div>
        <strong>{item.imported ? item.sourceAuthor || 'Unknown Jira author' : item.user?.name || 'Former member'}</strong>
        {item.imported && <small>Imported from Jira</small>}
        {item.createdAt && <small>{when(item.createdAt)}</small>}
        {!!item.mentions?.length && (
          <p className="mentioned">{item.mentions.map((id) => '@' + nameOf(project, id)).join(' · ')}</p>
        )}
        <p className="copy">{item.text}</p>
      </div>
    </div>
  );
}

export default function Discussion({ issue, busy, save, readOnly }) {
  const { user, project } = useWorkspace();
  const [comment, type] = useState('');
  const [mentions, setMentions] = useState([]);
  const [send] = useState(requestKey);
  const [params] = useSearchParams();
  const focus = params.get('comment');
  const url = '/issues/' + issue._id + '/comments';
  const pages = useContinuation(url, issue, 'comments', 'olderComments', 'before');
  const items = pages.items.toSorted((a, b) => a.position - b.position);
  const separate = !!focus && !items.some((item) => item._id === focus);
  const target = useQuery({
    queryKey: ['comment', project._id, issue._id, focus],
    queryFn: ({ signal }) => get(url, { focus }, signal),
    enabled: separate,
    gcTime: 0,
  });
  const choices = project.members.filter((m) => m._id !== user._id && !mentions.includes(m._id));
  const invalid = mentions.some((id) => !project.members.some((m) => m._id === id));
  function submit(event) {
    event.preventDefault();
    if (busy || invalid || !comment.trim()) return;
    save('post', url, { text: comment, mentions }, () => {
      type('');
      setMentions([]);
    }, send);
  }
  return (
    <section aria-label="Discussion">
      <h2 className="issue-heading">Comments · {issue.commentCount ?? items.length}</h2>
      {separate && (
        target.isError ? <p role="alert">This linked comment is unavailable.</p>
          : target.data ? <Entry item={target.data.comments[0]} project={project} highlighted />
            : <p>Loading linked comment…</p>
      )}
      {pages.more && (
        <button className="btn" disabled={busy || pages.loading} onClick={pages.load}>
          {pages.loading ? 'Loading…' : pages.failed ? 'Retry earlier comments' : 'Load earlier comments'}
        </button>
      )}
      {items.map((item) => (
        <Entry key={item._id} item={item} project={project} highlighted={focus === item._id} />
      ))}
      {!readOnly && (
        <form onSubmit={submit}>
          <textarea
            aria-label="Comment"
            disabled={busy}
            required
            maxLength={6000}
            value={comment}
            onChange={(e) => type(e.target.value)}
            placeholder="Leave a comment…"
          />
          {!!mentions.length && (
            <div className="mention-options">
              {mentions.map((id) => (
                <button key={id} type="button" className="btn tinted" disabled={busy}
                  aria-label={'Remove mention for ' + nameOf(project, id)}
                  onClick={() => setMentions(mentions.filter((m) => m !== id))}>
                  @{nameOf(project, id)} ×
                </button>
              ))}
            </div>
          )}
          {invalid && <p role="alert">Remove former members from your mentions.</p>}
          <div className="mention-options">
            {!!choices.length && mentions.length < 10 && (
              <select aria-label="Mention a member" value="" disabled={busy}
                onChange={(e) => setMentions([...mentions, e.target.value])}>
                <option value="" disabled>@ Mention a member</option>
                {choices.map((m) => <option key={m._id} value={m._id}>{m.name}</option>)}
              </select>
            )}
            <button className="btn primary" disabled={busy || invalid || !comment.trim()}>
              <Send size={15} /> Comment
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

export function Mentions({ inbox, pages }) {
  const { projects } = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [error, report] = useState('');
  const url = '/issues/mentions';
  const byId = new Map(projects.map((p) => [p._id, p]));
  const items = pages.items.filter((item) => byId.has(item.issue.project));
  const muted = projects.filter((p) => inbox.data?.muted.includes(p._id));
  async function toggle(id, muted) {
    setBusy(true);
    report('');
    try {
      await api.put(url + '/' + id, { muted });
    } catch (e) {
      report(message(e));
    } finally {
      await cache.invalidateQueries({ queryKey: ['today', 'mentions'] });
      setBusy(false);
    }
  }
  if (inbox.isError)
    return <button className="notice" onClick={() => inbox.refetch()}>Could not load mentions. Retry</button>;
  if (!items.length && !muted.length && !error) return null;
  return (
    <section aria-label="Mentions" data-stream="mentions">
      <h2 tabIndex={-1}>Mentions</h2>
      {error && <p role="alert">{error}</p>}
      <div className="waiting-list">
        {items.map((item) => {
          const project = byId.get(item.issue.project);
          return (
            <div className="mention-row" data-project={project._id} key={item._id}>
              <div>
                <Link data-source={item._id} to={issueLink(item.issue) + '&comment=' + item._id} state={{ fromToday: true }}>
                  <span className="ticket">{item.issue.issueId}</span> {item.issue.title}
                </Link>
                <small>{nameOf(project, item.user)} mentioned you in {project.name} · {when(item.createdAt)}</small>
              </div>
              <button className="btn" disabled={busy} onClick={() => toggle(project._id, true)}>
                Mute project mentions
              </button>
            </div>
          );
        })}
        {pages.more && (
          <div className="mention-row">
            <button className="btn" disabled={pages.loading || busy} onClick={pages.load}>
              {pages.loading ? 'Loading…' : pages.failed ? 'Retry older mentions' : 'Load older mentions'}
            </button>
          </div>
        )}
        {muted.map((project) => (
          <div className="mention-row" key={project._id}>
            <span>Muted in {project.name}</span>
            <button className="btn" disabled={busy} onClick={() => toggle(project._id, false)}>
              Unmute project mentions
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
