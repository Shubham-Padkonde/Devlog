import { useEffect, useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { Search, ArrowUpRight } from 'lucide-react';
import { useWorkspace, useDelayed } from '../hooks/data';
import { api } from '../utils/api';
import { pathFor } from '../utils/config';
import { Modal } from './Kit';
import './views.css';

function Palette({ recent, close }) {
  const { projects, create, user, canCreate } = useWorkspace();
  const navigate = useNavigate();
  const { pathname, search, state } = useLocation();
  const [value, type] = useState('');
  const term = value.trim();
  const q = useDelayed(term);
  const [index, choose] = useState(0);
  const id = useId();
  const query = useQuery({
    queryKey: ['discovery', user._id, q, projects.map((p) => [p._id, p.revision]), recent],
    queryFn: async ({ signal }) => (await api.post('/search', { q, recent }, { signal })).data,
    gcTime: 0,
  });
  const byId = new Map(projects.map((p) => [p._id, p]));
  const actions = [
    ['Go to Today', '/today'], ['Open My issues', '/my-issues'], ['Browse projects', '/projects'],
    ...(canCreate ? [['Create an issue', () => create()]] : []),
  ].filter(([label]) => label.toLowerCase().includes(term.toLowerCase()));
  const data = q === term && query.data;
  function openIssue(issue) {
    const target = pathFor(byId.get(issue.project));
    if (target !== pathname) return navigate(target + '?issue=' + issue._id);
    // Keep the current board's sort, filters, saved view and private search.
    const params = new URLSearchParams(search);
    params.delete('comment');
    params.set('issue', issue._id);
    navigate('?' + params, { state });
  }
  const rows = [
    ...(data?.projects || []).filter((key) => byId.has(key)).map((key) =>
      ['Project', byId.get(key).name, pathFor(byId.get(key))]),
    ...(data?.issues || []).filter((i) => byId.has(i.project)).map((i) => [
      [i.issueId, i.originalKey && 'Imported ' + i.originalKey, byId.get(i.project).name].filter(Boolean).join(' · '),
      i.title, () => openIssue(i),
    ]),
    ...actions.map(([label, run]) => ['Command', label, run]),
  ];
  const current = index < rows.length ? index : 0;
  function go(action) {
    close();
    if (typeof action === 'string') navigate(action);
    else action();
  }
  function keys(e) {
    if (!rows.length || e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      go(rows[current][2]);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = (current + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
      choose(next);
      document.getElementById(id + '-' + next)?.scrollIntoView({ block: 'nearest' });
    }
  }
  return (
    <Modal label="Search and commands" close={close}>
      <input data-focus role="combobox" aria-label="Search all projects" aria-expanded="true"
        aria-autocomplete="list" aria-controls={id} aria-activedescendant={rows.length ? id + '-' + current : undefined}
        placeholder="Issue ID, title, project, label or person" maxLength={80}
        value={value} onChange={(e) => { choose(0); type(e.target.value); }} onKeyDown={keys} />
      <small role="status">
        {query.isError ? 'Search unavailable.' : !data ? 'Searching…' : !rows.length ? 'No matches.'
          : term ? 'Use ↑ ↓ to choose and Enter to open.' : recent.length ? 'Recently opened' : 'Recently updated'}
      </small>
      {query.isError && <button className="btn" onClick={() => query.refetch()}>Retry search</button>}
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
  const visits = useRef([]);
  const { search } = useLocation();
  useEffect(() => {
    const issue = new URLSearchParams(search).get('issue');
    if (issue && /^[a-f0-9]{24}$/.test(issue)) {
      visits.current = [issue, ...visits.current.filter((key) => key !== issue)].slice(0, 8);
    }
  }, [search]);
  useEffect(() => {
    function keys(e) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 'k' ||
        e.target.closest('input,textarea,select,[contenteditable],dialog') || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      show(visits.current);
    }
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, []);
  return (
    <>
      <button
        className="btn command-trigger"
        aria-label="Search and commands"
        aria-keyshortcuts="Control+k Meta+k"
        title="Search and commands (Ctrl or ⌘ + K)"
        onClick={() => show(visits.current)}
      >
        <Search size={15} /><span>Search</span>
      </button>
      {recent && <Palette close={() => show(null)} recent={recent} />}
    </>
  );
}
