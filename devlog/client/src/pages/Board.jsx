import { useState } from 'react';
import { useSearchParams, useNavigate, useLocation, Link } from 'react-router-dom';
import { DragDropContext, Draggable, Droppable } from '@hello-pangea/dnd';
import {
  Star,
  Pencil,
  Plus,
  Columns3,
  List,
  SlidersHorizontal,
  ArrowUpDown,
  UserPlus,
  CalendarDays,
  MessageSquare,
  Check,
  X,
} from 'lucide-react';
import { toast } from 'react-hot-toast';
import { useIssues, useWorkspace, useDelayed } from '../hooks/data';
import { message, requestKey, refresh } from '../utils/api';
import { canEdit, dateText, priorities, statuses } from '../utils/config';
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
import { IssueDrawer } from '../components/IssueForms';

function Card({ issue, select }) {
  return (
    <div className="card" onClick={select}>
      <div className="card-top">
        <span className="ticket">{issue.issueId}</span>
        <Priority value={issue.priority} />
      </div>
      <h3>{issue.title}</h3>
      <Tag value={issue.label} />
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
function Column({ value, count, items, disabled, select }) {
  const { create, project, user } = useWorkspace();
  const writable = canEdit(project,user);
  return (
    <section className="column" aria-label={statuses[value]}>
      <header>
        <h2>
          <Status value={value} />
        </h2>
        <span className="count">{count}</span>
        {writable && <button
          className="icon-btn"
          aria-label={'Add issue to ' + statuses[value]}
          onClick={() => create(value)}
        >
          <Plus />
        </button>}
      </header>
      <Droppable droppableId={value}>
        {(drop, state) => (
          <div
            className={'stack ' + (state.isDraggingOver ? 'over' : '')}
            ref={drop.innerRef}
            {...drop.droppableProps}
          >
            {items.map((issue, index) => (
              <Draggable draggableId={issue._id} index={index} key={issue._id} isDragDisabled={disabled}>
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
    </section>
  );
}

function Rows({ issues, select, mine }) {
  const { projects } = useWorkspace();
  const names = new Map(projects.map((p) => [p._id, p.name]));
  return (
    <div className="rows">
      {issues.map((issue) => (
        <button className="row" key={issue._id} onClick={() => select(issue)}>
          <Status value={issue.status} iconOnly />
          <span className="ticket">{issue.issueId}</span>
          <span className="row-title">
            {issue.title}
            {mine && <small>{names.get(issue.project)}</small>}
          </span>
          <Tag value={issue.label} />
          <Priority value={issue.priority} />
          <time>{dateText(issue.due)}</time>
          <Avatar user={issue.assignee} size={25} />
        </button>
      ))}
    </div>
  );
}

const sorts = { manual: 'Manual order', priority: 'Priority', due: 'Due date', new: 'Newest first' };
function Filters({ filters, set, mine }) {
  const { project } = useWorkspace();
  const count = Object.keys(filters).length;
  function change(name, value) {
    const updated = { ...filters, [name]: value };
    if (!value) delete updated[name];
    set(updated);
  }
  return (
    <Popover
      label="Filter issues"
      active={count > 0}
      trigger={
        <>
          <SlidersHorizontal size={15} />
          <span>Filter</span>
          {count || ''}
        </>
      }
    >
      {(close) => (
        <>
          <strong>Filters</strong>
          <label>
            Priority
            <select value={filters.priority || ''} onChange={(e) => change('priority', e.target.value)}>
              <option value="">All priorities</option>
              {Object.entries(priorities).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          {mine ? (
            <label>
              Status
              <select value={filters.status || ''} onChange={(e) => change('status', e.target.value)}>
                <option value="">All statuses</option>
                {Object.entries(statuses).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label>
              Assignee
              <select value={filters.assignee || ''} onChange={(e) => change('assignee', e.target.value)}>
                <option value="">Everyone</option>
                {project.members.map((m) => (
                  <option key={m._id} value={m._id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="actions">
            <button className="btn" onClick={() => set({})}>
              Reset
            </button>
            <button className="btn primary" onClick={close}>
              Done
            </button>
          </div>
        </>
      )}
    </Popover>
  );
}

export default function Board({ mine = false }) {
  const { project, star, stars, open, user, projects } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const go = useNavigate();
  const [view, show] = useState(mine ? 'list' : 'board');
  const [search, type] = useState('');
  const q = useDelayed(search.trim());
  const [filters, set] = useState({});
  const [sort, order] = useState(mine ? 'new' : 'manual');
  const [pending, optimistic] = useState(null);
  const [send] = useState(requestKey);
  const query = useIssues(project?._id, { ...filters, sort, q: q || undefined });
  const filtered = !!(Object.keys(filters).length || q);
  const locked = (!mine && !canEdit(project,user)) || filtered || !!search.trim() || sort !== 'manual' || query.hasNextPage || query.isError;
  const counts = query.data?.pages[0]?.counts || {};
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const items = pending || query.data?.pages.flatMap((p) => p.items) || [];
  const groups = Object.keys(statuses).map((value) => ({
    value,
    count: pending ? items.filter((i) => i.status === value).length : counts[value] || 0,
    items: items.filter((i) => i.status === value),
  }));
  function select(issue) {
    if (mine) go('/projects/' + issue.project + '/board?issue=' + issue._id);
    else setParams({ issue: issue._id });
  }
  function reset() {
    set({});
    type('');
    order(mine ? 'new' : 'manual');
  }
  async function move({ source, destination, draggableId }) {
    if (!destination || pending || locked) return;
    const { droppableId: status, index: toIndex } = destination;
    if (status === source.droppableId && toIndex === source.index) return;
    const from = groups.find((g) => g.value === source.droppableId).items;
    const to = groups.find((g) => g.value === status).items;
    const [moved] = from.splice(source.index, 1);
    to.splice(toIndex, 0, { ...moved, status });
    optimistic(groups.flatMap((g) => g.items));
    try {
      await send('post', '/issues/' + draggableId + '/move', {
        status,
        toIndex,
        expectedRevision: query.data.pages[0].revision,
      });
    } catch (e) {
      toast.error(message(e));
    } finally {
      await refresh();
      optimistic(null);
    }
  }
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
                : 'Create an issue to start planning.'
          }
          label={filtered ? 'Clear filters' : 'New issue'}
          action={
            filtered
              ? reset
              : () =>
                  open(
                    projects.length ? { type: 'issue', p: project } : { type: 'project', thenIssue: true }
                  )
          }
        />
      ) : view === 'list' ? (
        <Rows issues={items} select={select} mine={mine} />
      ) : (
        <DragDropContext onDragEnd={move}>
          <div className="board">
            {groups.map((g) => (
              <Column key={g.value} {...g} disabled={!!(locked || pending)} select={select} />
            ))}
          </div>
        </DragDropContext>
      )}
      {query.hasNextPage && (
        <button className="btn more" disabled={query.isFetching} onClick={() => query.fetchNextPage()}>
          Load more issues{view === 'board' && sort === 'manual' && !filtered ? ' to enable drag' : ''}
        </button>
      )}
      {params.get('issue') && project && (
        <IssueDrawer
          key={params.get('issue') + String(canEdit(project,user))}
          id={params.get('issue')}
          close={() => state?.fromToday ? go(-1) : setParams({}, { replace: true })}
        />
      )}
    </>
  );
}
