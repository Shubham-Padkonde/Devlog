import CommandSearch from './CommandSearch';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useMatch } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import {
  Inbox,
  LayoutDashboard,
  CalendarCheck,
  CircleDot,
  Folders,
  Users,
  PanelLeft,
  Plus,
  ChevronRight,
  Moon,
  Sun,
  Keyboard,
  LogOut,
  Star,
  X,
  Menu,
} from 'lucide-react';
import { Workspace, useLive } from '../hooks/data';
import { creationDrafts } from '../hooks/useDraft';
import { available } from '../utils/shortcuts';
import { api, get, cache, clearPrivateQueries, revoke, sessionChanged } from '../utils/api';
import { canEdit, pathFor } from '../utils/config';
import { Avatar, ProjectIcon, Logo, Failure, Skeleton, Modal } from './Kit';
import { ProjectForm } from './ProjectForms';
import { Invite } from './Invitations';
import './teams.css';
import { CreateIssue } from './IssueForms';

const routes = [
  ['/today', CalendarCheck, 'Today'],
  ['/inbox', Inbox, 'Inbox'],
  ['/dashboard', LayoutDashboard, 'Dashboard'],
  ['/my-issues', CircleDot, 'My issues'],
  ['/projects', Folders, 'Projects'],
  ['/team', Users, 'Team'],
];

