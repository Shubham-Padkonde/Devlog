import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Plus, Pencil, Trash2, ArrowUpRight, FileInput, Download } from 'lucide-react';
import ProjectExport from '../components/ProjectExport';
import { canImport } from '../utils/transfer';
import { requestKey, message } from '../utils/api';
import { useDraftSave } from '../hooks/useDraft';
import { Inbox } from '../components/Invitations';
import { useWorkspace, useDelayed } from '../hooks/data';
import { Empty, ProjectIcon, Status, SearchField, Faces } from '../components/Kit';
import { pathFor, statuses } from '../utils/config';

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
      <p>Start with your own work or try a private board with four fictional issues. Delete the sample whenever you like.</p>
      <div className="actions">
        <button className="btn primary" disabled={busy} onClick={() => open({ type: 'project', thenIssue: true })}>
          Start empty
        </button>
        <button className="btn" disabled={busy} onClick={sample}>
          {busy ? 'Creating sample…' : 'Try a sample project'}
        </button>
        {!busy && <ImportLink />}
      </div>
      {error && <p role="alert">{error}</p>}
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
                <progress value={done} max={total || 1} />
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
