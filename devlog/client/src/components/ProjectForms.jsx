import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Plus, Trash2 } from 'lucide-react';
import { api, message, requestKey, refresh } from '../utils/api';
import { useDraft, useDraftSave } from '../hooks/useDraft';
import { useDelayed, useWorkspace } from '../hooks/data';
import { Avatar, Modal, Conflicts, ProjectIcon, SearchField, Failure } from './Kit';

export function ProjectForm({ project, close, saved, deleting, deleted }) {
  const editor = useDraft({
    name: project?.name || '',
    description: project?.description || '',
    icon: project?.icon || 'layers',
  });
  const { values, change } = editor;
  // Socket refresh can make the patch look clean before a lost HTTP reply.
  // Replay that exact request only while the saved fields still match.
  const [unconfirmed, remember] = useState(null);
  const replay = unconfirmed && !Object.keys(editor.patch).length &&
    Object.entries(unconfirmed.patch).every(([key, value]) => values[key] === value);
  const canSave = editor.canSave || replay;
  const [saving, save] = useDraftSave(close);
  const [removing, setRemoving] = useState(false);
  const busy = saving || removing;
  const [error, report] = useState('');
  const [send] = useState(requestKey);
  const [confirmation, confirm] = useState(deleting ? project.revision : null);
  async function remove() {
    if (busy || confirmation !== project.revision) return;
    setRemoving(true);
    try {
      await send('delete', '/projects/' + project._id, { expectedRevision: confirmation });
      deleted();
    } catch (err) {
      report(message(err));
      setRemoving(false);
    }
  }
  function submit(e) {
    e.preventDefault();
    if (busy || !canSave) return;
    report('');
    const edit = replay ? unconfirmed : { patch: editor.patch, revision: project?.revision };
    save(
      () =>
        project
          ? send('put', '/projects/' + project._id, { ...edit.patch, expectedRevision: edit.revision })
          : send('post', '/projects', values),
      saved,
      (err) => {
        remember(project && (!err.response || err.response.status >= 500) ? edit : null);
        report(message(err));
        if (err.response?.status === 409) refresh();
      }
    );
  }
  if (confirmation !== null) {
    const count = Object.values(project.counts || {}).reduce((sum, value) => sum + value, 0);
    const changed = confirmation !== project.revision;
    function cancel() {
      if (busy) return;
      report('');
      if (deleting) close();
      else confirm(null);
    }
    return (
      <Modal key="delete" label="Delete project?" close={cancel} busy={busy}>
        <p className="project-warning">
          This permanently deletes <strong>{project.name}</strong> for everyone
          {count > 0 && (
            <>
              , including {count} {count === 1 ? 'issue' : 'issues'} and all comments
            </>
          )}
          . This cannot be undone.
        </p>
        {changed ? (
          <p role="alert">The project changed. Review the updated details before confirming again.</p>
        ) : (
          error && <p role="alert">{error}</p>
        )}
        <div className="actions">
          <button data-focus className="btn" disabled={busy} onClick={cancel}>
            Cancel
          </button>
          {changed ? (
            <button
              className="btn"
              disabled={busy}
              onClick={() => {
                report('');
                confirm(project.revision);
              }}
            >
              Review changes
            </button>
          ) : (
            <button className="btn delete-confirm" disabled={busy} onClick={remove}>
              {busy ? 'Deleting…' : 'Delete project'}
            </button>
          )}
        </div>
      </Modal>
    );
  }
  return (
    <Modal label={project ? 'Edit project' : 'New project'} close={close} busy={busy}>
      <form onSubmit={submit}>
        <fieldset disabled={busy}>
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
            {project && (
              <button
                type="button"
                className="btn danger project-delete"
                disabled={busy}
                onClick={() => {
                  report('');
                  confirm(project.revision);
                }}
              >
                <Trash2 size={15} /> Delete project
              </button>
            )}
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button className="btn primary" disabled={busy || !canSave}>
              {project ? 'Save changes' : 'Create project'}
            </button>
          </div>
        </fieldset>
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
