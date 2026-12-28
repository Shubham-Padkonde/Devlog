import { lazy, Suspense, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { ArrowLeft, CalendarDays, Pencil, Plus, Settings2, TriangleAlert } from 'lucide-react';
import { sprintLabel } from '../utils/sprintLabel';
import { useWorkspace } from '../hooks/data';
import { useDraftSave } from '../hooks/useDraft';
import { get, message, requestKey } from '../utils/api';
import { canEdit, pathFor } from '../utils/config';
import { Failure, Skeleton } from '../components/Kit';
import Planner from '../components/Planner';
import SprintDialog from '../components/SprintDialog';
import './planning.css';

const Releases = lazy(() => import('../components/Releases'));
const SprintReport = lazy(() => import('../components/SprintReport'));
const hundredths = n => Math.round(n * 100);

function SprintSummary({ current, sprints, select, owner, open, protectedPlan, locked }) {
  const active = current.state === 'active';
  const canStart = !sprints.some((s) => s.state === 'active') && current.total > 0 && !current.done;
  const excess = current.capacity == null ? 0 : hundredths(current.points) - hundredths(current.capacity);
  const days = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return (
    <section className="sprint-banner" aria-label="Sprint overview">
      <div className="sprint-main">
        <div className="sprint-heading">
          <span className={'sprint-stage' + (active ? ' running' : '')}>{active ? 'Active' : 'Planned'}</span>
          <select value={current._id} aria-label="Sprint" onChange={(e) => select(e.target.value)}>
            {sprints.map((s) => (
              <option key={s._id} value={s._id}>
                {sprintLabel(s, sprints)}{s.state === 'active' && !active ? ' · Active' : ''}
              </option>
            ))}
          </select>
        </div>
        <p><strong>{current.goal}</strong></p>
        <div className="sprint-dates">
          <CalendarDays size={15} />
          {days.format(new Date(current.startDate))} – {days.format(new Date(current.endDate))}
        </div>
        {current.description && (
          <details><summary>Description</summary><p>{current.description}</p></details>
        )}
      </div>
      <div className="sprint-load">
        <div>
          <strong>{current.done} of {current.total} done</strong>
          <span>{current.points}{current.capacity != null ? ' / ' + current.capacity : ''} pts · {current.hours} h</span>
        </div>
        <progress aria-label="Sprint completion" value={current.done} max={current.total || 1} />
        <div>
          <span>{current.unestimated} unestimated · {current.unassigned} unassigned</span>
        </div>
        {excess > 0 && <strong className="sprint-warning">
          <TriangleAlert size={15} />{excess / 100} pts over capacity
        </strong>}
        {!active && current.done > 0 && (
          <p>Remove completed issues or reopen them before starting.</p>
        )}
      </div>
      <div className="sprint-actions">
        {owner && (
          <button className="icon-btn" aria-label="Edit sprint" title="Edit sprint" disabled={locked} onClick={() => open('edit')}>
            <Pencil />
          </button>
        )}
        {owner && !active && !protectedPlan && (
          <button className="btn" disabled={locked} onClick={() => open('cancel')}>Cancel sprint</button>
        )}
        {active && <Link className="btn" to={'?tab=reports&sprint=' + current._id}>View report</Link>}
        {owner && (active ? (
          <button className="btn primary" disabled={locked} onClick={() => open('close')}>Complete sprint</button>
        ) : (
          <button className="btn primary" disabled={!canStart || locked} onClick={() => open('start')}>Start sprint</button>
        ))}
        {owner && protectedPlan && <small>A past report links to this sprint, so it cannot be cancelled.</small>}
        {owner && !active && !canStart && !current.done && (
          <small>{current.total ? 'Complete the active sprint first.' : 'Add issues to start.'}</small>
        )}
      </div>
    </section>
  );
}

function PlanningView({ data, project, user, url, select, selected, refreshing }) {
  const { sprints, enabled, projectRevision } = data;
  const owner = project.createdBy === user._id;
  const editable = canEdit(project, user);
  const upcoming = sprints.filter((s) => s.state !== 'closed');
  const current = upcoming.find((s) => s._id === selected) || upcoming[0];
  const protectedPlan = current?.state === 'planned' && sprints.some(s => s.destination === current._id);
  const [savingDraft, setSavingDraft] = useState(null);
  const [draft, setDraft] = useState(null);
  const [send] = useState(requestKey);
  const [busy, persist] = useDraftSave();
  const [error, report] = useState('');

  const updating = refreshing || project.revision !== projectRevision;
  function open(action, items) {
    report('');
    setDraft({ action, sprint: current, items, revision: projectRevision });
  }
  function save(command, expectedRevision) {
    report('');
    setSavingDraft(draft);
    return persist(() => send('post', url, { ...command, expectedRevision }), (result) => {
      // A drag can return after an unrelated form opened. Acknowledge
      // only the draft responsible for this request.
      setDraft(active => active === draft ? null : active);
      if (command.action === 'create') select(result.id);
      if (command.action === 'cancel') select('');
      if (command.action === 'close') select(command.sprint, true);
      toast.success({
        create: 'Sprint created', edit: 'Sprint updated', start: 'Sprint started',
        cancel: 'Sprint cancelled', close: 'Sprint completed', plan: 'Plan updated',
        toggle: command.enabled ? 'Sprint planning enabled' : 'Sprint planning turned off',
      }[command.action]);
    }, (e) => {
      if (draft) report(message(e));
      else toast.error(message(e));
    });
  }

  return (
    <>
      <div className="sprint-title">
        <h1>Sprint planning</h1>
        {enabled && owner && (
          <>
            <button className="btn" disabled={busy || updating} onClick={() => open('toggle')}><Settings2 size={15} />Settings</button>
            <button className="btn primary" onClick={() => open('create')}><Plus size={15} />New sprint</button>
          </>
        )}
      </div>
      {enabled ? (
        <>
          {current ? (
            <SprintSummary current={current} sprints={upcoming} owner={owner} open={open} select={select}
              protectedPlan={protectedPlan} locked={busy || updating} />
          ) : (
            <p className="sprint-intro">
              {owner ? 'Create a sprint when your team is ready to commit to a goal. ' :
                'Only project owners can create sprints. '}
              The backlog includes all open issues outside a sprint.
            </p>
          )}
          <Planner
            url={url} project={project} revision={projectRevision} sprint={current} backlogTotal={data.backlogTotal}
            editable={editable} open={open} save={save} busy={busy} updating={updating}
          />
        </>
      ) : (
        <section className="sprint-welcome">
          <CalendarDays size={28} />
          <h2>Plan work in sprints</h2>
          <p>
            Prioritize your backlog, estimate work and compare delivery with your original commitment.
            Enabling sprints keeps your board and workflow intact.
          </p>
          {owner ? (
            <button className="btn primary" disabled={busy}
              onClick={() => save({ action: 'toggle', enabled: true }, projectRevision)}>
              {busy ? 'Enabling…' : 'Enable sprints'}
            </button>
          ) : <p>The project owner can enable sprint planning.</p>}
          <Link to="?tab=releases">Manage releases without sprints</Link>
        </section>
      )}
      {draft && (draft.action === 'plan' ? editable : owner) && enabled && (
        <SprintDialog
          draft={draft} sprints={upcoming} revision={projectRevision} busy={busy && draft === savingDraft}
          waiting={updating || busy} error={error}
          close={() => setDraft(null)} save={save} url={url}
        />
      )}
    </>
  );
}

export default function Planning() {
  const { project, user } = useWorkspace();
  const [params, change] = useSearchParams();
  const tab = params.get('tab') || 'planning';
  const selected = params.get('sprint');
  const url = '/projects/' + project._id + '/planning';
  const query = useQuery({
    queryKey: ['issues', project._id, 'planning'],
    queryFn: ({ signal }) => get(url, {}, signal),
    refetchOnMount: 'always',
    gcTime: 0,
  });
  if (query.isPending) return <Skeleton />;
  if (query.isError) return <Failure message="Could not load project planning." retry={query.refetch} />;
  const data = query.data;
  const reports = data.sprints.filter((s) => s.state !== 'planned');
  function select(sprint, report = false) {
    change(report ? { tab: 'reports', sprint } : sprint ? { sprint } : {});
  }

  return (
    <>
      <nav className="planning-nav" aria-label="Project views">
        <Link to={pathFor(project)}><ArrowLeft size={15} />Board</Link>
        {(data.enabled || project.createdBy === user._id) && (
          <Link to={url} aria-current={tab === 'planning' ? 'page' : undefined}>Planning</Link>
        )}
        {(data.enabled || reports.length > 0) && (
          <Link to="?tab=reports" aria-current={tab === 'reports' ? 'page' : undefined}>Reports</Link>
        )}
        <Link to="?tab=releases" aria-current={tab === 'releases' ? 'page' : undefined}>Releases</Link>
      </nav>
      <Suspense fallback={<Skeleton />}>
        {tab === 'releases' ? (
          <Releases project={project} user={user} />
        ) : tab === 'reports' ? (
          reports.length ? (
            <SprintReport key={selected} project={project} user={user} sprints={reports} sprintId={selected} />
          ) : (
            <div className="sprint-welcome">
              <h1>Sprint reports</h1>
              <p>Reports become available when the first sprint starts.</p>
              <Link to={url}>View planning</Link>
            </div>
          )
        ) : (
          <PlanningView data={data} refreshing={query.isFetching} {...{ project, user, url, selected, select }} />
        )}
      </Suspense>
    </>
  );
}
