import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DragDropContext, Draggable, Droppable } from '@hello-pangea/dnd';
import { useSearchParams } from 'react-router-dom';
import { ChevronsLeft, ChevronLeft, ChevronRight, GripVertical, Layers, ListFilter, X } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { useDelayed } from '../hooks/data';
import { columns } from '../utils/workflow';
import { get, refresh } from '../utils/api';
import { Empty, Failure, SearchField, Skeleton, Status } from './Kit';
import { IssueDrawer } from './IssueForms';

const pageSize = 50;

function useItems({ project, url, q, group, revision }, sprint, page) {
  const scope = { sprint, page, q, group };
  return useQuery({
    queryKey: sprint ? ['issues', project._id, 'planning', scope, revision] : ['no-sprint'],
    // A project mutation invalidates all views. For a fixed revision the
    // page cannot change. Let the refreshed summary choose the new key.
    queryFn: ({ signal, client, queryKey }) =>
      client.getQueryData(queryKey) ?? get(url + '/items', { ...scope, revision }, signal),
    enabled: !!sprint,
    // Keep the original handle mounted across revisions for keyboard focus.
    // Old pages cannot receive edits, even during a live reordering.
    placeholderData: (previous, query) =>
      JSON.stringify(query?.queryKey[3]) === JSON.stringify(scope) ? previous : undefined,
    gcTime: 0,
  });
}

function PlanningRow({ issue, index, editable, locked, grouped, reorder, project, inspect, plan, selection, pick }) {
  const selected = selection.includes(issue);
  const member = project.members.find((m) => m._id === issue.assignee);
  const lane = columns(project).find((c) => c.id === issue.status);
  const estimates = [
    issue.points != null && issue.points + ' pts',
    issue.hours != null && issue.hours + ' h',
  ].filter(Boolean);
  const caption = (issue.points == null && issue.hours != null ? 'No pts · ' : '') +
    (estimates.join(' · ') || 'Unestimated');
  function content(drag = {}, state = {}) {
    return (
      <div ref={drag.innerRef} {...drag.draggableProps}
        className={'plan-row' + (state.isDragging ? ' moving' : '') + (selected ? ' picked' : '')}>
          {reorder && (
            <span className="plan-grip" role="button" tabIndex={0} {...drag.dragHandleProps}
              aria-disabled={locked} aria-label={'Reorder ' + issue.issueId}
              onKeyDown={locked ? e => { if (e.key === ' ') e.preventDefault(); } : undefined}
              title={locked ? 'Wait for the plan to refresh' : 'Press Space, use arrows, then Space to drop'}>
              <GripVertical size={17} />
            </span>
          )}
          {editable && (
            <input type="checkbox" aria-label={'Select ' + issue.issueId}
              checked={selected} disabled={locked} onChange={() => pick(issue)} />
          )}
          <div className="plan-details">
            <button className="plan-link" onClick={() => inspect(issue._id)}>
              {issue.title}
            </button>
            <div>
              <span className="ticket">{issue.issueId}</span>
              <span>{issue.type || 'Task'}</span>
              <Status value={issue.category || lane?.category || 'backlog'} name={lane?.name} />
              <span>{member?.name || 'Unassigned'}</span>
            </div>
          </div>
          {editable ? (
            <button className={'plan-estimate' + (!estimates.length ? ' blank' : '')}
              disabled={locked} aria-label={'Plan ' + issue.issueId + ' · ' + caption} title={'Plan ' + issue.issueId}
              onClick={() => plan([issue])}>{caption}</button>
          ) : <small>{caption}</small>}
      </div>
    );
  }
  if (grouped || !editable) return content();
  return <Draggable draggableId={issue._id} index={index} isDragDisabled={!reorder || locked}>{content}</Draggable>;
}

