import { useState } from 'react';
import { Bookmark, Check, Pin, PinOff, SlidersHorizontal, Trash2, Copy } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { useWorkspace } from '../hooks/data';
import { message, requestKey } from '../utils/api';
import { priorities, statuses, pathFor, canEdit } from '../utils/config';
import { columns, labelsOf } from '../utils/workflow';
import { Popover, Modal } from './Kit';
import './views.css';

function Choice({ title, hint, options, value, set }) {
  return (
    <label>
      {title}
      <select value={value || ''} onChange={(e) => set(e.target.value)}>
        <option value="">{hint}</option>
        {options.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </label>
  );
}

export function Filters({ filters, set, mine }) {
  const { project, projects } = useWorkspace();
  const options = mine ? projects : [project];
  const names = [...new Map(options.flatMap((p) => p.members.map((m) => [m._id, m.name])))];
  const lanes = mine ? Object.entries(statuses) : columns(project).map((lane) => [lane.id, lane.name]);
  if (mine && filters.status?.startsWith('s-')) {
    // A bookmark from before category filtering can still specify an exact column.
    const matching = projects.flatMap((p) => columns(p)
      .filter((c) => c.id === filters.status).map((c) => p.name + ' / ' + c.name));
    lanes.push([filters.status, matching.length === 1 ? matching[0] : 'Choose a category instead']);
  }
  const tags = [...new Set(options.flatMap(labelsOf))];
  const count = Object.keys(filters).length;
  function change(key, value) {
    const next = { ...filters };
    if (value) next[key] = value;
    else delete next[key];
    set(next);
  }
  function choice(key, title, hint, options) {
    return <Choice title={title} hint={hint} options={options} value={filters[key]} set={(v) => change(key, v)} />;
  }
  return (
    <Popover label="Filter issues" active={count > 0} trigger={
      <><SlidersHorizontal size={15} /><span>Filter</span>{count || ''}</>
    }>
      {(close) => (
        <div className="filter-form">
          {choice('priority', 'Priority', 'All priorities', Object.entries(priorities))}
          {choice('status', mine ? 'Status category' : 'Status', 'All statuses', lanes)}
          {!mine && choice('assignee', 'Assignee', 'Everyone', [['none', 'Unassigned'], ...names])}
          {choice('reviewer', 'Open review for', 'Any reviewer', [['me', 'Me'], ...names])}
          {choice('label', 'Label', 'All labels', tags.map((value) => [value, value]))}
          {choice('type', 'Type', 'All types', ['Task', 'Story', 'Bug', 'Epic'].map((value) => [value, value]))}
          {choice('blocked', 'Dependency', 'Any state', [
            ['yes', 'Blocked'], ['no', 'Unblocked'], ['week', 'Blocked this week (UTC)'],
          ])}
          <label>Due on
            <input type="date" value={filters.due || ''} onChange={(e) => change('due', e.target.value)} />
          </label>
          <div className="actions">
            <button className="btn" onClick={() => set({})}>Reset</button>
            <button className="btn primary" onClick={close}>Done</button>
          </div>
        </div>
      )}
    </Popover>
  );
}

function SaveView({ settings, close, submit, busy, error }) {
  const { project, user } = useWorkspace();
  const [name, rename] = useState('');
  const [shared, share] = useState(false);
  const query = { ...settings.filters, sort: settings.sort };
  if (settings.search.trim()) query.q = settings.search.trim();
  return (
    <Modal label="Save view" close={close} busy={busy}>
      <form onSubmit={(e) => {
        e.preventDefault();
        submit({ name, shared, mode: settings.view, query });
      }}>
        <fieldset disabled={busy}>
          <label>View name
            <input data-focus value={name} onChange={(e) => rename(e.target.value)} required maxLength={60} />
          </label>
          {canEdit(project, user) && (
            <label className="share-choice">
              <input type="checkbox" checked={shared} onChange={(e) => share(e.target.checked)} />
              Share with project members
            </label>
          )}
          <small>{shared
            ? 'Members can see this view’s name, filters and search text. No one gains project access.'
            : 'Only you can open this view.'}</small>
          {query.q && <p className="view-note">Search text included · {query.q}</p>}
          {error && <p role="alert">{error}</p>}
          <div className="actions">
            <button type="button" className="btn" onClick={close}>Cancel</button>
            <button className="btn primary" disabled={!name.trim()}>{busy ? 'Saving…' : 'Save view'}</button>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}

export function SavedViews({ settings }) {
  const { project, user } = useWorkspace();
  const [dialog, open] = useState(null);
  const [busy, lock] = useState(false);
  const [error, report] = useState('');
  const [send] = useState(requestKey);
  const { views, active } = settings;
  const list = views.data?.views || [];
  const base = '/projects/' + project._id + '/views';
  const close = () => { open(null); report(''); };
  async function change(method, path, body) {
    if (busy) return;
    lock(true);
    report('');
    try {
      const result = await send(method, base + path, body);
      await views.refetch();
      if (method === 'post') settings.select(result._id);
      if (method === 'delete' && active?._id === dialog._id) settings.reset();
      close();
    } catch (err) {
      if (dialog) report(message(err));
      else toast.error(message(err));
    } finally {
      lock(false);
    }
  }
  async function copy(view) {
    try {
      await navigator.clipboard.writeText(location.origin + pathFor(project) + '?saved=' + view._id);
      toast.success('View link copied');
    } catch {
      toast.error('Copy unavailable. Open the view and copy its address.');
    }
  }
  return (
    <div className="saved-views">
      <Popover label="Saved views" active={!!active} trigger={<><Bookmark size={15} />{active?.name || 'Views'}</>}>
        {(dismiss) => (
          <div className="view-menu">
            <button className="option" onClick={() => { dismiss(); open('save'); }}>Save current view</button>
            {views.isError && <button className="option" onClick={() => views.refetch()}>Retry loading views</button>}
            {list.map((v) => (
              <div className="view-item" key={v._id}>
                <button onClick={() => { dismiss(); settings.select(v._id); }}>
                  <span>{v.name}<small>{v.shared ? 'Project' : 'Personal'}</small></span>
                  {active?._id === v._id && <Check size={15} />}
                </button>
                <button className="icon-btn" aria-label={(v.pinned ? 'Unpin ' : 'Pin ') + v.name}
                  disabled={busy} onClick={() => change('put', '/' + v._id + '/pin', { pinned: !v.pinned })}>
                  {v.pinned ? <PinOff /> : <Pin />}
                </button>
                {v.shared && <button className="icon-btn" aria-label={'Copy link to ' + v.name} onClick={() => copy(v)}><Copy /></button>}
                {((!v.shared && v.owner === user._id) ||
                  (canEdit(project, user) && [v.owner, project.createdBy].includes(user._id))) && (
                  <button className="icon-btn" aria-label={'Delete ' + v.name} onClick={() => { dismiss(); open(v); }}><Trash2 /></button>
                )}
              </div>
            ))}
          </div>
        )}
      </Popover>
      {list.filter((v) => v.pinned).map((v) => (
        <button className="view-chip" key={v._id} onClick={() => settings.select(v._id)}>
          <Pin size={13} />{v.name}
        </button>
      ))}
      <button className="view-chip" onClick={() => settings.preset({ reviewer: 'me' })}>Needs my review</button>
      <button className="view-chip" title="Still blocked since Monday, UTC" onClick={() => settings.preset({ blocked: 'week' })}>Blocked this week</button>
      {dialog === 'save' ? (
        <SaveView settings={settings} close={close} submit={(data) => change('post', '', data)} busy={busy} error={error} />
      ) : dialog && (
        <Modal label="Delete view" close={close} busy={busy}>
          <p>Delete “{dialog.name}”{dialog.shared ? ' for every member' : ''}? Issues stay on the board.</p>
          {error && <p role="alert">{error}</p>}
          <div className="actions">
            <button className="btn" onClick={close} disabled={busy}>Cancel</button>
            <button className="btn danger" onClick={() => change('delete', '/' + dialog._id)} disabled={busy}>Delete view</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
