import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link2, Pencil, Trash2, Send } from 'lucide-react';
import toast from 'react-hot-toast';
import { useWorkspace } from '../hooks/data';
import { statuses, priorities, labels, pathFor } from '../utils/config';
import { get, message, refresh, requestKey } from '../utils/api';
import { Modal, Avatar, Failure, Skeleton, Priority, Tag } from './Kit';

function Fields({ draft, update, members, create }) {
  const bind = (name) => ({
    value: draft[name] || '',
    onChange: (e) => update({ ...draft, [name]: e.target.value }),
  });
  return (
    <>
      <label>
        Title
        <input
          data-focus
          required
          maxLength={200}
          placeholder="What needs to be done?"
          {...bind('title')}
        />
      </label>
      <label>
        Description
        <textarea
          placeholder="Add context or acceptance criteria…"
          maxLength={6000}
          {...bind('description')}
        />
      </label>
      <div className="field-grid">
        {create && (
          <label>
            Status
            <select {...bind('status')}>
              {Object.entries(statuses).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Priority
          <select {...bind('priority')}>
            {Object.entries(priorities).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Assignee
          <select {...bind('assignee')}>
            <option value="">Unassigned</option>
            {members.map((m) => (
              <option key={m._id} value={m._id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Label
          <select {...bind('label')}>
            <option value="">No label</option>
            {labels.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </label>
        <label>
          Due date
          <input type="date" {...bind('due')} />
        </label>
      </div>
    </>
  );
}
export function CreateIssue({ initial, close }) {
  const { projects } = useWorkspace();
  const [projectId, select] = useState(initial.p?._id || projects[0]?._id);
  const project = projects.find((p) => p._id === projectId) || initial.p;
  const [draft, update] = useState({ priority: 'medium', status: initial.status || 'backlog', title: '' });
  const [busy, setBusy] = useState(false);
  const [error, report] = useState('');
  const [send] = useState(requestKey);
  async function submit(e) {
    e.preventDefault();
    if (!draft.title.trim()) return report('A title is required.');
    setBusy(true);
    try {
      const saved = await send('post', '/issues', {
        ...draft,
        projectId,
        assignee: draft.assignee || null,
      });
      if (!saved?._id) throw Error();
      close();
      toast.success(
        <a href={pathFor(project) + '?issue=' + saved._id}>{saved.issueId} created · Open issue</a>
      );
    } catch (err) {
      report(message(err));
      setBusy(false);
    }
  }
  return (
    <Modal label="New issue" close={close}>
      <form onSubmit={submit}>
        <label>
          Project
          <select
            value={projectId}
            onChange={(e) => {
              select(e.target.value);
              update({ ...draft, assignee: null });
            }}
          >
            {projects.map((p) => (
              <option key={p._id} value={p._id}>
                {p.name}
              </option>
            ))}
            {project && !projects.some((p) => p._id === projectId) && (
              <option value={projectId}>{project.name}</option>
            )}
          </select>
        </label>
        <Fields draft={draft} update={update} members={project?.members || []} create />
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <button className="btn" type="button" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !project}>
            {busy ? 'Saving…' : 'Create issue'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function IssueDrawer({ id, close }) {
  const { project, user, live } = useWorkspace();
  const url = '/issues/' + id;
  const detail = useQuery({
    queryKey: ['detail', project._id, id],
    queryFn: ({ signal }) => get(url, {}, signal),
    retry: false,
    refetchInterval: live ? false : 30000,
  });
  const issue = detail.data;
  useEffect(() => {
    if (issue && detail.error?.response?.status === 404) {
      toast.error('This issue is no longer available.');
      close();
    }
  }, [close, issue, detail.error]);
  const [draft, update] = useState(null);
  const [comment, type] = useState('');
  const [copy, setCopy] = useState(false);
  const [deleting, confirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, report] = useState('');
  const [send] = useState(requestKey);
  async function save(method, endpoint, body, done) {
    setBusy(true);
    report('');
    try {
      await send(method, endpoint, body);
      done?.();
    } catch (e) {
      report(message(e));
      refresh();
    } finally {
      setBusy(false);
    }
  }
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(location.href);
      toast.success('Link copied');
    } catch {
      setCopy(true);
    }
  }
  if (detail.isPending)
    return (
      <Modal drawer label="Loading issue" close={close}>
        <Skeleton />
      </Modal>
    );
  if (detail.isError || issue?.project !== project._id)
    return (
      <Modal drawer label="Issue unavailable" close={close}>
        <Failure message="Check the link or try again." retry={detail.refetch} />
      </Modal>
    );
  function edit() {
    const { title, description, priority, label, due, __v } = issue;
    update({
      title,
      description,
      priority,
      label,
      due,
      assignee: issue.assignee?._id || null,
      expectedVersion: __v,
    });
  }
  const conflict = draft && draft.expectedVersion !== issue.__v;
  return (
    <Modal drawer label={issue.issueId} close={close}>
      {draft ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save('put', url, { ...draft, assignee: draft.assignee || null }, () => update(null));
          }}
        >
          <Fields draft={draft} update={update} members={project.members} />
          {conflict && (
            <div className="conflict">
              <p>Someone updated this issue. Your draft is still here.</p>
              <details>
                <summary>Review latest version</summary>
                <strong>{issue.title}</strong>
                <p>{issue.description}</p>
                <p>
                  {issue.priority} · {issue.assignee?.name || 'Unassigned'} · {issue.due} · {issue.label}
                </p>
              </details>
              <button className="btn" type="button" onClick={edit}>
                Reload
              </button>
              <button
                className="btn"
                type="button"
                onClick={() => update({ ...draft, expectedVersion: issue.__v })}
              >
                Keep my draft
              </button>
            </div>
          )}
          <div className="actions">
            <button
              className="btn"
              type="button"
              onClick={() => {
                update(null);
                report('');
              }}
            >
              Cancel
            </button>
            <button className="btn primary" disabled={busy || conflict}>
              Save changes
            </button>
          </div>
        </form>
      ) : (
        <>
          <h1>{issue.title}</h1>
          <div className="issue-actions">
            <button className="btn" onClick={edit}>
              <Pencil size={15} />
              Edit
            </button>
            <button className="btn" onClick={copyLink}>
              <Link2 size={16} />
              Copy link
            </button>
            {user._id === project.createdBy && (
              <button className="icon-btn danger" aria-label="Delete issue" onClick={() => confirm(true)}>
                <Trash2 />
              </button>
            )}
          </div>
          {copy && (
            <input
              aria-label="Issue link"
              readOnly
              onFocus={(e) => e.target.select()}
              value={location.href}
            />
          )}
          {deleting && (
            <div className="conflict">
              Delete this issue and its comments?
              <div className="actions">
                <button className="btn" onClick={() => confirm(false)}>
                  Cancel
                </button>
                <button
                  className="btn danger"
                  disabled={busy}
                  onClick={() => save('delete', url, undefined, close)}
                >
                  Delete
                </button>
              </div>
            </div>
          )}
          <div className="properties">
            <label htmlFor="change-status">Status</label>
            <select
              id="change-status"
              value={issue.status}
              disabled={busy}
              onChange={(e) =>
                save('post', url + '/move', { status: e.target.value, expectedRevision: project.revision })
              }
            >
              {Object.entries(statuses).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <span>Priority</span>
            <Priority value={issue.priority} />
            <span>Assignee</span>
            <strong>
              <Avatar user={issue.assignee} size={24} />
              {issue.assignee?.name || 'Unassigned'}
            </strong>
            <span>Label</span>
            <div>
              <Tag value={issue.label} />
              {!issue.label && 'None'}
            </div>
            <span>Due date</span>
            <time>{issue.due || 'No due date'}</time>
            <span>Reporter</span>
            <strong>{issue.reporter?.name || 'Unknown'}</strong>
          </div>
          <h3>Description</h3>
          <p className="copy">{issue.description || 'No description yet.'}</p>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {!draft && (
        <>
          <h3>Comments · {issue.comments.length}</h3>
          {issue.comments.map((c) => (
            <div className="comment" key={c._id}>
              <Avatar user={c.user} />
              <div>
                <strong>{c.user?.name}</strong>
                <small>{new Date(c.createdAt).toLocaleDateString()}</small>
                <p className="copy">{c.text}</p>
              </div>
            </div>
          ))}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              save('post', url + '/comments', { text: comment }, () => type(''));
            }}
          >
            <textarea
              aria-label="Comment"
              required
              maxLength={6000}
              value={comment}
              onChange={(e) => type(e.target.value)}
              placeholder="Leave a comment…"
            />
            <button className="btn primary" disabled={busy || !comment.trim()}>
              <Send size={15} />
              Comment
            </button>
          </form>
        </>
      )}
    </Modal>
  );
}
