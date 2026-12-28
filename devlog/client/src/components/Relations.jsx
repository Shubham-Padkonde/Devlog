import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Link2, Plus, Unlink } from 'lucide-react';
import { useDelayed, useWorkspace } from '../hooks/data';
import { api } from '../utils/api';
import { columns } from '../utils/workflow';
import { when } from '../utils/handoff';
import './relations.css';

const kinds = {
  blockedBy: 'Blocked by',
  blocks: 'Blocks',
  parent: 'Parent',
  child: 'Child',
};

function Picker({ project, issue, links, busy, add }) {
  const [kind, choose] = useState('blockedBy');
  const [text, type] = useState('');
  const q = useDelayed(text.trim());
  const lookup = useQuery({
    queryKey: ['discovery', 'links', project._id, issue._id, issue.projectRevision, q],
    enabled: !!q,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const body = { projectId: project._id, q, limit: 8 };
      const { data } = await api.post('/issues/query', body, { signal });
      return data.items;
    },
  });
  const options = lookup.data?.filter((item) => item._id !== issue._id &&
    !links[kind].some((card) => card._id === item._id)) || [];
  return (
    <div className="link-picker">
      <select aria-label="Relationship" value={kind} disabled={busy} onChange={(e) => choose(e.target.value)}>
        {Object.entries(kinds).map(([key, label]) => (
          <option key={key} value={key} disabled={key === 'parent' && !!links.parent.length}>
            {label}
          </option>
        ))}
      </select>
      <input
        type="search"
        aria-label="Find an issue to link"
        value={text}
        onChange={(e) => type(e.target.value)}
        disabled={busy}
        maxLength={80}
        placeholder="Issue title or DL number"
      />
      {!!text.trim() && (
        <div className="link-options">
          {q !== text.trim() || lookup.isPending ? <small>Searching…</small>
            : lookup.isError ? <button className="btn" onClick={() => lookup.refetch()}>Retry search</button>
              : !options.length ? <small>No other matching issues in this project.</small>
                : options.map((item) => (
                  <button key={item._id} className="link-choice" disabled={busy}
                    onClick={() => add(kind, item)}>
                    <Plus size={15} />
                    <span><span className="ticket">{item.issueId}</span> {item.title}</span>
                  </button>
                ))}
        </div>
      )}
    </div>
  );
}

function elapsed(ms) {
  const minutes = Math.floor(ms / 60000);
  if (!minutes) return 'less than a minute';
  const hours = Math.floor(minutes / 60);
  return hours ? hours + ' h ' + minutes % 60 + ' min' : minutes + ' min';
}

export default function Relations({ issue, save, busy, readOnly }) {
  const { project } = useWorkspace();
  const { search, state } = useLocation();
  const [adding, setAdding] = useState(false);
  const { blockedBy, blocks, children, parent } = issue.relations;
  const links = { blockedBy, blocks, parent: parent ? [parent] : [], child: children };
  const lanes = columns(project);
  function linkTo(card) {
    const params = new URLSearchParams(search);
    params.set('issue', card._id);
    params.delete('comment');
    return '?' + params.toString();
  }
  function change(kind, card, remove = false) {
    const data = { kind, target: card._id, remove, expectedVersion: issue.__v };
    save('post', '/issues/' + issue._id + '/links', data, () => setAdding(false));
  }
  if (readOnly && !Object.values(links).some((cards) => cards.length) && !issue.blockedMs) return null;
  return (
    <section className="relations" aria-label="Linked issues">
      <div className="relation-bar">
        <h2 className="issue-heading">Linked issues</h2>
        {!readOnly && (
          <button className="btn" aria-expanded={adding} disabled={busy} onClick={() => setAdding(!adding)}>
            <Link2 size={15} /> {adding ? 'Cancel link' : 'Link issue'}
          </button>
        )}
      </div>
      {adding && !readOnly && (
        <Picker project={project} issue={issue} links={links} busy={busy} add={change} />
      )}
      {issue.blockedSince && <p>Blocked since {when(issue.blockedSince)}</p>}
      {issue.blockedMs > 0 && <small>Previous time blocked · {elapsed(issue.blockedMs)}</small>}
      {Object.entries(links).map(([kind, cards]) => cards.map((card) => {
        const status = lanes.find((lane) => lane.id === card.status)?.name || card.status;
        const title = <><span className="ticket">{card.issueId}</span> {card.title}</>;
        return (
          <div className="relation-row" key={kind + card._id}>
            <div>
              <small>{kinds[kind]} · {status}{card.assignee && ' · ' + card.assignee.name}</small>
              {busy ? <span>{title}</span> : (
                <Link to={linkTo(card)} state={state} replace={!!state?.fromToday}>{title}</Link>
              )}
            </div>
            {!readOnly && (
              <button className="icon-btn" aria-label={'Remove ' + kinds[kind] + ' link to ' + card.issueId}
                disabled={busy} onClick={() => change(kind, card, true)}>
                <Unlink size={16} />
              </button>
            )}
          </div>
        );
      }))}
    </section>
  );
}
