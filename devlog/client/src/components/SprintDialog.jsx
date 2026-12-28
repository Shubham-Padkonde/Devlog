import { useState } from 'react';
import { get, message } from '../utils/api';
import { sprintLabel } from '../utils/sprintLabel';
import { Modal } from './Kit';

const day = 86400000;
const dateText = (date) => new Date(date).toISOString().slice(0, 10);
const dayCount = (start, end) => (Date.parse(end) - Date.parse(start)) / day + 1;
const labels = {
  edit: 'Edit sprint', create: 'New sprint', plan: 'Plan issues', start: 'Start sprint',
  cancel: 'Cancel sprint', close: 'Complete sprint', toggle: 'Sprint settings',
};
const actions = {
  edit: 'Save changes', create: 'Create sprint', plan: 'Apply changes', start: 'Start sprint',
  cancel: 'Cancel sprint', close: 'Complete sprint', toggle: 'Turn off sprints',
};

function SprintFields({ sprint }) {
  const [start, setStart] = useState(() => sprint?.startDate || dateText(Date.now()));
  const [end, setEnd] = useState(() => sprint?.endDate || dateText(Date.parse(start) + 13 * day));
  const duration = dayCount(start, end);
  function shift(date, days) {
    const result = Date.parse(date) + (days - 1) * day;
    setEnd(Number.isInteger(days) && days > 0 && result <= Date.parse('9999-12-31') ? dateText(result) : '');
  }
  return (
    <>
      <label>Sprint name
        <input data-focus name="name" required maxLength={90} defaultValue={sprint?.name} />
      </label>
      <label>Goal
        <input name="goal" required maxLength={300} defaultValue={sprint?.goal} />
      </label>
      <label>Description (optional)
        <textarea name="description" maxLength={2000} defaultValue={sprint?.description} />
      </label>
      <div className="field-grid">
        <label>Start date
          <input type="date" required min="1000-01-01" max="9999-12-31" name="startDate" value={start}
            onChange={(e) => {
              const date = e.target.value;
              if (date && duration > 0 && duration <= 90) shift(date, duration);
              setStart(date);
            }} />
        </label>
        <label>End date
          <input type="date" required min={start} max="9999-12-31" name="endDate" value={end}
            onChange={(e) => setEnd(e.target.value)} />
        </label>
        <label>Duration (days)
          <input type="number" required min="1" max="90" disabled={!start}
            value={Number.isFinite(duration) ? duration : ''}
            onChange={(e) => shift(start, Number(e.target.value))} />
        </label>
        <label>Capacity (points)
          <input type="number" min="0" step="0.01" max="1000000" name="capacity"
            defaultValue={sprint?.capacity ?? ''} placeholder="Optional" />
        </label>
      </div>
      <small>Plans use UTC and include both dates. Start and complete each sprint manually.</small>
    </>
  );
}

function PlanFields({ items, sprints }) {
  const single = items.length === 1;
  const [target, choose] = useState(items[0].sprint || 'backlog');
  const [points, changePoints] = useState(single);
  const [hours, changeHours] = useState(single);
  const done = items.some((i) => (i.category || i.status) === 'done');
  const current = items[0].sprint;
  const destination = sprints.find((s) => s._id === target);
  const active = sprints.find((s) => s.state === 'active');
  return (
    <>
      <p>{single ? items[0].issueId + ' · ' + items[0].title : items.length + ' issues selected'}</p>
      <label>Destination
        <select data-focus name="destination" value={target} onChange={(e) => choose(e.target.value)}>
          <option value="backlog">Backlog</option>
          {sprints.map((s) => (
            <option key={s._id} value={s._id} disabled={done && s._id !== current}>
              {sprintLabel(s, sprints)} · {s.state}
            </option>
          ))}
        </select>
      </label>
      {target !== (current || 'backlog') && (
        <>
          {active && (target === active._id || current === active._id) && (
            <small>This changes the active sprint’s scope. The original commitment stays the same.</small>
          )}
          {done && <small>Completed issues leave the sprint and stay on the board, outside the open backlog.</small>}
          {destination && destination.capacity != null && (
            <small>Currently planned · {Number(destination.points.toFixed(2))} of {destination.capacity} points</small>
          )}
        </>
      )}
      {single && (
        <label>Position
          <select name="position">
            <option value="">{target === (current || 'backlog') ? 'Keep position' : 'Add to end'}</option>
            <option value="before">Move to top</option>
            <option value="after">Move to bottom</option>
          </select>
        </label>
      )}
      {!single && (
        <>
          <label className="plan-check">
            <input type="checkbox" checked={points} onChange={(e) => changePoints(e.target.checked)} />
            Set story points for each issue
          </label>
          <label className="plan-check">
            <input type="checkbox" checked={hours} onChange={(e) => changeHours(e.target.checked)} />
            Set effort for each issue
          </label>
        </>
      )}
      {(points || hours) && (
        <>
          <div className="field-grid">
            {points && <label>Story points
              <input name="points" type="number" step="0.01" min="0" max="1000"
                defaultValue={single ? items[0].points ?? '' : ''} />
            </label>}
            {hours && <label>Effort (hours)
              <input name="hours" type="number" step="0.01" min="0" max="10000"
                defaultValue={single ? items[0].hours ?? '' : ''} />
            </label>}
          </div>
          <small>Leave an estimate blank to clear it. Zero is a known estimate.</small>
        </>
      )}
    </>
  );
}