function PlanColumn({ id, name, page, turn, query, selected, choose, grouped, q, ...row }) {
  const { data, isPending, isError } = query;
  const list = data?.items || [];
  const pages = Math.ceil((data?.total || 0) / pageSize);
  const selectedHere = selected?.id === id;
  const selection = selectedHere ? selected.items : [];
  const count = selection.length;
  const locked = row.locked || (!!selected && !selectedHere);
  const reorder = row.reorder && !selected;
  function update(items) {
    choose(items.length ? { id, items } : null);
  }
  function pick(item) {
    update(selection.includes(item) ? selection.filter((i) => i !== item) : [...selection, item]);
  }
  return (
    <section className="plan-column" aria-label={name}>
      <header>
        <h2>{name}</h2>
        {!isError && data && <span className="count">{data.total}</span>}
        {row.editable && list.length > 0 && !selected && (
          <button className="plan-all" disabled={locked} onClick={() => update(list)}>Select page</button>
        )}
        {selectedHere && (
          <>
            <button className="btn primary" onClick={() => row.plan(selection)} disabled={locked}>Plan {count}</button>
            <button className="icon-btn" onClick={() => choose(null)} aria-label="Clear selection"><X /></button>
          </>
        )}
      </header>
      {isPending ? <Skeleton /> : isError ? (
        <Failure message="Could not load this list." retry={refresh} />
      ) : (
        <>
          {pages > 1 && (
            <div className="plan-pagination">
              <button className="icon-btn" aria-label="First page" disabled={page <= 1}
                onClick={() => turn(1)}><ChevronsLeft /></button>
              <button className="icon-btn" aria-label="Previous page" disabled={page <= 1}
                onClick={() => turn(page - 1)}><ChevronLeft /></button>
              Page {page} of {pages}
              <button className="icon-btn" aria-label="Next page" disabled={page >= pages}
                onClick={() => turn(page + 1)}><ChevronRight /></button>
            </div>
          )}
          {grouped ? (
            list.map((issue, index) => (
              <div key={issue._id}>
                {(!index || list[index - 1].epic?._id !== issue.epic?._id) && (
                  <h3><Layers size={15} />
                    {issue.epic ? issue.epic.issueId + ' · ' + issue.epic.title : 'No epic'}
                  </h3>
                )}
                <PlanningRow {...row} grouped {...{ issue, index, selection, pick, locked, reorder }} />
              </div>
            ))
          ) : (
            <Droppable droppableId={id} isDropDisabled={!reorder || locked}>
              {(drop, state) => (
                <div ref={drop.innerRef} {...drop.droppableProps}
                  className={'plan-list' + (state.isDraggingOver ? ' over' : '')}>
                  {list.map((issue, index) => (
                    <PlanningRow key={issue._id} {...row} {...{ issue, index, selection, pick, locked, reorder }} />
                  ))}
                  {drop.placeholder}
                </div>
              )}
            </Droppable>
          )}
          {!list.length && (page > 1 ? (
            <Empty title="This page is empty" label="First page" action={() => turn(1)} />
          ) : q ? (
            <Empty title="No matching issues" />
          ) : id === 'backlog' ? (
            <Empty title="Backlog clear" detail="Open issues outside a sprint appear here." />
          ) : (
            <Empty title="No issues planned" detail={row.editable ? 'Drag issues here or select a group in the backlog.' : ''} />
          ))}
        </>
      )}
    </section>
  );
}

