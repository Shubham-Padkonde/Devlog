import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { priorities, statuses } from '../utils/config';
import { Pager } from './ImportReport';

const groups = {
  statuses: 'Statuses',
  people: 'People',
  types: 'Issue types',
  priorities: 'Priorities',
};
const size = 15;

function Section({ label, items, children, open = false, note, accept }) {
  const [page, select] = useState(0);
  if (!items.length) return null;
  return (
    <details className="mapping-section" open={open}>
      <summary><ChevronDown size={17} />{label}<span className="count">{items.length}</span></summary>
      {note && <p>{note}</p>}
      {items.slice(page * size, (page + 1) * size).map((item, i) => children(item, page * size + i))}
      <Pager page={page} select={select} count={items.length} size={size} />
      {accept && (
        <button type="button" className="btn" onClick={accept}>Accept suggested {label.toLowerCase()}</button>
      )}
    </details>
  );
}

export default function JiraMapping({ plan, options, update, user }) {
  const columns = options.columns || plan.columns;
  const ignored = columns.filter((field) => field === 'ignore').length;
  const remapped = columns.some((value, i) => plan.columns[i] !== value);
  const targets = {
    people: { unmapped: 'Unmapped', me: 'Me · ' + user.name },
    types: { Task: 'Task', Story: 'Story', Bug: 'Bug', Epic: 'Epic' },
    priorities,
  };
  function setColumn(index, value) {
    // A different source field can change the distinct values in every group.
    update({ name: options.name, site: options.site, columns: columns.with(index, value) });
  }
  function setEntry(group, index, patch) {
    const entries = options[group] || plan[group];
    update({ ...options, [group]: entries.with(index, { ...entries[index], ...patch }) });
  }
  return (
    <div className="mapping">
      <p>{columns.length - ignored} of {columns.length} columns mapped. {ignored} skipped.
        {' '}Repeated comment and label columns are kept in file order.</p>
      <Section label="CSV columns" items={plan.headers} open>
        {(header, i) => (
          <div className="mapping-row" key={i}>
            <span><small>{i + 1}</small> {header || 'Untitled column'}</span>
            {plan.locked?.[i] ? <span className="mapping-locked">Skipped · protected or unsupported</span> : (
              <select aria-label={'Column ' + (i + 1) + ' ' + header}
                value={columns[i]} onChange={(event) => setColumn(i, event.target.value)}>
                {plan.fields.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}
              </select>
            )}
          </div>
        )}
      </Section>
      {remapped ? <p role="status">Recheck the new columns before mapping individual values.
        Changing columns resets those choices.</p> : Object.entries(groups).map(([group, label]) => (
        <Section label={label} key={group} items={options[group] || plan[group]}
          note={group === 'people'
            ? 'Only map your own identity to yourself. Unmapped assignees stay unassigned. Historical names remain text.'
            : group === 'statuses' ? 'Choose a column name and reporting category for each Jira status.'
              : 'Check the proposed values, including defaults for unfamiliar names.'}
          accept={group !== 'people' && !options[group] && (() => update({ ...options, [group]: plan[group] }))}>
          {(item, i) => (
            <div className="mapping-row" key={i}>
              <span>{item.source || 'Blank'}</span>
              {group === 'statuses' ? (
                <div className="mapping-lane">
                  <input required maxLength={40} aria-label={'Column for ' + item.source} value={item.name}
                    onChange={(event) => setEntry(group, i, { name: event.target.value })} />
                  <select aria-label={'Category for ' + item.source} value={item.category}
                    onChange={(event) => setEntry(group, i, { category: event.target.value })}>
                    {Object.entries(statuses).map(([id, name]) => <option value={id} key={id}>{name}</option>)}
                  </select>
                </div>
              ) : (
                <select aria-label={label + ' · ' + item.source} value={item.target}
                  onChange={(event) => setEntry(group, i, { target: event.target.value })}>
                  {Object.entries(targets[group]).map(([id, name]) => <option value={id} key={id}>{name}</option>)}
                </select>
              )}
            </div>
          )}
        </Section>
      ))}
    </div>
  );
}
