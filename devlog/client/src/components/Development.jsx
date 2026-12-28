import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronRight, ExternalLink, GitBranch, GitMerge, GitPullRequest, RefreshCw, TriangleAlert } from 'lucide-react';
import useEngineering from '../hooks/useEngineering';
import { when } from '../utils/handoff';
import '../pages/engineering.css';

const states = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' };
const reviews = {
  pending: 'Review pending', approved: 'Approved', changes_requested: 'Changes requested', commented: 'Commented',
};
const checks = { pending: 'CI pending', success: 'CI passed', failure: 'CI failed', unknown: 'CI unknown' };

function Pull({ pull, repository, editable, panel }) {
  const { number, title, author, state, review, ci, branch, warning, deployed, environment } = pull;
  const Icon = state === 'merged' ? GitMerge : GitPullRequest;
  const target = 'https://github.com/' + repository.fullName.split('/').map(encodeURIComponent).join('/') + '/pull/' + number;
  return (
    <article className="eng-pull" aria-label={'Pull request ' + number}>
      <div className="eng-line">
        <span className={'eng-badge ' + state}><Icon size={14} />{states[state]}</span>
        <span>by <strong>{author}</strong></span>
        {editable && (
          <button className="eng-unlink" disabled={panel.busy} aria-label={'Unlink pull request ' + number}
            onClick={() => panel.send('unlink', { number })}>Unlink</button>
        )}
      </div>
      <a href={target} target="_blank" rel="noopener noreferrer" className="eng-link">
        #{number} {title} <ExternalLink size={13} />
      </a>
      {branch && <div className="eng-branch"><GitBranch size={14} /><bdi>{branch}</bdi></div>}
      <div className="eng-line">
        <span className={'eng-badge ' + review}>{reviews[review] || 'Review unknown'}</span>
        <span className={'eng-badge ' + ci}>{checks[ci] || 'CI unknown'}</span>
        {deployed
          ? <span className="eng-badge positive"><Check size={13} />Deployed{environment && ' · ' + environment}</span>
          : <span className="eng-badge">Deployment unverified</span>}
      </div>
      {pull.headPending ? (
        <p role="status">Head verification pending. Ask the project owner to sync in GitHub settings.</p>
      ) : (
        <small>
          {pull.stale && <strong>Data may be stale. </strong>}
          {pull.syncedAt
            ? <>Last successful sync <time dateTime={pull.syncedAt}>{when(pull.syncedAt)}</time></>
            : 'Webhook activity only. No full sync yet.'}
        </small>
      )}
      {(pull.checks.length > 0 || pull.reviews.length > 0 || pull.more) && (
        <details>
          <summary>Checks and reviews</summary>
          {pull.checks.map((check, i) => (
            <div className="eng-row" key={check.name + i}>
              <bdi>{check.name.replace(/^(run:\d+:|status:)/, '')}</bdi> · {checks[check.state]}
            </div>
          ))}
          {pull.reviews.map(review => (
            <div className="eng-row" key={review.name}>
              <bdi>{review.name}</bdi> · {reviews[review.state]}
            </div>
          ))}
          {pull.more && <p>Open the pull request on GitHub for the full list.</p>}
        </details>
      )}
      {warning && <p className="eng-warning"><TriangleAlert size={15} />Check failed. Review CI before delivery.</p>}
    </article>
  );
}

function LinkedWork({ panel, viewer, number, input }) {
  const { data, send, busy } = panel;
  const editable = !viewer && data.canEdit;
  return (
    <>
      <strong>{data.repository.fullName}</strong>
      {editable && (
        <form className="eng-line" onSubmit={async e => {
          e.preventDefault();
          if (await send('link', { number: Number(number) })) input('');
        }}>
          <label>Pull request number
            <input type="text" required pattern="[1-9][0-9]*" inputMode="numeric" maxLength={10}
              autoComplete="off" placeholder="e.g. 42" value={number}
              disabled={busy} onChange={e => input(e.target.value)} />
          </label>
          <button className="btn" disabled={busy || !number}>{busy ? 'Saving…' : 'Link pull request'}</button>
        </form>
      )}
      {!data.pulls.length && <p>No pull requests linked yet.</p>}
      {data.pulls.map(pull => (
        <Pull key={pull.number} pull={pull} repository={data.repository} editable={editable} panel={panel} />
      ))}
      {data.activity.length > 0 && (
        <details>
          <summary>Recent activity ({data.activity.length})</summary>
          {data.activity.map((item, i) => (
            <div className="eng-row" key={i}>
              <strong>{item.message || item.kind.replaceAll('_', ' ')}</strong>
              <small>{[item.number && '#' + item.number, item.branch, item.sha?.slice(0, 8),
                when(item.at)].filter(Boolean).join(' · ')}</small>
            </div>
          ))}
        </details>
      )}
    </>
  );
}

export default function Development({ project, issue, viewer }) {
  const panel = useEngineering(project._id, issue._id);
  const { data, error, failure, busy, load } = panel;
  const [number, input] = useState('');
  return (
    <section className="eng-development" aria-label="Development">
      <div className="eng-line">
        <Link className="eng-link" to={'/projects/' + project._id + '/engineering'}>
          GitHub settings <ChevronRight size={14} />
        </Link>
        <button aria-label="Refresh development" className="icon-btn" disabled={busy}
          onClick={() => load()}><RefreshCw /></button>
      </div>
      {error && <p role="alert">{error}</p>}
      {failure ? <p role="alert">{failure}</p> : !data ? (
        <p role="status">Checking GitHub access…</p>
      ) : !data.configured ? (
        <p>GitHub is optional. This DevLog server does not have a GitHub App configured.</p>
      ) : !data.connected ? (
        <p>No repository connected. The project owner can connect one in GitHub settings.</p>
      ) : !data.authorized ? (
        <p role="status">{data.error || 'Authorize your account in GitHub settings to see development activity.'}</p>
      ) : <LinkedWork {...{ panel, viewer, number, input }} />}
    </section>
  );
}
