import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowUpRight, CheckCircle2, Clock, Pause, Play } from 'lucide-react';
import { Failure, Modal, Skeleton } from '../components/Kit';
import JiraPreview from '../components/JiraPreview';
import ImportReport, { Totals } from '../components/ImportReport';
import { useWorkspace } from '../hooks/data';
import { useDraftSave } from '../hooks/useDraft';
import { api, get, message, refresh } from '../utils/api';
import { pathFor } from '../utils/config';
import { canImport } from '../utils/transfer';
import { when } from '../utils/handoff';
import './imports.css';

const running = (job) => ['queued', 'processing'].includes(job?.state);
const published = (job) => ['completed', 'rolledBack', 'compared'].includes(job?.state);
const names = {
  queued: 'Queued', processing: 'Processing', paused: 'Paused', failed: 'Failed',
  cancelled: 'Cancelled', completed: 'Completed', rolledBack: 'Rolled back', compared: 'Compared',
};

function History() {
  const { user } = useWorkspace();
  const jobs = useQuery({
    queryKey: ['imports', user._id],
    queryFn: ({ signal }) => get('/imports', {}, signal),
    gcTime: 0,
    refetchOnMount: 'always',
    refetchInterval: (query) => query.state.data?.some(running) ? 1000 : false,
  });
  if (jobs.isPending) return <p role="status">Checking previous imports…</p>;
  if (jobs.isError) return <Failure message="Import history unavailable" retry={jobs.refetch} />;
  if (!jobs.data.length) return null;
  return (
    <section aria-label="Recent imports" className="transfer-history">
      <h2>Recent imports</h2>
      {jobs.data.map((job) => (
        <Link to={'?job=' + job._id} key={job._id}>
          <div><strong>{job.name}</strong><small>{job.projectKey} · {job.site} · {when(job.createdAt)}</small></div>
          <span>{names[job.state]} <ArrowUpRight size={15} /></span>
        </Link>
      ))}
    </section>
  );
}

