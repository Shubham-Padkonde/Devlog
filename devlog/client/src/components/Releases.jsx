import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { CalendarDays, Copy, Pencil, Plus, TriangleAlert } from 'lucide-react';
import { useDelayed } from '../hooks/data';
import { useDraftSave } from '../hooks/useDraft';
import { get, refresh, requestKey, message } from '../utils/api';
import { canEdit } from '../utils/config';
import { issueLink, nameOf } from '../utils/handoff';
import { Avatar, Empty, Failure, Modal, Skeleton, Status } from './Kit';
import './releases.css';

const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });

function ReleaseDialog({ project, url, draft, close, select }) {
  const [busy, save] = useDraftSave(close);
  const [send] = useState(requestKey);
  const [error, setError] = useState('');
  const { release, revision } = draft;
  const title = release ? 'Edit release' : 'New release';
  function submit(e) {
    e.preventDefault();
    setError('');
    const values = Object.fromEntries(new FormData(e.currentTarget));
    save(
      () => send('post', url, {
        action: release ? 'edit' : 'create', release: release?._id, expectedRevision: revision, ...values,
      }),
      ({ id }) => {
        close();
        select(id);
        toast.success(release ? 'Release updated' : 'Release created');
      },
      err => setError(err.response?.status === 409
        ? 'Your project changed. Close this form and check the latest release before trying again.'
        : message(err))
    );
  }
  return (
    <Modal label={title} busy={busy} close={close}>
      <form onSubmit={submit}>
        <label>Release name
          <input required data-focus name="name" maxLength={90} defaultValue={release?.name} />
        </label>
        <label>Description
          <textarea name="description" maxLength={2000} defaultValue={release?.description} />
        </label>
        <label>Release owner
          <select name="owner" defaultValue={release?.owner ?? project.createdBy} required>
            {project.members.filter(m => canEdit(project, m)).map(m => (
              <option key={m._id} value={m._id}>{m.name}</option>
            ))}
          </select>
        </label>
        <label>Target date (UTC)
          <input required type="date" name="targetDate" max="9999-12-31" defaultValue={release?.targetDate} />
        </label>
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="btn" onClick={close} disabled={busy}>Cancel</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : release ? 'Save release' : 'Create release'}</button>
        </div>
      </form>
    </Modal>
  );
}

function ReleaseNotes({ release, data }) {
  const [manual, setManual] = useState('');
  async function copyNotes() {
    const notes = [release.name, ...data.items.map(item =>
      item.issueId + ' · ' + item.title + ' ' + new URL(issueLink(item), location.origin).href
    )].join('\n');
    try {
      await navigator.clipboard.writeText(notes);
      toast.success('Release notes copied');
    } catch {
      setManual(notes);
    }
  }
  return (
    <section className="release-notes" aria-label="Generated release notes">
      <div className="release-line">
        <h2>{release.name} · {data.total} completed</h2>
        {data.items.length > 0 && <button className="btn" onClick={copyNotes}>
          <Copy size={15} />{data.total > data.pageSize ? 'Copy this page' : 'Copy notes'}
        </button>}
      </div>
      <p>Generated from current Done issues. Reopened issues and historical import completions are excluded.</p>
      {manual && <label>Copy the text below
        <textarea readOnly value={manual} onFocus={e => e.target.select()} />
      </label>}
      {data.items.length ? <ul>{data.items.map(item => (
        <li key={item._id}><Link to={issueLink(item)}>{item.issueId} · {item.title}</Link></li>
      ))}</ul> : <p>No completed work on this page.</p>}
    </section>
  );
}

