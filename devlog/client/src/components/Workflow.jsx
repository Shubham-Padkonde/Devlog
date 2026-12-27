import { useState } from 'react';
import { ArrowUp, ArrowDown, Plus, Settings2, X } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { useQuery } from '@tanstack/react-query';
import { useWorkspace } from '../hooks/data';
import { useDraftSave } from '../hooks/useDraft';
import { requestKey, message, get } from '../utils/api';
import { statuses } from '../utils/config';
import { columns, labelsOf } from '../utils/workflow';
import { Modal } from './Kit';
import './workflow.css';

function Editor({ project, close }) {
  const [base, resetBase] = useState(project);
  // Dashboard totals combine workflow categories. A move preview needs the
  // unfiltered count of each distinct column, even when the board is filtered.
  const counts = useQuery({
    queryKey: ['workflow-counts', base._id, base.revision],
    queryFn: ({ signal }) => get('/issues', { projectId: base._id, limit: 1 }, signal),
    gcTime: 0,
  });
  const [lanes, set] = useState(() => columns(project));
  const [mappings, map] = useState({});
  const [extra, add] = useState([]);
  const [label, type] = useState('');
  const [error, report] = useState('');
  const [busy, save] = useDraftSave(close);
  const [send] = useState(requestKey);
  const kept = lanes.filter((lane) => lane.id);
  const removed = columns(base).filter((old) => !kept.some((lane) => lane.id === old.id));
  const labels = [...labelsOf(base), ...extra];
  const stale = base.revision !== project.revision;

  function reload() {
    resetBase(project);
    set(columns(project));
    map({});
    add([]);
    type('');
    report('');
  }
  function update(i, patch) {
    set(lanes.map((lane, n) => n === i ? { ...lane, ...patch } : lane));
  }
  function reorder(i, to) {
    const next = [...lanes];
    next.splice(to, 0, ...next.splice(i, 1));
    set(next);
  }
  function append() {
    if (!label.trim()) return;
    if (labels.some((value) => value.toLowerCase() === label.trim().toLowerCase())) {
      return report('That label already exists.');
    }
    add([...extra, label.trim()]);
    type('');
    report('');
  }
  function submit(e) {
    e.preventDefault();
    if (label.trim()) return report('Add the new label or clear its field first.');
    const workflow = lanes.map(({ id, name, category, wip }) => ({
      ...(id && { id }), name: name.trim(), category, wip: wip ? Number(wip) : null,
    }));
    const names = workflow.map((lane) => lane.name.toLowerCase());
    if (names.includes('') || new Set(names).size !== names.length) {
      return report('Use a different nonempty name for each column.');
    }
    const moves = Object.fromEntries(removed.filter((lane) => kept.some((c) => c.id === mappings[lane.id]))
      .map((lane) => [lane.id, mappings[lane.id]]));
    report('');
    save(() => send('put', '/projects/' + project._id + '/workflow', {
      expectedRevision: base.revision, workflow, mappings: moves, labels,
    }), () => {
      close();
      toast.success('Workflow saved');
    }, (err) => report(message(err)));
  }

  return (
    <Modal label="Project workflow" close={close} busy={busy}>
      <form className="workflow" onSubmit={submit}>
        <fieldset disabled={busy}>
          <small>Reorder columns or rename them without changing their reporting category. Leave the work limit empty to turn off warnings.</small>
          {lanes.map((lane, i) => (
            <div className="lane-control" key={lane.id || lane.key}>
              <label>Column {i + 1}
                <input required maxLength={40} value={lane.name}
                  onChange={(e) => update(i, { name: e.target.value })} />
              </label>
              <label>Work limit
                <input aria-label={'Work limit for column ' + (i + 1)} type="number" min="1" max="10000"
                  value={lane.wip ?? ''} onChange={(e) => update(i, { wip: e.target.value })} />
              </label>
              {lane.id ? <small>{statuses[lane.category]}</small> : (
                <label>Reporting category
                  <select value={lane.category} onChange={(e) => update(i, { category: e.target.value })}>
                    {Object.entries(statuses).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
                  </select>
                </label>
              )}
              <div className="lane-buttons">
                <button type="button" className="icon-btn" aria-label={'Move column ' + (i + 1) + ' up'}
                  disabled={!i} onClick={() => reorder(i, i - 1)}><ArrowUp /></button>
                <button type="button" className="icon-btn" aria-label={'Move column ' + (i + 1) + ' down'}
                  disabled={i === lanes.length - 1} onClick={() => reorder(i, i + 1)}><ArrowDown /></button>
                <button type="button" className="icon-btn" aria-label={'Remove column ' + (i + 1)}
                  disabled={lanes.length === 1} onClick={() => set(lanes.filter((_, n) => n !== i))}><X /></button>
              </div>
            </div>
          ))}
          {lanes.length < 12 && (
            <button type="button" className="btn" onClick={() => set([...lanes, {
              key: crypto.randomUUID(), name: '', category: 'in-progress',
            }])}><Plus size={15} />Add column</button>
          )}
          {removed.map((lane) => (
            <div className="lane-retired" key={lane.id}>
              <label>Move issues from {lane.name}
                <select value={mappings[lane.id] || ''} required={!!counts.data?.counts[lane.id]}
                  onChange={(e) => map({ ...mappings, [lane.id]: e.target.value })}>
                  <option value="">{counts.data?.counts[lane.id]
                    ? 'Choose destination for ' + counts.data.counts[lane.id]
                    : 'Remove only if empty'}</option>
                  {kept.map((c) => <option value={c.id} key={c.id}>{c.name}</option>)}
                </select>
              </label>
              <button type="button" className="btn" disabled={lanes.length >= 12}
                onClick={() => set([...lanes, lane])}>Restore column</button>
            </div>
          ))}
          <h3>Project labels</h3>
          <p className="workflow-tags">{labelsOf(base).join(' · ')}</p>
          {extra.map((value) => (
            <button key={value} className="btn" type="button" onClick={() => add(extra.filter((v) => v !== value))}>
              {value} <X size={14} />
            </button>
          ))}
          {labels.length < 40 && (
            <div className="lane-retired">
              <label>New label
                <input value={label} maxLength={30} onChange={(e) => type(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); append(); } }} />
              </label>
              <button type="button" className="btn" disabled={!label.trim()} onClick={append}>Add label</button>
            </div>
          )}
          {stale && !busy && (
            <div className="conflict">
              <p>The project changed. Reloading will discard your unsaved settings.</p>
              <button className="btn" type="button" onClick={reload}>Reload settings</button>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="actions">
            <button type="button" className="btn" onClick={close}>Cancel</button>
            <button className="btn primary">{busy ? 'Saving…' : 'Save workflow'}</button>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}

export default function Workflow({ project }) {
  const { user } = useWorkspace();
  const [open, setOpen] = useState(false);
  if (!project || project.createdBy !== user._id) return null;
  return (
    <>
      <button className="btn" onClick={() => setOpen(true)}><Settings2 size={15} />Workflow</button>
      {open && <Editor project={project} close={() => setOpen(false)} />}
    </>
  );
}
