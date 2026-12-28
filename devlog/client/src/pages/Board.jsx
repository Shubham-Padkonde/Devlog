import Workflow from '../components/Workflow';
import Bulk from '../components/Bulk';
import { useState } from 'react';
import { useSearchParams, useNavigate, useLocation, Link } from 'react-router-dom';
import { DragDropContext, Draggable, Droppable } from '@hello-pangea/dnd';
import {
  Star,
  Pencil,
  Plus,
  Columns3,
  CalendarRange,
  GitPullRequest,
  List,
  ArrowUpDown,
  UserPlus,
  CalendarDays,
  MessageSquare,
  Check,
  X,
} from 'lucide-react';
import { toast } from 'react-hot-toast';
import { useIssues, useWorkspace } from '../hooks/data';
import { columns, tags } from '../utils/workflow';
import { get, message, requestKey, refresh } from '../utils/api';
import { canEdit, dateText } from '../utils/config';
import {
  Avatar,
  Faces,
  Priority,
  Tag,
  Status,
  SearchField,
  Skeleton,
  Empty,
  Failure,
  Popover,
} from '../components/Kit';
import useBoardView from '../hooks/useBoardView';
import { Filters, SavedViews } from '../components/Views';
import { IssueDrawer } from '../components/IssueForms';

function Card({ issue, select }) {
  return (
    <div className="card" onClick={select}>
      <div className="card-top">
        <span className="ticket">{issue.issueId}</span>
        <Priority value={issue.priority} />
      </div>
      <h3>{issue.title}</h3>
      <div className="card-tags">
        {issue.blockedSince && <strong>Blocked</strong>}
        {issue.type && issue.type !== 'Task' && <span>{issue.type}</span>}
        {tags(issue).map((l) => (
          <Tag key={l} value={l} />
        ))}
      </div>
      <div className="meta">
        {issue.due && (
          <span title={'Due ' + issue.due}>
            <CalendarDays />
            {dateText(issue.due)}
          </span>
        )}
        {issue.commentCount > 0 && (
          <span title={issue.commentCount + ' comments'}>
            <MessageSquare />
            {issue.commentCount}
          </span>
        )}
        <Avatar user={issue.assignee} size={25} />
      </div>
    </div>
  );
}
function Column({
  value,
  name,
  category,
  wip,
  occupancy,
  count,
  items,
  disabled,
  select,
  more,
  load,
  loading,
  checkbox,
}) {
  const { create, project, user } = useWorkspace();
  const writable = canEdit(project, user);
  return (
    <section className="column" aria-label={name}>
      <header>
        <h2>
          <Status value={category} name={name} />
        </h2>
        <span className="count">{count}</span>
        {writable && (
          <button className="icon-btn" aria-label={'Add issue to ' + name} onClick={() => create(value)}>
            <Plus />
          </button>
        )}
      </header>
      {!!wip && occupancy > wip && (
        <small className="wip">
          Over work limit · {occupancy} of {wip}
        </small>
      )}
      <Droppable droppableId={value}>
        {(drop, state) => (
          <div
            className={'stack ' + (state.isDraggingOver ? 'over' : '')}
            ref={drop.innerRef}
            {...drop.droppableProps}
          >
            {items.map((issue, index) => (
              <div key={issue._id} className="card-wrap">
                {checkbox(issue)}
                <Draggable draggableId={issue._id} index={index} isDragDisabled={disabled}>
                  {(drag, snapshot) => (
                    <div
                      ref={drag.innerRef}
                      {...drag.draggableProps}
                      {...drag.dragHandleProps}
                      role="button"
                      tabIndex={0}
                      className={'draggable ' + (snapshot.isDragging ? 'dragging' : '')}
                      onKeyDown={(e) => {
                        if (!e.defaultPrevented && e.key === 'Enter') {
                          e.preventDefault();
                          select(issue);
                        }
                      }}
                    >
                      <Card issue={issue} select={() => select(issue)} />
                    </div>
                  )}
                </Draggable>
              </div>
            ))}
            {drop.placeholder}
            {writable && !items.length && !state.isDraggingOver && (
              <button className="empty-column" onClick={() => create(value)}>
                <Plus size={16} />
                Add issue
              </button>
            )}
          </div>
        )}
      </Droppable>
      {more && (
        <button className="btn lane-more" disabled={loading} onClick={load}>
          {loading ? 'Loading…' : 'Load more ' + name + ' (' + items.length + ' of ' + count + ')'}
        </button>
      )}
    </section>
  );
}

