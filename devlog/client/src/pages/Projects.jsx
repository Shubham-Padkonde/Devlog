import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Plus, Pencil, Trash2, ArrowUpRight, FileInput, Download, CircleCheck, Circle, X } from 'lucide-react';
import ProjectExport from '../components/ProjectExport';
import { canImport } from '../utils/transfer';
import { requestKey, message } from '../utils/api';
import { useDraftSave } from '../hooks/useDraft';
import { Inbox } from '../components/Invitations';
import { useWorkspace, useDelayed } from '../hooks/data';
import { Empty, ProjectIcon, Status, SearchField, Faces } from '../components/Kit';
import { canEdit, pathFor, statuses } from '../utils/config';
import './projects.css';

function ImportLink() {
  return <Link className="btn" to="/imports"><FileInput size={15} /> Preview Jira CSV</Link>;
}

function FirstProject({ visible }) {
  const { open } = useWorkspace();
  const go = useNavigate();
  const [busy, save] = useDraftSave();
  const [send] = useState(requestKey);
  const [error, report] = useState('');
  if (!visible && !busy) return null;
  function sample() {
    report('');
    save(
      () => send('post', '/projects/sample', {}),
      (project) => go(pathFor(project)),
      (err) => report(message(err))
    );
  }
  return (
    <section className="get-started">
      <h2>Create your first project</h2>
      <p>A project keeps related work on one board. Start with your own work or try a private board with four fictional issues.</p>
      <div className="actions">
        <button className="btn primary" disabled={busy} onClick={() => open({ type: 'project', thenIssue: true })}>
          Start empty
        </button>
        <button className="btn" disabled={busy} onClick={sample}>
          {busy ? 'Creating sample…' : 'Try a sample project'}
        </button>
        {!busy && <ImportLink />}
      </div>
      <p className="join-hint">
        <strong>Joining a team?</strong> Ask the owner to invite your DevLog account.
        {' '}<Link to="/team">Check invitations</Link>
      </p>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function Step({ done, title, children, action }) {
  return (
    <li>
      {done ? <CircleCheck size={18} aria-label="Complete" /> : <Circle size={18} aria-label="Open" />}
      <div><h3>{title}</h3><p>{children}</p></div>
      {action}
    </li>
  );
}

// Progress follows current membership and actual issue counts. Only the
// user's visibility preference is stored in this browser.
function GettingStarted() {
  const { projects, user, open } = useWorkspace();
  const key = 'guide:' + user._id;
  const [hidden, hide] = useState(() => (localStorage.getItem(key) ?? (projects.length > 1 ? '1' : '0')) === '1');
  const [selected, select] = useState('');
  const project = projects.find((p) => p._id === selected) || projects[0];
  const owner = project?.createdBy === user._id;
  const hasIssues = project && Object.values(project.counts).some(Boolean);
  function toggle() {
    localStorage.setItem(key, hidden ? '0' : '1');
    hide(!hidden);
  }
  if (hidden) return <button className="guide-toggle" onClick={toggle}>Show getting started checklist</button>;
  return (
    <section className="getting-started" aria-label="Getting started">
      <header>
        <h2>Getting started</h2>
        {projects.length > 1 && (
          <select aria-label="Checklist project" value={project._id} onChange={(event) => select(event.target.value)}>
            {projects.map(p => <option key={p._id} value={p._id}>{p.name}</option>)}
          </select>
        )}
        <button className="icon-btn" aria-label="Dismiss checklist" title="Dismiss checklist" onClick={toggle}><X /></button>
      </header>
      <ol>
        <Step done={!!project} title={project ? project.name : 'Create or join a project'}
          action={project && <Link className="btn" to={pathFor(project)}>Open board</Link>}>
          {project?.planning
            ? 'Sprints group issues around a goal and an end date.'
            : 'On a Kanban board, move cards between columns as work progresses.'}
          {project && owner && <> <Link to={'/projects/' + project._id + '/planning'}>
            {project.planning ? 'Plan a sprint' : 'Explore sprint planning'}
          </Link></>}
        </Step>
        <Step done={hasIssues} title={hasIssues ? 'Your first issue is on the board' : 'Create an issue'}
          action={project && !hasIssues && canEdit(project, user) &&
            <button className="btn" onClick={() => open({ type: 'issue', p: project })}>Add first issue</button>}>
          {project && !canEdit(project, user) ? 'As a viewer, you can read issues and follow updates.'
            : 'An issue is one task, bug, story or epic. A title is enough to get started.'}
        </Step>
        {!project?.sample && (!project || owner) ? (
          <Step done={project?.members.length > 1} title="Add teammates (optional)"
            action={project && <button className="btn" onClick={() => open({ type: 'invite', p: project })}>Invite teammate</button>}>
            Members can edit work. Viewers can follow it. Teammates join by accepting an invitation in DevLog.
          </Step>
        ) : (
          <Step done={false} title={project.sample ? 'Explore the private sample' : 'Find your work'}
            action={project.sample
              ? <button className="btn" onClick={() => open({ type: 'project', thenIssue: true })}>Start a real project</button>
              : <Link className="btn" to="/today">Open Today</Link>}>
            {project.sample ? 'Only you can see the sample. Delete it anytime from Projects.'
              : 'Today collects your assigned work, upcoming deadlines and review requests.'}
          </Step>
        )}
      </ol>
    </section>
  );
}

export default function Projects({ dashboard = false }) {
  const { projects, user, open } = useWorkspace();
  const [exportId, selectExport] = useState(null);
  const exporting = projects.find((p) => p._id === exportId && p.createdBy === user._id);
  const [text, set] = useState('');
  const search = useDelayed(text.trim().toLowerCase());
  const shown = projects.filter((p) => p.name.toLowerCase().includes(search));
  const add = () => open({ type: 'project' });
  return (
    <div className="directory">
      <div className={dashboard ? 'cover' : 'page-heading'}>
        <h1>{dashboard ? 'Welcome, ' + user.name.split(' ')[0] : 'Projects'}</h1>
        {projects.length > 0 && (dashboard ? (
          <p>Here’s where your projects stand.</p>
        ) : (
          <button className="btn" onClick={add}>
            <Plus size={16} />
            New project
          </button>
        ))}
      </div>
      <Inbox />
      <FirstProject visible={!projects.length} />
      {(dashboard || !projects.length) && <GettingStarted />}
      {dashboard && projects.length > 0 && (
        <div className="totals">
          {Object.keys(statuses).map((k) => (
            <div key={k}>
              <Status value={k} />
              <strong>{projects.reduce((s, p) => s + (p.counts[k] || 0), 0)}</strong>
            </div>
          ))}
        </div>
      )}
      {projects.length > 0 && <div className="page-heading">
        {dashboard && <h2>Projects</h2>}
        <SearchField value={text} set={set} placeholder="Search projects" />
        {canImport(projects, user) && <ImportLink />}
        {dashboard && (
          <button className="btn" onClick={add}>
            <Plus size={15} />
            New project
          </button>
        )}
      </div>}
      {shown.map((p) => {
        const total = Object.values(p.counts).reduce((a, b) => a + b, 0);
        const done = p.counts.done || 0;
        return (
          <article key={p._id} className="project-row">
            <Link to={pathFor(p)}>
              <ProjectIcon icon={p.icon} size={22} />
              <div>
                <h3>
                  {p.name}
                  <ArrowUpRight size={15} />
                </h3>
                <p>{p.sample && 'Private sample · '}{p.description || 'No description yet.'}</p>
              </div>
              <Faces members={p.members} size={27} />
              <div className="progress">
                {total ? done + ' of ' + total + ' done' : 'No issues'}
                <progress aria-label={p.name + ' issues completed'} value={done} max={total || 1} />
              </div>
            </Link>
            {p.createdBy === user._id && (
              <div className="project-tools">
                <button className="icon-btn" aria-label={'Export ' + p.name} title="Export project"
                  onClick={() => selectExport(p._id)}>
                  <Download />
                </button>
                <button
                  className="icon-btn"
                  aria-label={'Edit ' + p.name}
                  title="Edit project"
                  onClick={() => open({ type: 'project', p })}
                >
                  <Pencil />
                </button>
                <button
                  className="icon-btn project-trash"
                  aria-label={'Delete project ' + p.name}
                  title="Delete project"
                  onClick={() => open({ type: 'project', p, deleting: true })}
                >
                  <Trash2 />
                </button>
              </div>
            )}
          </article>
        );
      })}
      {exporting && <ProjectExport project={exporting} close={() => selectExport(null)} />}
      {!shown.length && projects.length > 0 && (
        <Empty
          title="No matching projects"
          label="Clear search"
          action={() => set('')}
        />
      )}
    </div>
  );
}
