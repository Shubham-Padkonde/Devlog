import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Check, GitPullRequest, History, Lock, RefreshCw, Workflow } from 'lucide-react';
import { useWorkspace } from '../hooks/data';
import useEngineering from '../hooks/useEngineering';
import { pathFor } from '../utils/config';
import { when } from '../utils/handoff';
import './engineering.css';

const triggers = {
  opened: 'Pull request opened',
  changes_requested: 'Changes requested',
  merged: 'Pull request merged',
  failed: 'CI failed',
  deployed: 'Deployment verified',
};
const fixed = {
  failed: 'Show a warning on the linked issue',
  deployed: 'Record the successful deployment',
};

function Paging({ page, previous, next, load, view }) {
  if (page === 1 && !next) return null;
  return (
    <div className="eng-line">
      <button className="btn" disabled={page === 1} onClick={() => load(view, previous)}>Previous</button>
      <span>Page {page}</span>
      <button className="btn" disabled={!next} onClick={() => load(view, next)}>Next</button>
    </div>
  );
}

function RepositoryPicker({ panel }) {
  const { extra, page, send, busy, load } = panel;
  const [id, choose] = useState('');
  const selected = extra.repositories.find(r => String(r.repoId) === id);
  return (
    <div className="eng-stack">
      {!extra.repositories.length ? (
        <p>No repositories available. Check the GitHub App installation and your access, then refresh.</p>
      ) : (
        <form onSubmit={e => {
          e.preventDefault();
          if (selected) send('connect', { repoId: selected.repoId, installationId: selected.installationId });
        }}>
          <label>Repository
            <select required value={id} onChange={e => choose(e.target.value)} disabled={busy}>
              <option value="" disabled>Select a repository</option>
              {extra.repositories.map(repo => (
                <option key={repo.repoId} value={repo.repoId}>
                  {repo.fullName} · {repo.private ? 'Private' : 'Public'}
                </option>
              ))}
            </select>
          </label>
          <div className="eng-line">
            <button className="btn primary" disabled={busy || !selected}>
              {busy ? 'Connecting…' : 'Connect repository'}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => load('', 1)}>Cancel</button>
          </div>
        </form>
      )}
      <Paging page={page} previous={panel.previous} next={extra.next} load={load} view="repositories" />
    </div>
  );
}

