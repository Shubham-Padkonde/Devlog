import { useState } from 'react';
import { useDraftSave } from '../hooks/useDraft';
import { message, requestKey } from '../utils/api';
import { canEdit } from '../utils/config';
import { columns, labelsOf, tags } from '../utils/workflow';
import { Modal } from './Kit';
import './bulk.css';

function Preview({ plan, close, clear }) {
  const [busy, save] = useDraftSave();
  const [send] = useState(requestKey);
  const [result, finish] = useState(null);
  const [undo, restored] = useState(null);
  const [error, report] = useState('');
  const { rows, payload } = plan;
  const count = payload.items.length;
  // Only reverse rows this dialog actually changed. A status change can affect
  // dependent clocks and neighboring positions, so it has no automatic undo.
  function reverse() {
    const change = payload.change.label ? { removeLabel: payload.change.label } : { restoreAssignees: true };
    const items = rows
      .filter((row) => result.updated.includes(row.id))
      .map((row) => ({
        id: row.id,
        expectedVersion: row.expectedVersion + 1,
        ...(change.restoreAssignees ? { previousAssignee: row.previousAssignee } : {}),
      }));
    report('');
    save(
      () => send('post', '/issues/bulk', { projectId: payload.projectId, items, change }),
      restored,
      (err) => report(message(err))
    );
  }
  function apply() {
    report('');
    save(
      () => send('post', '/issues/bulk', payload),
      finish,
      (err) => report(message(err))
    );
  }
  return (
    <Modal label={result ? 'Bulk results' : 'Preview changes'} close={result ? clear : close} busy={busy}>
      {result ? (
        <p role="status">
          {result.updated.length} updated · {result.failed.length} failed · {rows.length - count} unchanged
        </p>
      ) : (
        <p>
          Only these {rows.length} selected {rows.length === 1 ? 'issue' : 'issues'} will be checked.{' '}
          Unchanged issues are skipped. Newer edits will be protected.
        </p>
      )}
      <ul className="bulk-preview" aria-label="Selected issues">
        {rows.map(({ id, issue, before, after, skip }) => {
          const failure = result?.failed.find((item) => item.id === id);
          const kept = undo?.failed.find((item) => item.id === id);
          return (
            <li key={id}>
              <strong>{issue}</strong>
              {kept ? (
                <span className="bulk-failure">Undo skipped · {kept.message}</span>
              ) : undo?.updated.includes(id) ? (
                <span>Restored · {before}</span>
              ) : failure ? (
                <span className="bulk-failure">Failed · {failure.message}</span>
              ) : (
                <span>
                  {skip ? 'Unchanged · ' + before : (result ? 'Updated · ' : '') + before + ' → ' + after}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {undo && (
        <p role="status">
          {undo.updated.length} restored · {undo.failed.length} skipped
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        {result ? (
          <>
            {!undo && !!result.updated.length && !payload.change.status && (
              <button className="btn" onClick={reverse} disabled={busy}>
                Undo updates
              </button>
            )}
            <button className="btn primary" onClick={clear} disabled={busy}>
              Done
            </button>
          </>
        ) : (
          <>
            <button data-focus className="btn" onClick={close} disabled={busy}>
              Back
            </button>
            <button className="btn primary" onClick={apply} disabled={!count || busy}>
              {busy ? 'Applying…' : 'Apply to ' + count}
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}

export default function Bulk({ project, selection, clear }) {
  const [field, setField] = useState('assignee');
  const [value, choose] = useState('');
  const [plan, preview] = useState(null);
  const members = project.members.filter((m) => canEdit(project, m));
  const lanes = columns(project);
  const options = {
    assignee: [{ id: 'none', name: 'Unassigned' }, ...members.map((m) => ({ id: m._id, name: m.name }))],
    status: lanes,
    label: labelsOf(project).map((name) => ({ id: name, name })),
  }[field];
  const target = options.find((option) => option.id === value);

  // Freeze the preview and the exact write versions together. A live update
  // during confirmation must never silently change the set or adopt a new version.
  function review() {
    const change = { [field]: field === 'assignee' && value === 'none' ? null : value };
    const rows = selection.map((card) => {
      const assignee = card.assignee?._id ?? card.assignee;
      const labels = tags(card);
      const current = {
        assignee:
          members.find((m) => m._id === assignee)?.name || (assignee ? 'Former member' : 'Unassigned'),
        status: lanes.find((lane) => lane.id === card.status)?.name || card.status,
        label: labels.join(', ') || 'No labels',
      };
      const skip = {
        assignee: (assignee || null) === change.assignee,
        status: card.status === value,
        label: labels.includes(value),
      }[field];
      return {
        previousAssignee: assignee || null,
        id: card._id,
        expectedVersion: card.__v,
        issue: card.issueId + ' · ' + card.title,
        before: current[field],
        after: field === 'label' ? [...labels, value].join(', ') : target.name,
        skip,
      };
    });
    const items = rows.filter((row) => !row.skip).map(({ id, expectedVersion }) => ({ id, expectedVersion }));
    preview({ rows, payload: { projectId: project._id, items, change } });
  }

  return (
    <section className="bulk-tools" aria-label="Bulk changes">
      <strong aria-live="polite">{selection.length} of 50 selected</strong>
      <select
        aria-label="Bulk action"
        value={field}
        onChange={(e) => {
          setField(e.target.value);
          choose('');
        }}
      >
        <option value="assignee">Assign to</option>
        <option value="label">Add label</option>
        <option value="status">Move to</option>
      </select>
      <select aria-label="Bulk value" value={target ? value : ''} onChange={(e) => choose(e.target.value)}>
        <option value="" disabled>
          Choose {field}
        </option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
      <button
        className="btn primary"
        onClick={review}
        disabled={!target || !selection.length || selection.length > 50}
      >
        Preview changes
      </button>
      <button className="btn" onClick={clear}>
        Cancel
      </button>
      {plan && <Preview plan={plan} close={() => preview(null)} clear={clear} />}
    </section>
  );
}
