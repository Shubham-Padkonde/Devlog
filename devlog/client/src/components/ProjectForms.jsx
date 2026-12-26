import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Plus } from 'lucide-react';
import { api, message, requestKey, refresh } from '../utils/api';
import { useDraft } from '../hooks/useDraft';
import { useDelayed, useWorkspace } from '../hooks/data';
import { Avatar, Modal, Conflicts, ProjectIcon, SearchField, Failure } from './Kit';

export function ProjectForm({ project, close, saved }) {
  const editor = useDraft({
    name: project?.name || '',
    description: project?.description || '',
    icon: project?.icon || 'layers',
  });
  const { values, change } = editor;
  const [busy, set] = useState(false);
  const [error, report] = useState('');
  const [send] = useState(requestKey);
  async function submit(e) {
    e.preventDefault();
    if (busy || !editor.canSave) return;
    set(true);
    const data = project ? { ...editor.patch, expectedRevision: project.revision } : values;
    try {
      const p = await send(
        project ? 'put' : 'post',
        project ? '/projects/' + project._id : '/projects',
        data
      );
      saved(p);
    } catch (err) {
      report(message(err));
      if (err.response?.status === 409) refresh();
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
            value={values.name}
            onChange={(e) => change('name', e.target.value)}
            placeholder="Project name"
          />
        </label>
        <label>
          Description
          <textarea
            name="description"
            maxLength={6000}
            value={values.description}
            onChange={(e) => change('description', e.target.value)}
            placeholder="What are you building?"
          />
        </label>
        <div className="icon-picker">
          {['layers', 'phone', 'pen', 'globe', 'box', 'bolt'].map((i) => (
            <button
              key={i}
              type="button"
              className={'btn ' + (i === values.icon ? 'tinted' : '')}
              aria-label={i}
              aria-pressed={i === values.icon}
              onClick={() => change('icon', i)}
            >
              <ProjectIcon icon={i} />
            </button>
          ))}
        </div>
        <Conflicts editor={editor} />
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !editor.canSave}>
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
  const complete = search === value.trim() && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(search);
  const query = useQuery({
    queryKey: ['candidates', project._id, search, p?.revision],
    enabled: complete && !!p,
    queryFn: async ({ signal }) =>
      (await api.post('/projects/' + project._id + '/candidates', { email: search }, { signal })).data,
    gcTime: 0,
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
      <SearchField value={value} set={set} placeholder="Account email" email />
      {!complete ? (
        <p>Enter the full email of an existing DevLog account.</p>
      ) : query.isPending ? (
        <p>Searching…</p>
      ) : query.isError ? (
        <Failure retry={query.refetch} />
      ) : query.data.length ? (
        query.data.map((u) => (
          <div className="person" key={u._id}>
            <Avatar user={u} />
            <strong>{u.name}</strong>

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