export default function Planner({ url, project, revision, sprint, backlogTotal, editable, open, busy, updating, save }) {
  const [params, change] = useSearchParams();
  const [grouped, groupByEpic] = useState(false);
  const [search, type] = useState('');
  const [requested, setPages] = useState({});
  const [selection, setSelection] = useState(null);
  const [mobileList, show] = useState('backlog');
  const dragRevision = useRef(null);
  const term = useDelayed(search.trim());
  const q = search.trim() ? term : '';
  const group = grouped ? 'epic' : undefined;
  const scope = { project, url, q, group, revision };
  const sprintId = sprint?._id;
  // The summary bounds each list even before its items arrive. Forget
  // obsolete page numbers so the view stays put if the list grows again.
  let pages = requested;
  function clamp(id, total) {
    if (!id || !pages[id]) return;
    const last = Math.max(1, Math.ceil(total / pageSize));
    if (pages[id] > last) pages = { ...pages, [id]: last };
  }
  clamp('backlog', backlogTotal);
  clamp(sprintId, sprint?.total);
  const backlog = useItems(scope, 'backlog', pages.backlog || 1);
  const planned = useItems(scope, sprintId, pages[sprintId] || 1);
  // Only the items endpoint knows the number of matches. Never adjust
  // the cursor from placeholder rows retained during a remote refresh.
  if (q) {
    for (const [id, query] of [['backlog', backlog], [sprintId, planned]]) {
      if (!query.isPlaceholderData && query.data?.projectRevision === revision)
        clamp(id, query.data.total);
    }
  }
  if (pages !== requested) setPages(pages);
  const selectionKey = JSON.stringify([revision, sprintId, group, q, pages]);
  // Never resurrect an old bulk selection when a filter or page is revisited.
  if (selection && selection.key !== selectionKey) setSelection(null);
  const selected = selection?.key === selectionKey ? selection : null;
  function choose(next) {
    setSelection(next && { key: selectionKey, ...next });
  }
  function inspect(id) {
    const next = new URLSearchParams(params);
    if (id) next.set('issue', id);
    else next.delete('issue');
    change(next, { replace: !id });
  }
  const filtered = grouped || !!search.trim() || !!q;
  const refreshing = updating || backlog.isFetching || backlog.isPlaceholderData ||
    !!(sprint && (planned.isFetching || planned.isPlaceholderData));
  const locked = busy || refreshing || q !== search.trim();
  const reorder = editable && !filtered;
  const lists = [{ id: 'backlog', name: 'Backlog', query: backlog }];
  if (sprint) lists.push({ id: sprintId, name: 'Sprint issues', query: planned });

  async function move({ source, destination, draggableId, reason }) {
    const interrupted = () => toast.error('The list changed. Review the new order and try again.');
    if (reason === 'CANCEL') return;
    if (dragRevision.current !== revision || !reorder || selected || locked) return interrupted();
    if (!destination) return;
    const from = source.droppableId;
    const to = destination.droppableId;
    if (from === to && source.index === destination.index) return;
    const rows = (id) => lists.find((list) => list.id === id)?.query.data?.items;
    const issue = rows(from)?.[source.index];
    const target = rows(to)?.filter((i) => i._id !== draggableId);
    if (issue?._id !== draggableId || !target) return interrupted();
    const change = { sprint: to === 'backlog' ? null : to };
    // Relative anchors refer to real neighbors, including a partial last page.
    const next = target[destination.index];
    if (next) change.before = next._id;
    else if (target.length) change.after = target.at(-1)._id;
    else if ((pages[to] || 1) > 1) return toast.error('Return to the first page before dropping here.');
    await save({ action: 'plan', items: [{ id: issue._id, expectedVersion: issue.__v }], change }, revision);
  }

  return (
    <>
      <div className="plan-controls">
        <SearchField placeholder="Find issues" value={search} set={(value) => { type(value); setPages({}); }} />
        <button className={'btn' + (grouped ? ' tinted' : '')} aria-pressed={grouped}
          onClick={() => { groupByEpic(!grouped); setPages({}); }}>
          <ListFilter size={16} />Group by epic
        </button>
        {editable && (
          <small role="status">{busy ? 'Saving plan…' : refreshing ? 'Refreshing plan…' : filtered ? 'Clear search and grouping to reorder.' :
            'Drag or use Space and arrow keys. Select estimates to plan an issue.'}</small>
        )}
      </div>
      {sprint && (
        <div className="plan-switch">
          {lists.map(({ id, name }) => (
            <button key={id} className="btn" aria-pressed={mobileList === (id === 'backlog' ? 'backlog' : 'sprint')}
              onClick={() => { show(id === 'backlog' ? 'backlog' : 'sprint'); choose(null); }}>
              {name}
            </button>
          ))}
        </div>
      )}
      <DragDropContext onBeforeDragStart={() => { dragRevision.current = revision; }} onDragEnd={move}>
        <div className={'plan-lists' + (sprint ? ' showing-' + mobileList : '')}>
          {lists.map((list) => (
            <PlanColumn key={list.id} {...list} page={pages[list.id] || 1}
              turn={(page) => setPages(previous => ({ ...previous, [list.id]: page }))}
              plan={(items) => open('plan', items)}
              {...{ project, editable, inspect, grouped, q, selected, choose, locked, reorder }} />
          ))}
        </div>
      </DragDropContext>
      {params.get('issue') && (
        <IssueDrawer key={params.get('issue')} id={params.get('issue')} close={() => inspect(null)} />
      )}
    </>
  );
}
