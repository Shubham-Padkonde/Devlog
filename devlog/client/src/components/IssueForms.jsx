import { lazy, Suspense, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link2, Pencil, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useDraft, useDraftSave } from '../hooks/useDraft';
import { when } from '../utils/handoff';
import { useRecentIssue } from '../hooks/useToday';
import { useWorkspace } from '../hooks/data';
import Relations from './Relations';
import { columns, labelsOf, tags } from '../utils/workflow';
import { priorities, pathFor, canEdit } from '../utils/config';
import { get, message, refresh, requestKey } from '../utils/api';
import Discussion from './Discussion';
import Reviews from './Reviews';
import { Modal, Avatar, Conflicts, Failure, Skeleton, Priority, Tag } from './Kit';

const Development = lazy(() => import('./Development'));

function Fields({ draft, update, members, project, create }) {
  const bind = (name) => ({
    value: draft[name] || '',
    onChange: (e) => update(name, name === 'assignee' ? e.target.value || null : e.target.value),
  });
  const details = (
    <>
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
              {!draft.status && <option value="" disabled>Choose a status</option>}
              {columns(project).map(({ id: k, name: v }) => (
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
            {draft.assignee && !members.some((m) => m._id === draft.assignee) && (
              <option value={draft.assignee} disabled>
                Former member
              </option>
            )}
            {members.map((m) => (
              <option key={m._id} value={m._id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Type
          <select {...bind('type')}>
            {['Task', 'Bug', 'Story', 'Epic'].map((type) => (
              <option key={type}>{type}</option>
            ))}
          </select>
        </label>
        <label>
          Due date
          <input type="date" {...bind('due')} />
        </label>
      </div>
      <div role="group" aria-label="Labels" className="issue-labels">
        <span>Labels</span>
        {labelsOf(project).map((label) => {
          const selected = (draft.labels || []).includes(label);
          return (
            <button
              type="button"
              className="btn"
              aria-pressed={selected}
              key={label}
              onClick={() =>
                update(
                  'labels',
                  selected ? draft.labels.filter((l) => l !== label) : [...(draft.labels || []), label]
                )
              }
            >
              {label}
            </button>
          );
        })}
      </div>
    </>
  );
  return (
    <>
      <label>
        Title
        <input data-focus required maxLength={200} placeholder="What needs to be done?" {...bind('title')} />
      </label>
      {create ? (
        <details className="issue-details">
          <summary>Details</summary>
          {details}
        </details>
      ) : (
        details
      )}
    </>
  );
}
function DraftStatus({ busy }) {
  const { connection } = useWorkspace();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!busy) return;
    const timeout = setTimeout(() => setSlow(true), 2500);
    return () => { clearTimeout(timeout); setSlow(false); };
  }, [busy]);
  if (connection === 'Offline') return <p role="status">Offline. Keep editing in this tab and reconnect to save.</p>;
  return busy && slow ? <p role="status">Still waiting for confirmation. Please keep this tab open.</p> : null;
}

export function CreateIssue({ initial, close }) {
  const { projects: all, user, drafts, recentKey } = useWorkspace();
  const projects = all.filter((p) => canEdit(p, user));
  const [projectId, select] = useState(initial.p?._id || projects[0]?._id);
  const project = projects.find((p) => p._id === projectId);
  const firstStatus = (p, key) =>
    columns(p).find((c) => c.id === key)?.id ||
    columns(p).find((c) => c.category === 'backlog')?.id ||
    columns(p).find((c) => c.category !== 'done')?.id || '';
  function read(p, status) {
    const previous = drafts.create.get(p?._id);
    return previous ? { ...previous, restored: true } : {
      draft: { priority: 'medium', type: 'Task', status: firstStatus(p, status), title: '' },
      send: requestKey(),
    };
  }
  const [entry, show] = useState(() => read(project, initial.status));
  const { draft, send, restored } = entry;
  function update(name, value) {
    const next = { ...entry, draft: { ...draft, [name]: value } };
    drafts.create.set(projectId, next);
    show(next);
  }
  const [busy, save] = useDraftSave(close);
  const [error, report] = useState('');
  useEffect(() => {
    if (!project) close();
  }, [project, close]);
  if (!project) return null;
  function submit(e) {
    e.preventDefault();
    if (!navigator.onLine) return report('Offline. Your draft is here. Reconnect, then choose Create issue again.');
    if (!draft.status) return report('Choose a status or ask the owner to add an open column in Workflow.');
    if (!columns(project).some(c => c.id === draft.status))
      return report('The workflow changed. Select a current status in Details.');
    if (draft.assignee && !canEdit(project, draft.assignee))
      return report('Choose a current project member.');
    if (!draft.title.trim()) return report('A title is required.');
    report('');
    save(
      async () => {
        const saved = await send('post', '/issues', { ...draft, projectId, assignee: draft.assignee || null });
        if (!saved?._id) throw Error();
        if (drafts.create.get(projectId)?.draft === draft) drafts.create.delete(projectId);
        return saved;
      },
      (saved) => {
        localStorage.setItem(recentKey, projectId);
        close();
        toast.success(
          <a href={pathFor(project) + '?issue=' + saved._id}>{saved.issueId} created · Open issue</a>
        );
      },
      (err) => report(message(err))
    );
  }
  return (
    <Modal label="New issue" close={close} busy={busy}>
      <form onSubmit={submit}>
        <fieldset disabled={busy}>
          <label>
            Project
            <select
              value={projectId}
              onChange={(e) => {
                const next = projects.find(p => p._id === e.target.value);
                select(next._id);
                report('');
                show(read(next));
              }}
            >
              {projects.map((p) => (
                <option key={p._id} value={p._id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {!draft.status && (
            <p role="status">This workflow has only completed columns. The owner can add an open column in Workflow.</p>
          )}
          <Fields
            draft={draft}
            update={update}
            project={project}
            members={project.members.filter((m) => canEdit(project, m))}
            create
          />
          {restored && <p className="draft-note" role="status">Draft restored for this project.</p>}
          <small>Close or press Esc to keep a draft in this tab. Cancel discards it.</small>
          <DraftStatus busy={busy} />
          {error && <p role="alert">{error}</p>}
          <div className="actions">
            <button className="btn" type="button" onClick={() => { drafts.create.delete(projectId); close(); }}>
              Cancel
            </button>
            <button className="btn primary" disabled={busy || !project}>
              {busy ? 'Saving…' : 'Create issue'}
            </button>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}

export function IssueDrawer({ id, close }) {
  const { project, user, drafts } = useWorkspace();
  const viewer = !canEdit(project, user);
  const url = '/issues/' + id;
  const detail = useQuery({
    queryKey: ['detail', project._id, id],
    queryFn: ({ signal }) => get(url, {}, signal),
    retry: false,
    refetchOnMount: 'always',
    gcTime: 0,
  });
  const issue = detail.data;
  useRecentIssue(issue, detail.isSuccess && !detail.isFetching && issue?.project === project._id);
  useEffect(() => {
    if ([403, 404].includes(detail.error?.response?.status)) {
      drafts.edit.delete(id);
      if (!issue) return;
      toast.error('This issue is no longer available.');
      close();
    }
  }, [close, issue, detail.error, drafts, id]);
  const [editing, setEditing] = useState(false);
  const [development, expand] = useState(false);
  const editor = useDraft({
    title: issue?.title,
    description: issue?.description || '',
    due: issue?.due || '',
    priority: issue?.priority,
    labels: issue ? tags(issue) : [],
    type: issue?.type || 'Task',
    assignee: issue?.assignee?._id || null,
  }, viewer ? undefined : { store: drafts.edit, id, project: project._id });
  const [copy, setCopy] = useState(false);
  const [deleting, confirm] = useState(null);
  const [busy, run] = useDraftSave();
  const [error, report] = useState('');
  const [send] = useState(requestKey);
  function save(method, endpoint, body, done, request = send) {
    report('');
    run(
      () => request(method, endpoint, body),
      done,
      (e) => {
        if (method === 'delete' && e.response?.status === 409) confirm(null);
        report(message(e));
        refresh();
      }
    );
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
  if (!issue || [403, 404].includes(detail.error?.response?.status) || issue.project !== project._id)
    return (
      <Modal drawer label="Issue unavailable" close={close}>
        <Failure message="Check the link or try again." retry={detail.refetch} />
      </Modal>
    );
  function edit() {
    confirm(null);
    report('');
    setEditing(true);
  }
  const invalidAssignee =
    editor.values.assignee && !canEdit(project, editor.values.assignee);
  function finish() {
    editor.reset();
    setEditing(false);
  }
  return (
    <Modal drawer label={issue.issueId} close={close} busy={busy}>
      {editing && !viewer ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!navigator.onLine) return report('Offline. Your edit is here. Reconnect, review any conflicts and choose Save changes again.');
            if (editor.canSave && !busy && !invalidAssignee)
              save('put', url, { ...editor.patch, expectedVersion: issue.__v }, finish);
          }}
        >
          <fieldset disabled={busy}>
            <Fields
              draft={editor.values}
              update={editor.change}
              project={project}
              members={project.members.filter((m) => canEdit(project, m))}
            />
            <DraftStatus busy={busy} />
            {editor.dirty && <small>Close to keep this edit in this tab. Cancel discards it.</small>}
            {!editor.dirty && error && <p role="status">Your fields already match the latest server copy.</p>}
            <Conflicts editor={editor} members={project.members} />
            {invalidAssignee && <p role="alert">This member left the project. Choose another assignee.</p>}
          </fieldset>
          <div className="actions">
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() => {
                finish();
                report('');
              }}
            >
              Cancel
            </button>
            <button className="btn primary" disabled={busy || !editor.canSave || !!invalidAssignee}>
              Save changes
            </button>
          </div>
        </form>
      ) : (
        <>
          <h1>{issue.title}</h1>
          {editor.dirty && !viewer && <p role="status">You have an unsaved draft. Choose Edit to resume.</p>}
          <div className="issue-actions">
            {!viewer && (
              <button className="btn" disabled={busy} onClick={edit}>
                <Pencil size={15} />
                Edit
              </button>
            )}
            <button className="btn" onClick={copyLink}>
              <Link2 size={16} />
              Copy link
            </button>
            {user._id === project.createdBy && (
              <button
                className="icon-btn danger"
                aria-label="Delete issue"
                disabled={busy || deleting !== null}
                onClick={() => {
                  report('');
                  confirm(issue.__v);
                }}
              >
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
          {deleting !== null && (
            <div className="conflict">
              Delete this issue and its comments?
              <div className="actions">
                <button className="btn" disabled={busy} onClick={() => confirm(null)}>
                  Cancel
                </button>
                <button
                  className="btn danger"
                  disabled={busy}
                  onClick={() => save('delete', url, { expectedVersion: deleting }, close)}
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
              disabled={busy || viewer}
              onChange={(e) =>
                save('post', url + '/move', {
                  status: e.target.value,
                  expectedRevision: issue.projectRevision,
                })
              }
            >
              {columns(project).map(({ id: k, name: v }) => (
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
            <span>Type</span>
            <span>{issue.type || 'Task'}</span>
            <span>Labels</span>
            <div>
              {tags(issue).map((l) => (
                <Tag key={l} value={l} />
              ))}
              {!tags(issue).length && 'None'}
            </div>
            <span>Due date</span>
            <time>{issue.due || 'No due date'}</time>
            <span>Reporter</span>
            <strong>
              {issue.reporterMapped === false
                ? (issue.sourceReporter || issue.sourceReporterId || 'Unmapped') + (issue.originalKey ? ' · Jira' : '')
                : issue.reporter?.name || 'Unknown'}
            </strong>
          </div>
          {issue.originalKey && (
            <details className="jira-origin">
              <summary>Jira history · {issue.originalKey}</summary>
              <p>Names and dates from the CSV are historical. They do not represent activity in DevLog.</p>
              <dl>
                <dt>Assignee</dt><dd>{issue.sourceAssignee || (issue.sourceAssigneeId ? 'Unknown name' : 'Unassigned')}</dd>
                {issue.sourceAssigneeId && <><dt>Assignee ID</dt><dd>{issue.sourceAssigneeId}</dd></>}
                <dt>Reporter</dt><dd>{issue.sourceReporter || 'Unknown'}</dd>
                {issue.sourceReporterId && <><dt>Reporter ID</dt><dd>{issue.sourceReporterId}</dd></>}
                {[['Created', issue.sourceCreated], ['Updated', issue.sourceUpdated], ['Resolved', issue.sourceResolved]]
                  .map(([label, value]) => value && (
                    <div key={label}>
                      <dt>{label}</dt><dd><time dateTime={value}>{when(value)}</time></dd>
                    </div>
                  ))}
              </dl>
            </details>
          )}
          <h2 className="issue-heading">Description</h2>
          <p className="copy">{issue.description || 'No description yet.'}</p>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {!editing && <Relations issue={issue} save={save} busy={busy} readOnly={viewer} />}
      {!editing && !project.sample && (
        <details className="issue-development" open={development} onToggle={e => expand(e.currentTarget.open)}>
          <summary className="issue-heading">Development</summary>
          {development && (
            <Suspense fallback={<p role="status">Loading development…</p>}>
              <Development key={issue._id} project={project} issue={issue} viewer={viewer} />
            </Suspense>
          )}
        </details>
      )}
      {!editing && <Reviews issue={issue} busy={busy} save={save} />}
      <div hidden={editing}>
        <Discussion issue={issue} busy={busy} save={save} readOnly={viewer} />
      </div>
    </Modal>
  );
}
