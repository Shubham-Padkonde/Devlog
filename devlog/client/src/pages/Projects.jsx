import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Pencil, Trash2, ArrowUpRight } from 'lucide-react';
import { useWorkspace, useDelayed } from '../hooks/data';
import { Empty, ProjectIcon, Status, SearchField, Faces } from '../components/Kit';
import { pathFor, statuses } from '../utils/config';

export default function Projects({ dashboard = false }) {
  const { projects, user, open } = useWorkspace();
  const [text, set] = useState('');
  const search = useDelayed(text.trim().toLowerCase());
  const shown = projects.filter((p) => p.name.toLowerCase().includes(search));
  const add = () => open({ type: 'project' });
  return (
    <div className="directory">
      <div className={dashboard ? 'cover' : 'page-heading'}>
        <h1>{dashboard ? 'Welcome, ' + user.name.split(' ')[0] : 'Projects'}</h1>
        {dashboard ? (
          <p>Here’s where your projects stand.</p>
        ) : (
          <button className="btn" onClick={add}>
            <Plus size={16} />
            New project
          </button>
        )}
      </div>
      {dashboard && (
        <div className="totals">
          {Object.keys(statuses).map((k) => (
            <div key={k}>
              <Status value={k} />
              <strong>{projects.reduce((s, p) => s + (p.counts[k] || 0), 0)}</strong>
            </div>
          ))}
        </div>
      )}
      <div className="page-heading">
        {dashboard && <h2>Projects</h2>}
        <SearchField value={text} set={set} placeholder="Search projects" />
        {dashboard && (
          <button className="btn" onClick={add}>
            <Plus size={15} />
            New project
          </button>
        )}
      </div>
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
                <p>{p.description || 'No description yet.'}</p>
              </div>
              <Faces members={p.members} size={27} />
              <div className="progress">
                {total ? done + ' of ' + total + ' done' : 'No issues'}
                <progress value={done} max={total || 1} />
              </div>
            </Link>
            {p.createdBy === user._id && (
              <div className="project-tools">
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
      {!shown.length && (
        <Empty
          title={search ? 'No matching projects' : 'Create your first project'}
          label={search ? 'Clear search' : 'New project'}
          action={search ? () => set('') : add}
        />
      )}
    </div>
  );
}