function ReleaseItems({ items, project, mode, editable, assign, busy }) {
  const [selected, choose] = useState([]);
  const adding = mode === 'available';
  const all = selected.length === items.length;
  function toggle(id) {
    choose(selected.includes(id) ? selected.filter(key => key !== id) : [...selected, id]);
  }
  if (!items.length) return <Empty title={adding ? 'No unassigned release work found' :
    mode === 'blocked' ? 'No blocked issues found' : 'No issues found'}
    detail="Try a different search or check another view." />;
  return (
    <>
      {editable && (
        <div className="release-line release-select">
          <label>
            <input type="checkbox" checked={all} disabled={busy}
              onChange={() => choose(all ? [] : items.map(i => i._id))} />
            Select page
          </label>
          <button className={'btn' + (adding ? ' primary' : '')} disabled={!selected.length || busy}
            onClick={() => assign(items.filter(item => selected.includes(item._id)))}>
            {busy ? 'Saving…' : (adding ? 'Add to release' : 'Remove from release') + ' (' + selected.length + ')'}
          </button>
        </div>
      )}
      <ul className="release-items">
        {items.map(item => (
          <li key={item._id}>
            {editable && <input type="checkbox" aria-label={'Select ' + item.issueId}
              disabled={busy} checked={selected.includes(item._id)} onChange={() => toggle(item._id)} />}
            <div>
              <Link to={issueLink(item)}><span>{item.issueId}</span>{item.title}</Link>
              {item.blockers.map(blocker => (
                <p key={blocker._id}>
                  <strong>Blocked by </strong>
                  <Link to={issueLink(blocker)}>{blocker.issueId} · {blocker.title}</Link>
                  {blocker.assignee && ' · ' + nameOf(project, blocker.assignee)}
                </p>
              ))}
            </div>
            <small>{item.type || 'Task'}</small>
            <Status value={item.category || item.status}
              name={project.workflow?.find(column => column.id === item.status)?.name} />
          </li>
        ))}
      </ul>
    </>
  );
}