function Rows({ issues, select, mine, checkbox }) {
  const { projects } = useWorkspace();
  const names = new Map(projects.map((p) => [p._id, p.name]));
  return (
    <div className="rows">
      {issues.map((issue) => (
        <div className="card-wrap" key={issue._id}>
          {checkbox(issue)}
          <button className="row" onClick={() => select(issue)}>
            <Status
              value={issue.category || issue.status}
              iconOnly
              name={
                columns(projects.find((p) => p._id === issue.project)).find((c) => c.id === issue.status)
                  ?.name
              }
            />
            <span className="ticket">{issue.issueId}</span>
            <span className="row-title">
              {issue.title}
              {mine && <small>{names.get(issue.project)}</small>}
            </span>
            <div className="card-tags">
              {issue.blockedSince && <strong>Blocked</strong>}
              {issue.type && issue.type !== 'Task' && <span>{issue.type}</span>}
              {tags(issue).map((l) => (
                <Tag key={l} value={l} />
              ))}
            </div>
            <Priority value={issue.priority} />
            <time>{dateText(issue.due)}</time>
            <Avatar user={issue.assignee} size={25} />
          </button>
        </div>
      ))}
    </div>
  );
}

const sorts = { manual: 'Manual order', priority: 'Priority', due: 'Due date', new: 'Newest first' };
export default function Board({ mine = false }) {
  const { project, star, stars, open, user, create, canCreate } = useWorkspace();
  const [params] = useSearchParams();
  const { state } = useLocation();
  const go = useNavigate();
  const settings = useBoardView(mine);
  const { view, show, search, type, q, filters, set, sort, order, reset, drawer } = settings;
  const [pending, optimistic] = useState(null);
  const [send] = useState(requestKey);
  const options = { ...filters, sort, q: q || undefined };
  const board = view === 'board';
  const query = useIssues(project?._id, options, board, !settings.pending && !settings.unavailable);
  const first = query.data?.pages[0];
  const scope = JSON.stringify([project?._id, view, options, canEdit(project, user)]);
  const snapshot = scope + ':' + first?.revision;
  const [extra, pages] = useState({ snapshot });
  if (extra.snapshot !== snapshot) pages({ snapshot });
  const [selection, choose] = useState(null);
  if (selection && selection.scope !== scope) choose(null);
  const selected = selection?.scope === scope ? selection.cards : null;
  function checkbox(card) {
    if (!selected) return null;
    const checked = selected.some((c) => c._id === card._id);
    return (
      <input
        type="checkbox"
        aria-label={'Select ' + card.issueId}
        checked={checked}
        disabled={!checked && selected.length === 50}
        onChange={() =>
          choose({ scope, cards: checked ? selected.filter((c) => c._id !== card._id) : [...selected, card] })
        }
      />
    );
  }
  async function load(lane, cursor) {
    const update = (patch) =>
      pages((old) => (old.snapshot === snapshot ? { ...old, [lane]: { ...old[lane], ...patch } } : old));
    update({ loading: true });
    try {
      const data = await get('/issues/board', { ...options, projectId: project._id, lane, cursor });
      if (data.revision === first.revision)
        update({ items: [...(extra[lane]?.items || []), ...data.items], next: data.nextByLane[lane] });
    } catch (error) {
      toast.error(message(error));
      await refresh();
    } finally {
      update({ loading: false });
    }
  }
  const filtered = !!(Object.keys(filters).length || q);
  const locked =
    !!selected ||
    (!mine && !canEdit(project, user)) ||
    filtered ||
    !!search.trim() ||
    sort !== 'manual' ||
    query.isError;
  const counts = query.data?.pages[0]?.counts || {};
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const lanes = columns(project);
  const items = pending || [
    ...(query.data?.pages.flatMap((p) => p.items) || []),
    ...lanes.flatMap((lane) => extra[lane.id]?.items || []),
  ];
  const groups = lanes.map(({ id: value, ...lane }) => {
    const cursor = extra[value]?.items ? extra[value].next : first?.nextByLane?.[value];
    const loaded = items.filter((i) => i.status === value);
    return {
      ...lane,
      value,
      items: loaded,
      occupancy: first?.occupancy?.[value] ?? counts[value] ?? 0,
      count: counts[value] || 0,
      more: !!cursor,
      loading: extra[value]?.loading,
      load: () => load(value, cursor),
    };
  });
  function select(issue) {
    if (mine) go('/projects/' + issue.project + '/board?issue=' + issue._id);
    else drawer(issue._id);
  }
  async function move({ source, destination, draggableId }) {
    if (!destination || pending || locked) return;
    const { droppableId: status, index: toIndex } = destination;
    if (status === source.droppableId && toIndex === source.index) return;
    const from = groups.find((g) => g.value === source.droppableId).items;
    const to = groups.find((g) => g.value === status).items;
    const [moved] = from.splice(source.index, 1);
    if (!moved || moved._id !== draggableId) return;
    if (toIndex === to.length && groups.find((g) => g.value === status).more) {
      toast.error('Load more cards to place it here, or change status in the issue.');
      return;
    }
    const previous = to[toIndex - 1]?._id || null;
    const next = to[toIndex]?._id || null;
    to.splice(toIndex, 0, { ...moved, status });
    optimistic(groups.flatMap((g) => g.items));
    try {
      await send('post', '/issues/' + draggableId + '/move', {
        status,
        previous,
        next,
        expectedRevision: query.data.pages[0].revision,
      });
    } catch (e) {
      toast.error(message(e));
    } finally {
      await refresh();
      optimistic(null);
    }
  }
  if (settings.pending) return <Skeleton />;
  if (settings.unavailable)
    return (
      <Empty
        title="View unavailable"
        detail="Choose a different view or clear this link."
        label="Clear view"
        action={settings.reset}
      />
    );
  const starred = stars.includes(project?._id);
  return (
    <>
      {!mine ? (
        <div className="cover">
          <div className="project-title">
            <h1>{project.name}</h1>
            {user._id === project.createdBy && (
              <button
                className="icon-btn"
                title="Edit project"
                aria-label="Edit project"
                onClick={() => open({ type: 'project', p: project })}
              >
                <Pencil />
              </button>
            )}
            <button
              className={'icon-btn ' + (starred ? 'starred' : '')}
              aria-pressed={starred}
              title="Pin project"
              aria-label="Pin project"
              onClick={() => star(project._id)}
            >
              <Star fill={starred ? 'currentColor' : 'none'} />
            </button>
          </div>
          <div className="members">
            <Link to="/team">
              <span className="sr-only">View project members</span>
              <Faces members={project.members} size={32} />
            </Link>
            {user._id === project.createdBy && !project.sample && (
              <button className="btn invite" onClick={() => open({ type: 'invite', p: project })}>
                <UserPlus size={15} />
                Invite
              </button>
            )}
          </div>
        </div>
      ) : (
        <h1>My issues</h1>
      )}
      {!mine && (
        <div className="board-settings">
          <SavedViews settings={settings} />
          <div className="board-actions">
            {project.planning || user._id === project.createdBy ? (
              <Link className="btn" to={'/projects/' + project._id + '/planning'}>
                <CalendarRange size={15} />Planning
              </Link>
            ) : (
              <Link className="btn" to={'/projects/' + project._id + '/planning?tab=releases'}>
                Releases
              </Link>
            )}
            {canEdit(project, user) && !selected && (
              <button className="btn" onClick={() => choose({ scope, cards: [] })}>
                Select issues
              </button>
            )}
            <Workflow project={project} />
            {!project.sample && (
              <Link className="btn" to={'/projects/' + project._id + '/engineering'}>
                <GitPullRequest size={15} />GitHub
              </Link>
            )}
          </div>
        </div>
      )}
      {selected && <Bulk project={project} selection={selected} clear={() => choose(null)} />}
      <div className="toolbar">
        {!mine && (
          <div className="view-toggle">
            <button aria-pressed={view === 'board'} onClick={() => show('board')}>
              <Columns3 size={16} />
              Board
            </button>
            <button aria-pressed={view === 'list'} onClick={() => show('list')}>
              <List size={17} />
              List
            </button>
          </div>
        )}
        <div className="controls">
          <SearchField value={search} set={type} />
          <Filters filters={filters} set={set} mine={mine} />
          <Popover
            label="Sort issues"
            active={sort !== (mine ? 'new' : 'manual')}
            trigger={
              <>
                <ArrowUpDown size={15} />
                <span>Sort</span>
              </>
            }
          >
            {(close) =>
              Object.entries(sorts)
                .filter(([k]) => !mine || k !== 'manual')
                .map(([k, v]) => (
                  <button
                    className="option"
                    key={k}
                    onClick={() => {
                      order(k);
                      close();
                    }}
                  >
                    {v}
                    {sort === k && <Check size={15} />}
                  </button>
                ))
            }
          </Popover>
        </div>
      </div>
      {(filtered || sort !== (mine ? 'new' : 'manual')) && (
        <div className="notice">
          {view === 'board' ? 'Clear filters and sorting to drag issues.' : 'Showing matching issues.'}
          <button onClick={reset}>
            Clear
            <X size={13} />
          </button>
        </div>
      )}
      {query.hasNextPage && (
        <div className="notice">
          Showing {items.length} of {total} matching issues. Counts include all matches.
        </div>
      )}
      {query.isPending ? (
        <Skeleton board={view === 'board'} />
      ) : query.isError ? (
        <Failure retry={query.refetch} />
      ) : !items.length && (filtered || view === 'list') ? (
        <Empty
          title={filtered ? 'No matching issues' : mine ? 'No issues assigned to you' : 'No issues yet'}
          detail={
            filtered
              ? 'Try another title, issue ID, or label.'
              : mine
                ? 'Issues assigned to you will appear here.'
                : canCreate
                  ? 'Create an issue to start planning.'
                  : 'New work will appear here.'
          }
          label={filtered ? 'Clear filters' : 'New issue'}
          action={filtered ? reset : canCreate ? () => create() : undefined}
        />
      ) : view === 'list' ? (
        <Rows checkbox={checkbox} issues={items} select={select} mine={mine} />
      ) : (
        <DragDropContext onDragEnd={move}>
          <div className="board" style={{ '--lanes': lanes.length }}>
            {groups.map((g) => (
              <Column
                checkbox={checkbox}
                key={g.value}
                {...g}
                disabled={!!(locked || pending)}
                select={select}
              />
            ))}
          </div>
        </DragDropContext>
      )}
      {query.hasNextPage && (
        <button className="btn more" disabled={query.isFetching} onClick={() => query.fetchNextPage()}>
          Load more issues
        </button>
      )}
      {params.get('issue') && project && (
        <IssueDrawer
          key={params.get('issue') + String(canEdit(project, user))}
          id={params.get('issue')}
          close={() => (state?.fromToday || state?.fromInbox ? go(-1) : drawer(null))}
        />
      )}
    </>
  );
}