function Confirmation({ action, sprint, sprints }) {
  if (action === 'toggle')
    return (
      <p>{sprints.some((s) => s.state === 'active') ? 'Complete the active sprint before turning sprints off.' :
        'Turning off sprint planning keeps your upcoming sprints and backlog order. Reports and releases remain available.'}</p>
    );
  if (action === 'cancel') {
    const count = sprint.total - sprint.done;
    return (
      <>
        <p>Cancel <strong>{sprintLabel(sprint, sprints)}</strong>?</p>
        <p>This removes the planned sprint. {count === 1 ? 'One open issue returns to the backlog.' :
          count + ' open issues return to the backlog in order.'}
          Completed issues stay on the board. Estimates are kept.</p>
      </>
    );
  }
  if (action === 'start')
    return (
      <>
        <p>Start <strong>{sprintLabel(sprint, sprints)}</strong> with {sprint.total} {sprint.total === 1 ? 'issue' : 'issues'} and {Number(sprint.points.toFixed(2))} estimated points?</p>
        <p>Later additions and removals are recorded separately from this commitment.</p>
        <small>{sprint.unestimated} unestimated · {sprint.unassigned} unassigned</small>
        {sprint.capacity != null && sprint.capacity < Number(sprint.points.toFixed(2)) && (
          <strong className="sprint-warning">The plan exceeds your {sprint.capacity} point capacity.</strong>
        )}
      </>
    );
  return (
    <>
      <p>Complete <strong>{sprintLabel(sprint, sprints)}</strong> with {sprint.done} done and {sprint.total - sprint.done} unfinished?
        The final report will be permanent.</p>
      {sprint.total > sprint.done && (
        <label>Unfinished work
          <select data-focus required name="destination" defaultValue="">
            <option value="" disabled>Choose a destination</option>
            <option value="backlog">Backlog</option>
            {sprints.filter((s) => s.state === 'planned').map((s) => (
              <option key={s._id} value={s._id}>{sprintLabel(s, sprints)}</option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}

const estimate = (text) => text === '' ? null : Number(text);

// Resolve a global position against the same snapshot as the dialog, even
// when the first or last issue is outside the visible or filtered page.
async function planChange({ items, revision }, values, url) {
  const change = {};
  const target = values.destination === 'backlog' ? null : values.destination;
  if (target !== (items[0].sprint || null)) change.sprint = target;
  for (const field of ['points', 'hours']) {
    if (field in values && items.some((issue) => (issue[field] ?? null) !== estimate(values[field])))
      change[field] = estimate(values[field]);
  }
  if (values.position) {
    const page = (n) => get(url + '/items', { sprint: values.destination, page: n, revision });
    let list = await page(1);
    if (values.position === 'after' && list.total > 50) list = await page(Math.ceil(list.total / 50));
    const anchor = list.items.at(values.position === 'before' ? 0 : -1);
    if (anchor && anchor._id !== items[0]._id) {
      change.sprint = target;
      change[values.position] = anchor._id;
    }
  }
  return change;
}

export default function SprintDialog({ draft, revision, sprints, close, busy, waiting, error, save, url }) {
  const { action, items, sprint } = draft;
  const [checking, wait] = useState(false);
  const [validation, report] = useState('');
  // A new sprint draft is independent of pending moves. Freeze the
  // revision on first submit so a lost reply cannot create another copy.
  const [submittedAt, freeze] = useState(null);
  const expected = action === 'create' ? submittedAt ?? revision : draft.revision;
  const stale = expected !== revision;
  const blocked = action === 'toggle' && sprints.some((s) => s.state === 'active');
  async function submit(e) {
    e.preventDefault();
    if (waiting || checking || stale || blocked) return;
    const values = Object.fromEntries(new FormData(e.currentTarget));
    const command = { action };
    report('');
    if (action === 'toggle') command.enabled = false;
    if (['start', 'close', 'edit', 'cancel'].includes(action)) command.sprint = sprint._id;
    if (action === 'close' && values.destination)
      command.destination = values.destination === 'backlog' ? null : values.destination;
    if (action === 'create' || action === 'edit') {
      if (!values.name.trim() || !values.goal.trim()) return report('Enter a sprint name and goal.');
      Object.assign(command, values, { capacity: estimate(values.capacity) });
    }
    if (action === 'plan') {
      wait(true);
      try {
        command.items = items.map((issue) => ({ id: issue._id, expectedVersion: issue.__v }));
        command.change = await planChange(draft, values, url);
        if (!Object.keys(command.change).length) return report('Choose a new position, destination or estimate.');
      } catch (err) {
        return report(message(err));
      } finally {
        wait(false);
      }
    }
    freeze(expected);
    await save(command, expected);
  }

  return (
    <Modal label={labels[action]} close={close} busy={busy || checking}>
      <form className="sprint-form" onSubmit={submit}>
        <fieldset disabled={busy || checking}>
          {action === 'plan' ? (
            <PlanFields items={items} sprints={sprints} />
          ) : action === 'create' || action === 'edit' ? (
            <>
              {action === 'edit' && <small>{sprintLabel(sprint, sprints)}</small>}
              <SprintFields sprint={action === 'edit' ? sprint : null} />
            </>
          ) : <Confirmation {...{ action, sprint, sprints }} />}
          {stale && !busy && (
            <p role="alert">The project changed. Close this dialog and review the latest plan before trying again.</p>
          )}
          {waiting && !busy && <small role="status">Waiting for the current plan to refresh…</small>}
          {!stale && (validation || error) && <p role="alert">{validation || error}</p>}
          <div className="actions">
            <button type="button" className="btn" onClick={close}>{action === 'cancel' ? 'Keep sprint' : 'Cancel'}</button>
            <button className="btn primary" disabled={blocked || stale || waiting}>
              {busy || checking ? 'Saving…' : actions[action]}
            </button>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}