export default function Shell({ user, toggle, dark }) {
  const { pathname } = useLocation();
  const projectId = useMatch('/projects/:id/:section')?.params.id;
  const go = useNavigate();
  const [dialog, open] = useState(null);
  const [menu, setMenu] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [signingOut, signing] = useState('');
  const pref = 'stars:' + user._id;
  const [stars, setStars] = useState(() => JSON.parse(localStorage.getItem(pref) || '[]'));
  const connection = useLive();
  const returnToTodayRef = useRef(null);
  const returnToInboxRef = useRef(null);
  const recentIssues = useRef([]);
  const openMenu = useRef(null);
  const closeMenu = useRef(null);
  const content = useRef(null);
  const shortcutsKey = 'shortcuts:' + user._id;
  const [shortcuts, setShortcuts] = useState(() => localStorage.getItem(shortcutsKey) !== 'off');
  const [drafts] = useState(() => ({ create: creationDrafts(), edit: new Map() }));
  const recentKey = 'lastProject:' + user._id;
  useLayoutEffect(() => {
    if (!menu) return;
    closeMenu.current?.focus();
    const opener = openMenu.current;
    return () => opener?.focus({ preventScroll: true });
  }, [menu]);
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 901px)');
    const dismiss = (event) => {
      if (event.matches) setMenu(false);
    };
    desktop.addEventListener('change', dismiss);
    return () => desktop.removeEventListener('change', dismiss);
  }, []);
  const dashboard = useQuery({
    queryKey: ['dashboard'],
    queryFn: ({ signal }) => get('/dashboard', {}, signal),
  });
  const invitations = useQuery({
    queryKey: ['invitations'],
    queryFn: ({ signal }) => get('/projects/invitations', {}, signal),
    refetchInterval: 30000,
    gcTime: 0,
  });
  const count = useQuery({
    queryKey: ['inbox', 'count'],
    queryFn: ({ signal }) => get('/inbox/count', {}, signal),
    gcTime: 0,
  });
  const unread = count.data?.unread;
  const projects = dashboard.data?.projects;
  useLayoutEffect(() => {
    if (!projects) return;
    const active = new Set(projects.map(p => p._id));
    const editable = new Set(projects.filter(p => canEdit(p, user)).map(p => p._id));
    if (!editable.has(localStorage.getItem(recentKey))) localStorage.removeItem(recentKey);
    recentIssues.current = recentIssues.current.filter(entry => active.has(entry.project));
    for (const id of drafts.create.keys()) if (!editable.has(id)) drafts.create.delete(id);
    for (const [id, entry] of drafts.edit) if (!editable.has(entry.project)) drafts.edit.delete(id);
  }, [projects, user, drafts, recentKey]);
  const project = projects?.find((p) => p._id === projectId);
  const title = pathname === '/imports' ? 'Jira CSV' : routes.find((r) => r[0] === pathname)?.[2] || project?.name || 'DevLog';
  useEffect(() => {
    document.title = title + ' · DevLog';
  }, [title]);

  function star(id) {
    const updated = stars.includes(id) ? stars.filter((i) => i !== id) : [...stars, id];
    setStars(updated);
    localStorage.setItem(pref, JSON.stringify(updated));
  }
  const preferred = localStorage.getItem(recentKey);
  const editable = canEdit(project, user) ? project :
    projects?.find(p => p._id === preferred && canEdit(p, user)) || projects?.find(p => canEdit(p, user));
  const canCreate = !projects?.length || !!editable;
  function create(status = 'backlog', p = editable) {
    if (!projects.length) open({ type: 'project', thenIssue: true });
    else if (canEdit(p, user)) open({ type: 'issue', status, p });
  }
  useEffect(() => {
    function keys(e) {
      if (e.key === 'Escape') setMenu(false);
      if (!projects || !available(e, true)) return;
      if (e.key === 'c' && canCreate) {
        e.preventDefault();
        open(projects.length ? { type: 'issue', p: editable } : { type: 'project', thenIssue: true });
      }
      if (e.key === '?') open({ type: 'help' });
      if (e.key === '[') setCollapsed((c) => !c);
    }
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, [projects, editable, canCreate]);

  async function logout() {
    signing('Signing out…');
    sessionStorage.setItem('signedOut', '1');
    try {
      await api.post('/auth/logout');
    } catch (e) {
      if (e.response?.status !== 401) {
        signing('Sign-out is unconfirmed. Please try again.');
        return;
      }
    }
    clearPrivateQueries();
    sessionChanged();
    go('/login', { replace: true });
    cache.resetQueries({ queryKey: ['session'] });
  }
  if (signingOut)
    return <Failure message={signingOut} retry={signingOut.includes('unconfirmed') ? logout : null} />;
  if (dashboard.isPending && dashboard.fetchStatus === 'paused')
    return <Failure message="Offline. Reconnect to load the workspace." retry={dashboard.refetch} />;
  if (dashboard.isPending) return <Skeleton />;
  if (dashboard.isError && !projects) return <Failure retry={dashboard.refetch} />;
  if (pathname === '/') {
    const today = localStorage.getItem('start:' + user._id) === '/today';
    return <Navigate replace to={today ? '/today' : projects.length ? pathFor(projects[0]) : '/dashboard'} />;
  }
  const sorted = projects
    .slice()
    .sort((a, b) => Number(stars.includes(b._id)) - Number(stars.includes(a._id)));
  const target = projects.find((p) => p._id === dialog?.p?._id);
  const close = () => open(null);
  const workspace = { user, invitations, projects, project, create, canCreate, open, star, stars, returnToTodayRef,
    returnToInboxRef, recentIssues, recentKey, drafts, connection };
  return (
    <Workspace.Provider value={workspace}>
      <div data-shortcuts={shortcuts ? 'on' : 'off'} className={'shell ' + (collapsed ? 'collapsed ' : '') + (menu ? 'menu-open' : '')}>
        <button className="skip-link" hidden={menu} onClick={() => content.current?.focus()}>Skip to content</button>
        {menu && <button tabIndex={-1} className="scrim" onClick={() => setMenu(false)} aria-label="Dismiss menu" />}
        <aside
          aria-label="Sidebar" id="workspace-sidebar"
          onClick={(e) => {
            if (e.target.closest('a,button')) setMenu(false);
          }}
        >
          <div className="brand">
            <Link to="/">
              <Logo />
            </Link>
            <button ref={closeMenu} className="icon-btn mobile" aria-label="Close menu" onClick={() => setMenu(false)}>
              <X />
            </button>
          </div>
          <div className="side-content">
            <div className="side-label">Workspace</div>
            <nav aria-label="Workspace">
              {routes.map(([to, Icon, label]) => (
                <NavLink end to={to} key={to} aria-describedby={to === '/inbox' ? 'inbox-state' : undefined}>
                  <Icon />
                  {label}
                  {to === '/inbox' && (
                    <>
                      <span className="sr-only" aria-hidden="true" id="inbox-state">
                        {unread == null ? 'Checking unread notifications' : unread + ' unread notifications'}
                      </span>
                      {!!unread && <span aria-hidden="true" className="count inbox-count">{unread}</span>}
                    </>
                  )}
                  {to === '/my-issues' && <span className="count">{dashboard.data.mine}</span>}
                  {to === '/team' && !!invitations.data?.length && (
                    <span aria-label="Pending invitations" className="count">{invitations.data.length}</span>
                  )}
                </NavLink>
              ))}
            </nav>
            <div className="side-label">
              Projects
              <button
                className="icon-btn"
                aria-label="New project"
                onClick={() => open({ type: 'project' })}
              >
                <Plus />
              </button>
            </div>
            <nav aria-label="Projects">
              {sorted.map((p) => (
                <NavLink key={p._id} to={pathFor(p)}>
                  <ProjectIcon icon={p.icon} />
                  <span className="truncate">{p.name}</span>
                  {stars.includes(p._id) && <Star className="end" size={13} fill="currentColor" />}
                </NavLink>
              ))}
              {!projects.length && (
                <button onClick={() => open({ type: 'project' })}>
                  <Plus />
                  Create project
                </button>
              )}
            </nav>
          </div>
          <nav className="tools" aria-label="Preferences">
            <button onClick={() => open({ type: 'help' })}>
              <Keyboard />
              Shortcuts<kbd>?</kbd>
            </button>
            <button role="switch" aria-checked={dark} onClick={toggle}>
              {dark ? <Sun /> : <Moon />}Dark mode
              <span className={'switch ' + (dark ? 'on' : '')} />
            </button>
          </nav>
          <footer>
            <Avatar user={user} size={34} />
            <div>
              <strong>{user.name}</strong>
              <small>{user.email}</small>
            </div>
            <button
              className="icon-btn"
              aria-label="Sign out everywhere"
              title="Sign out everywhere"
              onClick={logout}
            >
              <LogOut />
            </button>
          </footer>
        </aside>
        <main className="workspace" inert={menu}>
          <header className="topbar">
            <button
              aria-label="Toggle sidebar" aria-controls="workspace-sidebar" aria-expanded={!collapsed}
              className="icon-btn desktop"
              onClick={() => setCollapsed(!collapsed)}
            >
              <PanelLeft />
            </button>
            <button ref={openMenu} aria-controls="workspace-sidebar" aria-expanded={menu} aria-label="Open menu" className="icon-btn mobile" onClick={() => setMenu(true)}>
              <Menu />
            </button>
            <div className="bread">
              {projectId ? (
                <>
                  <Link to="/projects">Projects</Link>
                  <ChevronRight size={15} />
                </>
              ) : (
                <>
                  <span>Workspace</span>
                  <ChevronRight size={15} />
                </>
              )}
              <strong className="truncate">{title}</strong>
            </div>
            <CommandSearch />
            <div role="status" className={'live ' + (connection === 'Live' ? 'connected' : '')}>
              <i />
              {connection}
            </div>
            {project?.sample && <small>Private sample</small>}
            {canCreate ? (
              <button className="btn primary" onClick={() => create()}>
                <Plus size={17} strokeWidth={2.3} />
                New issue{shortcuts && <kbd aria-hidden="true" className="create-key" />}
              </button>
            ) : <small>View only</small>}
          </header>
          {dashboard.isError && (
            <button className="notice" onClick={() => dashboard.refetch()}>
              Refresh failed. Retry
            </button>
          )}
          {connection === 'Offline' && (
            <p className="connection-note">Offline. You can keep editing here. Reconnect before saving.</p>
          )}
          <section key={pathname} className="page" ref={content} tabIndex={-1}>
            {projectId && !project ? (
              <Failure message="Project unavailable" retry={() => go('/projects')} />
            ) : (
              <Outlet />
            )}
          </section>
        </main>
      </div>
      {dialog?.type === 'issue' && <CreateIssue initial={dialog} close={close} />}
      {dialog?.type === 'project' && (!dialog.p || target?.createdBy === user._id) && (
        <ProjectForm
          project={target}
          deleting={dialog.deleting}
          close={close}
          deleted={() => {
            revoke(target._id, target.revision + 1);
            if (stars.includes(target._id)) star(target._id);
            open((current) => (current?.p?._id === target._id ? null : current));
            toast.success('Project deleted');
            if (projectId === target._id) go('/projects', { replace: true });
          }}
          saved={(p) => {
            if (!dialog.p)
              cache.setQueryData(['dashboard'], (data) => ({
                ...data,
                projects: [{ ...p, counts: {} }, ...data.projects.filter((x) => x._id !== p._id)],
              }));
            toast.success(dialog.p ? 'Project updated' : 'Project created');
            if (dialog.thenIssue) open({ type: 'issue', p });
            else {
              close();
              go(pathFor(p));
            }
          }}
        />
      )}
      {dialog?.type === 'invite' && target?.createdBy === user._id && !target.sample && (
        <Invite project={target} close={close} />
      )}
      {dialog?.type === 'help' && (
        <Modal label="Keyboard shortcuts" close={close}>
          <label className="shortcut-setting">
            <input type="checkbox" checked={shortcuts} onChange={e => {
              localStorage.setItem(shortcutsKey, e.target.checked ? 'on' : 'off');
              setShortcuts(e.target.checked);
            }} />
            Enable single-key shortcuts
          </label>
          <small>Shortcuts pause in editors and dialogs. Search and commands can switch projects, open views, assign an issue or change its status.</small>
          {Object.entries({
            'Create issue': 'C',
            'Focus search': '/',
            'Search and commands': 'Ctrl / ⌘ + K',
            'Toggle sidebar': '[',
            'Show shortcuts': '?',
            'Pick up or drop a card': 'Space',
            'Move a picked-up card': '↑ ↓ ← →',
            'Close or cancel': 'Esc',
          }).map(([k, v]) => (
            <p key={k} className="shortcut">
              {k}
              <kbd>{v}</kbd>
            </p>
          ))}
        </Modal>
      )}
    </Workspace.Provider>
  );
}