function ReleaseScope({ project, release, revision, editable, url }) {
  const [mode, setMode] = useState('scope');
  const [page, setPage] = useState(1);
  const [input, setInput] = useState('');
  const q = useDelayed(input.trim());
  const [busy, save] = useDraftSave();
  const [send] = useState(requestKey);
  const [error, report] = useState('');
  const notes = mode === 'notes';
  const params = notes ? { revision, page } : { revision, page, mode, q };
  const endpoint = url + '/' + release._id + (notes ? '/notes' : '/items');
  const query = useQuery({
    queryKey: ['issues', project._id, 'release', endpoint, params],
    queryFn: ({ signal }) => get(endpoint, params, signal),
    gcTime: 0,
  });
  function show(next) {
    setMode(next);
    setInput('');
    setPage(1);
    report('');
  }
  function assign(selected) {
    const adding = mode === 'available';
    report('');
    save(
      () => send('post', url, {
        action: 'assign', expectedRevision: revision, release: adding ? release._id : null,
        items: selected.map(item => ({ id: item._id, expectedVersion: item.__v })),
      }),
      () => {
        show('scope');
        toast.success(adding ? 'Added to release' : 'Removed from release');
      },
      err => report(message(err))
    );
  }
  const data = query.data;
  const modes = { scope: 'Scope (' + release.total + ')', blocked: 'Blocked (' + release.blocked + ')', notes: 'Release notes' };
  return (
    <section className="release-scope" aria-label="Release work">
      <div className="release-line release-options">
        {Object.entries(modes).map(([key, label]) => (
          <button key={key} disabled={busy} aria-pressed={key === mode} onClick={() => show(key)}>{label}</button>
        ))}
        {editable && <button className="btn" aria-pressed={mode === 'available'} disabled={busy}
          onClick={() => show('available')}><Plus size={15} />Add issues</button>}
      </div>
      {!notes && <div className="release-find">
        <input type="search" aria-label="Find release issues" maxLength={80} value={input}
          placeholder="Search by title, DevLog or Jira key" disabled={busy}
          onChange={e => { setInput(e.target.value); setPage(1); }} />
        {mode === 'available' && <p>Issues without a release. Add epics and their children separately.</p>}
      </div>}
      {error && <p role="alert">{error}</p>}
      {query.isError ? <Failure message="Could not load the latest issues." retry={refresh} /> :
        query.isPending || (!notes && input.trim() !== q) ? <Skeleton /> : (
        <>
          {notes ? <ReleaseNotes key={revision + ':' + page} release={release} data={data} /> :
            <ReleaseItems key={JSON.stringify(params)} items={data.items}
              {...{ project, mode, editable, assign, busy }} />}
          {(data.total > data.pageSize || page > 1) && (
            <div className="release-line release-pager">
              <button className="btn" disabled={page === 1 || busy} onClick={() => setPage(page - 1)}>Previous</button>
              <span aria-live="polite">Page {page} · {data.total} results</span>
              <button className="btn" disabled={page * data.pageSize >= data.total || busy}
                onClick={() => setPage(page + 1)}>Next</button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export default function Releases({ project, user }) {
  const [params, change] = useSearchParams();
  const [draft, setDraft] = useState(null);
  const url = '/projects/' + project._id + '/releases';
  const query = useQuery({
    queryKey: ['issues', project._id, 'release'],
    queryFn: ({ signal }) => get(url, {}, signal),
    refetchOnMount: 'always',
    gcTime: 0,
  });
  if (query.isPending) return <Skeleton />;
  if (query.isError) return <Failure message="Could not load releases." retry={refresh} />;
  const { releases, projectRevision: revision } = query.data;
  const selected = params.get('release');
  const current = selected ? releases.find(r => r._id === selected) : releases[0];
  const owner = project.createdBy === user._id;
  const ready = current?.total > 0 && current.done === current.total;
  const select = id => change({ tab: 'releases', release: id });
  return (
    <section className="release-view">
      <div className="release-line">
        <h1>Releases</h1>
        {owner && <button className="btn primary" onClick={() => setDraft({ revision })}>
          <Plus size={15} />New release
        </button>}
      </div>
      {current ? (
        <>
          <section className="release-overview" aria-label="Release overview">
            <div className="release-name">
              <select aria-label="Release" value={current._id} onChange={e => select(e.target.value)}>
                {releases.map(r => <option key={r._id} value={r._id}>{r.name} · {r.targetDate}</option>)}
              </select>
              {owner && <button className="icon-btn" aria-label="Edit release" title="Edit release"
                onClick={() => setDraft({ release: current, revision })}><Pencil /></button>}
            </div>
            <div className="release-progress">
              <div className="release-line">
                <strong>{current.done} of {current.total} done</strong>
                {current.overdue ? <strong className="release-late"><TriangleAlert size={15} />Overdue</strong> :
                  ready ? <strong>Ready</strong> : <span>{current.total - current.done} open</span>}
              </div>
              <progress aria-label="Release completion" value={current.done} max={current.total || 1} />
            </div>
            <div className="release-byline">
              <Avatar user={project.members.find(m => m._id === current.owner)} size={23} />
              <span>Owner · {nameOf(project, current.owner)}</span>
              <span><CalendarDays size={15} />Target {date.format(new Date(current.targetDate))} UTC</span>
            </div>
            {current.description && <p>{current.description}</p>}
          </section>
          <ReleaseScope key={current._id} release={current} project={project} revision={revision}
            editable={canEdit(project, user)} url={url} />
        </>
      ) : selected && !query.isFetching ? (
        <Empty title="Release unavailable" detail="This link does not match a release in this project."
          label="All releases" action={() => change({ tab: 'releases' })} />
      ) : query.isFetching ? <Skeleton /> : (
        <Empty title="No releases yet" detail={owner
          ? 'Create a release to group issues and epics, monitor blockers and generate notes from completed work.'
          : 'The project owner can create a release milestone.'} />
      )}
      {draft && owner && <ReleaseDialog {...{ project, url, draft, select }} close={() => setDraft(null)} />}
    </section>
  );
}
