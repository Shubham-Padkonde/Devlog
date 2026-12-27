import { useEffect, useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { Search, ArrowUpRight } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { useWorkspace, useDelayed } from '../hooks/data';
import { api, get, message, requestKey } from '../utils/api';
import { available } from '../utils/shortcuts';
import { pathFor, canEdit } from '../utils/config';
import { columns } from '../utils/workflow';
import { useDraftSave } from '../hooks/useDraft';
import { Modal } from './Kit';
import './views.css';

const titles = {
  search: 'Search and commands', projects: 'Switch project', issues: 'Find an issue',
  views: 'Open saved view', assign: 'Assign an issue to me', move: 'Change issue status',
};

// Fetch a single current revision only after an explicit choice. Freeze it
// for the confirmation so a background refresh cannot approve a new edit.
function ConfirmChange({ selected, project, mode, close }) {
  const { user } = useWorkspace();
  const url = '/issues/' + selected._id;
  const [send] = useState(requestKey);
  const [busy, save] = useDraftSave(close);
  const [error, report] = useState('');
  const current = useQuery({
    queryKey: ['command', selected.project, selected._id],
    enabled: canEdit(project, user),
    queryFn: ({ signal }) => get(url, {}, signal),
    gcTime: 0, staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const issue = current.data;
  const allowed = canEdit(project, user) && selected.project === project._id;
  const assign = mode === 'assign';
  const lanes = columns(project);
  const status = lanes.find(c => c.id === issue?.status);
  function submit(e) {
    e.preventDefault();
    const destination = new FormData(e.currentTarget).get('status');
    if (!allowed || !issue || busy || (!assign && !destination)) return;
    report('');
    save(() => assign
      ? send('put', url, { assignee: user._id, expectedVersion: issue.__v })
      : send('post', url + '/move', { status: destination, expectedRevision: issue.projectRevision }),
    () => { close(); toast.success(assign ? 'Issue assigned to you' : 'Status changed'); },
    err => report(message(err)));
  }
  const detail = issue?.project === project?._id && allowed;
  return (
    <Modal label={titles[mode]} close={close} busy={busy}>
      {!allowed ? <p role="alert">You no longer have permission to change this issue.</p>
        : current.isPending ? <p role="status">Checking the latest version…</p>
        : !detail || current.isError ? <p role="alert">Issue unavailable. Close and search again.</p>
        : (
          <form onSubmit={submit}>
            <strong>{project.name} · {issue.issueId}</strong>
            <p className="copy">{issue.title}</p>
            {assign ? <p>Current assignee · {issue.assignee?.name || 'Unassigned'}</p> : (
              <label>Status
                <select name="status" required disabled={busy} defaultValue="" key={issue.projectRevision}>
                  <option value="" disabled>Move from {status?.name || 'current status'}…</option>
                  {lanes.filter(c => c.id !== issue.status).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="actions">
              <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>
              {error && <button type="button" className="btn" disabled={current.isFetching}
                onClick={async () => { await current.refetch(); report(''); }}>Reload issue</button>}
              <button className="btn primary" disabled={busy || current.isFetching ||
                (assign ? issue.assignee?._id === user._id : lanes.length < 2)}>
                {busy ? 'Saving…' : assign ? 'Assign to me' : 'Change status'}
              </button>
            </div>
          </form>
        )}
    </Modal>
  );
}

function Palette({ recent, close }) {
  const { projects, project, create, user, canCreate, open } = useWorkspace();
  const navigate = useNavigate();
  const { pathname, search, state } = useLocation();
  const [value, type] = useState('');
  const [mode, enter] = useState('search');
  const [scope, select] = useState('');
  const [selected, confirm] = useState(null);
  const term = value.trim();
  const q = useDelayed(term);
  const [index, choose] = useState(0);
  const id = useId();
  const byId = new Map(projects.map(p => [p._id, p]));
  const target = byId.get(scope);
  const views = mode === 'views' && !!target;
  const projectList = mode === 'projects' || (mode === 'views' && !target);
  const changing = ['assign', 'move'].includes(mode);
  const root = mode === 'search';
  const query = useQuery({
    queryKey: ['discovery', user._id, q, projects.map(p => [p._id, p.revision]), recent],
    queryFn: async ({ signal }) => (await api.post('/search', { q, recent }, { signal })).data,
    gcTime: 0,
    enabled: !selected && !projectList && !views,
  });
  const saved = useQuery({
    queryKey: ['views', scope],
    queryFn: ({ signal }) => get('/projects/' + scope + '/views', {}, signal),
    enabled: views, gcTime: 0,
  });
  const data = q === term && query.data;
  const matches = text => text.toLowerCase().includes(term.toLowerCase());
  const commandMatch = text => term.toLowerCase().split(/\s+/).every(word =>
    text.toLowerCase().includes(word) || (word === 'views' && text === titles.views));
  const commands = [
    ['Go to Today', '/today'], ['Open Inbox', '/inbox'], ['Open My issues', '/my-issues'],
    ['Browse projects', '/projects'], ['Switch project', () => stage('projects')],
    ['Find an issue', () => stage('issues')], ['Open saved view', () => stage('views', project?._id)],
    ...(canCreate ? [['Create an issue', () => { close(); create(); }]] : []),
    ...(projects.some(p => canEdit(p, user)) ? [
      [titles.assign, () => stage('assign')], [titles.move, () => stage('move')],
    ] : []),
    ['View keyboard shortcuts', () => { close(); open({ type: 'help' }); }],
  ];
  function stage(name, projectId = '') {
    enter(name);
    select(projectId);
    choose(0);
    type('');
    document.getElementById(id + '-search')?.focus();
  }
  function openIssue(issue) {
    if (changing) return confirm({ project: issue.project, _id: issue._id });
    close();
    const board = pathFor(byId.get(issue.project));
    if (board !== pathname) return navigate(board + '?issue=' + issue._id);
    const params = new URLSearchParams(search);
    params.delete('comment');
    params.set('issue', issue._id);
    navigate('?' + params, { state });
  }
  const rows = views
    ? (saved.data?.views || []).filter(view => matches(view.name)).map(view =>
      [target.name + (view.shared ? ' · Shared' : ' · Personal'), view.name, pathFor(target) + '?saved=' + view._id])
    : projectList ? projects.filter(p => matches(p.name)).map(p =>
      ['Project', p.name, mode === 'views' ? () => stage('views', p._id) : pathFor(p)])
    : [
      ...(root ? data?.projects || [] : []).filter(key => byId.has(key)).map(key =>
        ['Project', byId.get(key).name, pathFor(byId.get(key))]),
      ...(data?.issues || []).filter(i => byId.has(i.project) && (!changing || canEdit(byId.get(i.project), user)))
        .map(i => [[i.issueId, i.originalKey && 'Imported ' + i.originalKey, byId.get(i.project).name]
          .filter(Boolean).join(' · '), i.title, () => openIssue(i)]),
      ...(root ? commands.filter(([label]) => commandMatch(label)).map(([label, run]) => ['Command', label, run]) : []),
    ];
  const current = index < rows.length ? index : 0;
  function go(action) {
    if (typeof action !== 'string') return action();
    close();
    navigate(action);
  }
  function keys(e) {
    if (!rows.length || e.nativeEvent.isComposing || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key === 'Enter' && !e.repeat) {
      e.preventDefault();
      go(rows[current][2]);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = (current + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
      choose(next);
      document.getElementById(id + '-' + next)?.scrollIntoView({ block: 'nearest' });
    }
  }
  if (selected) return <ConfirmChange selected={selected} project={byId.get(selected.project)} mode={mode} close={close} />;
  const source = views ? saved : query;
  const unavailable = !projectList && source.isError;
  const loading = !projectList && (views ? saved.isPending : !data);
  return (
    <Modal label={titles[mode]} close={close}>
      {!root && <div className="command-back">
        <button className="btn" onClick={() => stage('search')}>All commands</button>
        {views && <button className="btn" onClick={() => stage('views')}>Choose project</button>}
      </div>}
      <input data-focus role="combobox" aria-label="Search all projects" aria-expanded="true"
        aria-autocomplete="list" aria-controls={id} aria-activedescendant={rows.length ? id + '-' + current : undefined}
        placeholder={projectList ? 'Project name' : views ? 'View name' : 'Issue ID, title, project, label or person'} maxLength={80}
        id={id + '-search'} value={value} onChange={(e) => { choose(0); type(e.target.value); }} onKeyDown={keys} />
      <small role="status">
        {unavailable ? 'Search unavailable.' : loading ? 'Searching…' : !rows.length ? 'No matches.'
          : projectList ? 'Choose a project.' : views ? 'Choose a saved view.'
          : term ? 'Use ↑ ↓ to choose and Enter to open.' : recent.length ? 'Recently opened' : 'Recently updated'}
      </small>
      {unavailable && <button className="btn" onClick={() => source.refetch()}>Retry search</button>}
      <div className="command-list" role="listbox" id={id} aria-label="Search results">
        {rows.map(([detail, title, action], n) => (
          <button key={id + '-' + n} role="option" tabIndex={-1} id={id + '-' + n}
            aria-selected={current === n} onClick={() => go(action)}>
            <span><small>{detail}</small>{title}</span><ArrowUpRight size={16} />
          </button>
        ))}
      </div>
    </Modal>
  );
}

export default function CommandSearch() {
  const [recent, show] = useState(null);
  const { recentIssues } = useWorkspace();
  useEffect(() => {
    function keys(e) {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== 'k' || !available(e)) return;
      e.preventDefault();
      show(recentIssues.current.map(r => r.issue));
    }
    const dismiss = () => show(null);
    window.addEventListener('popstate', dismiss);
    window.addEventListener('keydown', keys);
    return () => {
      window.removeEventListener('popstate', dismiss);
      window.removeEventListener('keydown', keys);
    };
  }, [recentIssues]);
  return (
    <>
      <button className="btn command-trigger" aria-label="Search and commands"
        aria-keyshortcuts="Control+k Meta+k" title="Search and commands (Ctrl or ⌘ + K)"
        onClick={() => show(recentIssues.current.map(r => r.issue))}>
        <Search size={15} /><span>Search</span>
      </button>
      {recent && <Palette close={() => show(null)} recent={recent} />}
    </>
  );
}