function Sync({ panel }) {
  const { data: { sync, owner }, action, busy, send } = panel;
  const { state, cursor, lastSuccessAt } = sync;
  const partial = state === 'partial';
  return (
    <div className="eng-sync">
      <div>
        <p role="status">
          {state === 'stale' && <strong>Data may be stale. </strong>}
          {partial && <strong>Synced through #{cursor}. More pull requests remain. </strong>}
          {lastSuccessAt
            ? <>Last successful sync <time dateTime={lastSuccessAt}>{when(lastSuccessAt)}</time></>
            : 'No full sync yet'}
        </p>
        {owner
          ? <small>Check up to three linked pull requests at a time. This never runs rules or moves issues.</small>
          : <small>The project owner can sync linked pull requests.</small>}
      </div>
      {owner && (
        <button className="btn" disabled={busy} onClick={() => send('reconcile', { cursor })}>
          {action === 'reconcile' ? 'Syncing…' : partial ? 'Continue sync' : 'Sync pull requests'}
        </button>
      )}
    </div>
  );
}

function Connection({ panel }) {
  const { data, busy, send, load, view } = panel;
  const [confirm, ask] = useState(false);
  const { configured, owner, connected, authorized, repository } = data;
  const linked = connected && authorized && repository;
  return (
    <section className="eng-card eng-connection" aria-label="Repository connection">
      <div className="eng-line">
        <GitPullRequest size={20} />
        <h2>{linked ? repository.fullName : connected ? 'Repository access' : 'Connect a repository'}</h2>
        {linked && (
          <>
            {repository.private && <span className="eng-badge"><Lock size={13} />Private</span>}
            <span className="eng-badge positive"><Check size={14} />Connected</span>
          </>
        )}
      </div>
      {!configured ? (
        <p>The GitHub App is unavailable on this DevLog server. Ask an administrator to configure it.
          Boards, reviews and planning work independently.</p>
      ) : linked ? (
        <p>Open an issue’s Development section to link a pull request or check reviews and CI.
          Each teammate needs their own GitHub access.</p>
      ) : connected ? (
        <p role="status">{data.error || 'Authorize your GitHub account to view this project’s development activity.'}</p>
      ) : owner ? (
        <p>Choose one repository where the GitHub App is installed. DevLog reads development activity
          and matches exact issue keys. Automation starts off.</p>
      ) : (
        <p>Ask the project owner to connect a GitHub repository.</p>
      )}
      {linked && <Sync panel={panel} />}
      {configured && view === 'repositories' && <RepositoryPicker panel={panel} />}
      {configured && !linked && (connected || owner) && !['limited', 'unavailable'].includes(data.sync?.state) && view !== 'repositories' && (
        <div className="eng-line">
          <button className="btn primary" disabled={busy} onClick={() => send('authorize')}>Authorize GitHub</button>
          {!connected && (
            <button className="btn" disabled={busy} onClick={() => load('repositories', 1)}>Choose repository</button>
          )}
        </div>
      )}
      {owner && connected && (confirm ? (
        <div className="eng-stack eng-note">
          <p>Disconnect GitHub? This stops automation and removes access to repository details.
            Existing issue changes stay in DevLog.</p>
          <div className="eng-line">
            <button className="btn" disabled={busy} onClick={() => ask(false)}>Keep connected</button>
            <button className="btn danger" disabled={busy} onClick={() => send('disconnect')}>Confirm disconnect</button>
          </div>
        </div>
      ) : (
        <button className="btn eng-disconnect" disabled={busy} onClick={() => ask(true)}>Disconnect</button>
      ))}
    </section>
  );
}

function RuleEditor({ panel, draft, change }) {
  const { data, busy, send } = panel;
  const { columns, rules = [] } = data;
  const { trigger, from, target } = draft;
  const [preview, previewed] = useState(null);
  const [notice, notify] = useState('');
  const fixedAction = fixed[trigger];
  const column = id => columns.find(c => c.id === id)?.name || 'Archived column';
  const choose = values => {
    previewed(null);
    notify('');
    change({ ...draft, ...values });
  };
  const byTrigger = key => rules.find(r => r.trigger === key);
  function edit(key) {
    const rule = byTrigger(key);
    choose({ trigger: key, from: rule?.from || '', target: rule?.target || '' });
  }
  async function submit(event) {
    event.preventDefault();
    const rule = { trigger };
    if (from) rule.from = from;
    if (!fixedAction) rule.target = target;
    if (!preview) {
      previewed(await send('preview', rule));
    } else {
      await send('rules', { ...rule, enabled: true, preview: preview.preview });
    }
  }
  const valid = (!from || columns.some(c => c.id === from)) &&
    (fixedAction || columns.some(c => c.id === target));
  return (
    <div className="eng-grid">
      <section className="eng-card">
        <h2>Set up a rule</h2>
        <p>Check what will happen before enabling a rule. A merge alone never confirms deployment.</p>
        <form onSubmit={submit}>
          <label>When
            <select id="rule-trigger" disabled={busy} value={trigger} onChange={e => edit(e.target.value)}>
              {Object.entries(triggers).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
          </label>
          <label>Only when the issue is in
            <select disabled={busy} value={from} onChange={e => choose({ from: e.target.value })}>
              <option value="">Any column</option>
              {columns.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          {fixedAction ? <p><strong>Then</strong> · {fixedAction}</p> : (
            <label>Move the issue to
              <select required disabled={busy} value={target} onChange={e => choose({ target: e.target.value })}>
                <option value="" disabled>Choose a column</option>
                {columns.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          )}
          {preview && <div className="eng-note" role="status">
            <strong>Preview</strong>
            <p>{preview.summary}</p>
            {byTrigger(trigger) && <p>This replaces the current rule for this trigger.</p>}
          </div>}
          <div className="eng-line">
            <button className="btn primary" disabled={busy || !valid}>
              {busy ? 'Checking…' : preview ? 'Enable rule' : 'Preview rule'}
            </button>
            {preview && <button className="btn" type="button" disabled={busy}
              onClick={() => previewed(null)}>Cancel</button>}
          </div>
        </form>
      </section>
      <section className="eng-card" aria-label="Project rules">
        <h2>Project rules</h2>
        {!rules.length && <p>Automation is off. No rules have been enabled.</p>}
        {rules.map(rule => (
          <div className="eng-row" key={rule.trigger}>
            <div className="eng-line">
              <h3>{triggers[rule.trigger]}</h3>
              <span className={'eng-badge' + (rule.enabled ? ' positive' : '')}>{rule.enabled ? 'On' : 'Off'}</span>
            </div>
            <p>{rule.from ? column(rule.from) : 'Any column'} → {fixed[rule.trigger] || column(rule.target)}</p>
            <div className="eng-line">
              <button className="btn" disabled={busy} onClick={() => {
                edit(rule.trigger);
                notify('Editing ' + triggers[rule.trigger]);
                document.getElementById('rule-trigger')?.focus();
              }}>Edit</button>
              {rule.enabled && <button className="btn" disabled={busy}
                onClick={() => send('disable', { trigger: rule.trigger })}>Disable</button>}
            </div>
          </div>
        ))}
        <span className="sr-only" role="status">{notice}</span>
      </section>
    </div>
  );
}

function ExecutionHistory({ panel }) {
  const { page, load, extra } = panel;
  return (
    <section className="eng-card" aria-label="Execution history">
      <h2>Execution history</h2>
      {!extra.total && <p>GitHub has not sent any events for this connection yet.</p>}
      {extra.items.map(entry => (
        <div className="eng-row" key={entry.delivery}>
          <div className="eng-line">
            <h3>{triggers[entry.kind] || entry.kind.replaceAll('_', ' ')}</h3>
            <span className={'eng-badge ' + entry.state}>{entry.state}</span>
            <small>{entry.attempts} {entry.attempts === 1 ? 'attempt' : 'attempts'}</small>
            <time dateTime={entry.createdAt}>{when(entry.createdAt)}</time>
          </div>
          {entry.message && <p>{entry.message}</p>}
          {entry.results?.map((r, i) => (
            <p key={i}><strong>{r.issueId}</strong> · {r.message || r.action}</p>
          ))}
        </div>
      ))}
      <Paging page={page} previous={panel.previous} view="history" load={load} next={page * extra.pageSize < extra.total ? page + 1 : null} />
    </section>
  );
}

export default function Engineering() {
  const { project } = useWorkspace();
  const [params] = useSearchParams();
  const panel = useEngineering(project._id, null, params.get('authorized') === '1');
  const { data, load, view, error, busy, failure } = panel;
  const [draft, change] = useState({ trigger: 'opened', from: '', target: '' });
  const history = view === 'history';
  return (
    <div className="engineering">
      <Link className="eng-back" to={pathFor(project)}><ArrowLeft size={15} />Board</Link>
      <header className="eng-line">
        <h1>GitHub</h1>
        <button className="btn" disabled={busy} onClick={() => load()}><RefreshCw size={14} />Refresh</button>
      </header>
      {error && <p role="alert">{error}</p>}
      {failure ? (
        <div className="eng-card">
          <p role="alert">{failure}</p>
          <button className="btn" onClick={() => load('', 1)}>Check connection</button>
        </div>
      ) : !data ? (
        <p role="status">Checking GitHub access…</p>
      ) : <Connection panel={panel} />}
      {data?.owner && data.connected && data.authorized && (
        <>
          <div className="eng-line eng-tabs">
            <button className="btn" aria-pressed={!history} disabled={busy} onClick={() => load('', 1)}>
              <Workflow size={15} />Automation
            </button>
            <button className="btn" aria-pressed={history} disabled={busy} onClick={() => load('history', 1)}>
              <History size={15} />Execution history
            </button>
          </div>
          {history ? <ExecutionHistory panel={panel} /> : <RuleEditor panel={panel} draft={draft} change={change} />}
        </>
      )}
    </div>
  );
}
