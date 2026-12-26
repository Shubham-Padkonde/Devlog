import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Plus } from 'lucide-react';
import { get, message, requestKey } from '../utils/api';
import { useDelayed, useWorkspace } from '../hooks/data';
import { Avatar, Modal, ProjectIcon, SearchField, Failure } from './Kit';

export function ProjectForm({ project, close, saved }) {
  const [icon, choose] = useState(project?.icon || 'layers');
  const [busy, set] = useState(false);
  const [error, report] = useState('');
  const [send] = useState(requestKey);
  async function submit(e) {
    e.preventDefault();
    set(true);
    const data = { ...Object.fromEntries(new FormData(e.currentTarget)), icon };
    try {
      const p = await send(
        project ? 'put' : 'post',
        project ? '/projects/' + project._id : '/projects',
        data
      );
      saved(p);
    } catch (err) {
      report(message(err));
      set(false);
    }
  }
  return (
    <Modal label={project ? 'Edit project' : 'New project'} close={close}>
      <form onSubmit={submit}>
        <label>
          Project name
          <input
            data-focus
            name="name"
            required
            maxLength={90}
            defaultValue={project?.name}
            placeholder="Project name"
          />
        </label>
        <label>
          Description
          <textarea
            name="description"
            maxLength={6000}
            defaultValue={project?.description}
            placeholder="What are you building?"
          />
        </label>
        <div className="icon-picker">
          {['layers', 'phone', 'pen', 'globe', 'box', 'bolt'].map((i) => (
            <button
              key={i}
              type="button"
              className={'btn ' + (i === icon ? 'tinted' : '')}
              aria-label={i}
              aria-pressed={i === icon}
              onClick={() => choose(i)}
            >
              <ProjectIcon icon={i} />
            </button>
          ))}
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy}>
            {project ? 'Save changes' : 'Create project'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function Invite({ project, close }) {
  const [value, set] = useState('');
  const [busy, adding] = useState(false);
  const [send] = useState(requestKey);
  const { projects } = useWorkspace();
  const p = projects.find((x) => x._id === project._id);
  const search = useDelayed(value.trim());
  const query = useQuery({
    queryKey: ['candidates', project._id, search, p?.revision],
    enabled: search.length >= 2 && !!p,
    queryFn: ({ signal }) => get('/projects/' + project._id + '/candidates', { search }, signal),
  });
  async function add(u) {
    adding(true);
    try {
      await send('post', '/projects/' + project._id + '/members', { userId: u._id });
      toast.success(u.name + ' joined ' + p.name);
      close();
    } catch (e) {
      toast.error(message(e));
      adding(false);
    }
  }
  return (
    <Modal label={'Invite to ' + project.name} close={close}>
      <SearchField value={value} set={set} placeholder="Search by name or email" />
      {search.length < 2 ? (
        <p>Find an existing DevLog account. Type at least two characters.</p>
      ) : query.isPending ? (
        <p>Searching…</p>
      ) : query.isError ? (
        <Failure retry={query.refetch} />
      ) : query.data.length ? (
        query.data.map((u) => (
          <div className="person" key={u._id}>
            <Avatar user={u} />
            <strong>{u.name}</strong>
            <small>{u.email}</small>
            <button className="btn" onClick={() => add(u)} disabled={busy}>
              <Plus size={14} />
              Add
            </button>
          </div>
        ))
      ) : (
        <p>No matching accounts outside this project.</p>
      )}
    </Modal>
  );
}