function JobActions({ job, reload }) {
  const { projects, user } = useWorkspace();
  const [busy, save] = useDraftSave();
  const [error, report] = useState('');
  const [confirm, ask] = useState('');
  const rollback = confirm === 'rollback';
  const pending = running(job) || ['paused', 'failed'].includes(job.state);
  function action(command) {
    report('');
    save(
      () => api.post('/imports/' + job._id + '/' + command, {}, { timeout: 60000 }),
      () => { ask(''); reload(); },
      (err) => { ask(''); report(message(err)); reload(); }
    );
  }
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <div className="transfer-controls">
        {running(job) && (
          <button className="btn" disabled={busy} onClick={() => action('pause')}><Pause size={14} />Pause</button>
        )}
        {pending && !running(job) && canImport(projects, user) && (
          <button className="btn primary" disabled={busy} onClick={() => action('resume')}><Play size={14} />Resume</button>
        )}
        {pending && <button className="btn" disabled={busy} onClick={() => ask('cancel')}>Cancel import</button>}
        {job.state === 'completed' && (
          <button className="btn" onClick={() => ask('rollback')}>Roll back import</button>
        )}
      </div>
      {confirm && (
        <Modal label={rollback ? 'Roll back import?' : 'Cancel import?'} busy={busy} close={() => ask('')}>
          <p className="project-warning"><strong>{job.name}</strong> · {job.projectKey}</p>
          <p>{rollback
            ? 'This permanently removes unchanged imported issues and their imported comments. The project stays. Edited or reviewed work and issues linked to it are preserved.'
            : 'This discards the staged rows. No project will be published. To try again, preview the file again.'}</p>
          <div className="actions">
            <button data-focus className="btn" disabled={busy} onClick={() => ask('')}>Keep import</button>
            <button className="btn delete-confirm" disabled={busy} onClick={() => action(confirm)}>
              {rollback ? 'Roll back' : 'Discard import'}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

function Receipt({ id, comparison }) {
  const { user, projects } = useWorkspace();
  const query = useQuery({
    queryKey: ['imports', user._id, id],
    queryFn: ({ signal }) => get('/imports/' + id, {}, signal),
    enabled: !comparison,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchInterval: (q) => running(q.state.data) ? 1000 : false,
  });
  const job = comparison || query.data;
  const state = job?.state;
  const project = projects.find((p) => p._id === job?.project && p.createdBy === user._id);
  useEffect(() => {
    if (state && !['queued', 'processing'].includes(state)) refresh();
  }, [id, state]);
  if (!comparison && query.isError)
    return <Failure message={message(query.error)} retry={query.refetch} />;
  if (!job) return <Skeleton />;
  if (published(job) && !project)
    return <Failure message="Checking access to the destination project" retry={refresh} />;
  return (
    <section className="transfer-panel">
      <div className="transfer-heading">
        <div>
          <h2>{comparison ? 'Comparison receipt' : published(job) ? 'Import receipt' : 'Import progress'}</h2>
          <p>{job.name} · {job.projectKey} · {job.site}</p>
        </div>
        <span role="status" className="transfer-state">
          {published(job) ? <CheckCircle2 size={17} /> : <Clock size={17} />}{names[state]}
        </span>
      </div>
      {job.message && <p role="alert">{job.message}</p>}
      {published(job) ? (
        <>
          <Totals totals={job.totals} />
          <p>{job.total} source rows accounted for. Unresolved references can overlap other outcomes.</p>
          {comparison && <p className="transfer-callout">No changes were made. Download the comparison before leaving.
            The saved receipt belongs to the original import.</p>}
          {state === 'rolledBack' && <p>Rollback kept edited, reviewed and connected work. See preserved rows below.</p>}
          <div className="transfer-heading">
            <Link className="btn primary" to={pathFor(project)}>Open project <ArrowUpRight size={16} /></Link>
            {!comparison && <JobActions job={job} reload={query.refetch} />}
          </div>
          <ImportReport rows={job.rows} project={project._id} />
          {!!job.missing?.length && (
            <>
              <p className="transfer-callout">These earlier identities have no validated match in this upload.
                Check the export filters and rejected rows. DevLog left the original work unchanged.</p>
              <ImportReport rows={job.missing} project={project._id} absent />
            </>
          )}
        </>
      ) : state === 'cancelled' ? (
        <p>Staged rows discarded. No project was created.</p>
      ) : (
        <>
          <div>
            <progress value={job.processed} max={job.total} aria-label="Import progress" />
            <p aria-live="polite">{job.processed} of {job.total} rows processed</p>
          </div>
          <p>Incomplete work stays private. Return through Recent imports to check progress.
            Unfinished imports expire after 24 hours.</p>
          <JobActions job={job} reload={query.refetch} />
        </>
      )}
    </section>
  );
}

export default function Imports() {
  const { user, projects } = useWorkspace();
  const [params, navigate] = useSearchParams();
  const id = params.get('job');
  const [comparison, compare] = useState(null);
  const receipt = !!(id || comparison);
  function finish(job) {
    if (job.state === 'compared') compare(job);
    else navigate({ job: job._id });
    window.scrollTo(0, 0);
  }
  return (
    <div className="transfer">
      <Link className="transfer-link" to={receipt ? '/imports' : '/projects'} onClick={() => compare(null)}>
        <ArrowLeft size={15} />{receipt ? 'All imports' : 'Projects'}
      </Link>
      <h1>Jira CSV import</h1>
      {receipt ? (
        <Receipt id={id} comparison={comparison} />
      ) : canImport(projects, user) ? (
        <JiraPreview finish={finish} history={<History />} />
      ) : (
        <>
          <p>Only project owners can begin an import in this workspace.</p>
          <History />
        </>
      )}
    </div>
  );
}
