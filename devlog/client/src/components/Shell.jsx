import CommandSearch from './CommandSearch';
import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useMatch } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import {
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
import { api, get, cache, clearPrivateQueries, revoke } from '../utils/api';
import { canEdit, pathFor } from '../utils/config';
import { Avatar, ProjectIcon, Logo, Failure, Skeleton, Modal } from './Kit';
import { ProjectForm } from './ProjectForms';
import { Invite } from './Invitations';
import './teams.css';
import { CreateIssue } from './IssueForms';

const routes = [
  ['/today', CalendarCheck, 'Today'],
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
  const projects = dashboard.data?.projects;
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
  const editable = project || projects?.find((p) => canEdit(p, user));
  const canCreate = !projects?.length || canEdit(editable, user);
  function create(status = 'backlog', p = editable) {
    if (!projects.length) open({ type: 'project', thenIssue: true });
    else if (canEdit(p, user)) open({ type: 'issue', status, p });
  }
  useEffect(() => {
    function keys(e) {
      if (e.key === 'Escape') setMenu(false);
      if (
        !projects ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        e.target.closest('textarea,input,select,dialog') ||
        document.querySelector('dialog[open]')
      )
        return;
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
    go('/login', { replace: true });
    cache.resetQueries({ queryKey: ['session'] });
  }
  if (signingOut)
    return <Failure message={signingOut} retry={signingOut.includes('unconfirmed') ? logout : null} />;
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
  const workspace = { user, invitations, projects, project, create, canCreate, open, star, stars, returnToTodayRef };
  return (
    <Workspace.Provider value={workspace}>
      <div className={'shell ' + (collapsed ? 'collapsed ' : '') + (menu ? 'menu-open' : '')}>
        {menu && <button className="scrim" onClick={() => setMenu(false)} aria-label="Dismiss menu" />}
        <aside
          aria-label="Sidebar"
          onClick={(e) => {
            if (e.target.closest('a,button')) setMenu(false);
          }}
        >
          <div className="brand">
            <Link to="/">
              <Logo />
            </Link>
            <button className="icon-btn mobile" aria-label="Close menu" onClick={() => setMenu(false)}>
              <X />
            </button>
          </div>
          <div className="side-content">
            <div className="side-label">Workspace</div>
            <nav aria-label="Workspace">
              {routes.map(([to, Icon, label]) => (
                <NavLink end to={to} key={to}>
                  <Icon />
                  {label}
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
              aria-label="Toggle sidebar"
              className="icon-btn desktop"
              onClick={() => setCollapsed(!collapsed)}
            >
              <PanelLeft />
            </button>
            <button aria-label="Open menu" className="icon-btn mobile" onClick={() => setMenu(true)}>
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
                New issue<kbd>C</kbd>
              </button>
            ) : <small>View only</small>}
          </header>
          {dashboard.isError && (
            <button className="notice" onClick={() => dashboard.refetch()}>
              Refresh failed. Retry
            </button>
          )}
          <section key={pathname} className="page">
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
