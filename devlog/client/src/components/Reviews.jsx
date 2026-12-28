import { canEdit } from '../utils/config';
import { useState } from 'react';
import { useWorkspace } from '../hooks/data';
import useContinuation from '../hooks/useContinuation';
import { nameOf, when } from '../utils/handoff';
import './reviews.css';

export default function Reviews({ issue, busy, save }) {
  const { user, project } = useWorkspace();
  const [selected, select] = useState('');
  const pages = useContinuation('/issues/' + issue._id, issue, 'reviews', 'reviewNext', 'reviewCursor');
  const open = pages.items.filter((r) => r.status === 'open');
  const closed = pages.items.filter((r) => r.status !== 'open');
  const pending = new Set(issue.openReviewers ?? open.map((r) => r.reviewer));
  const closedTotal = (issue.reviewTotal ?? pages.items.length) - pending.size;
  const eligible = project.members.filter(
    (m) => canEdit(project, m) && m._id !== user._id && !pending.has(m._id)
  );
  const reviewer = eligible.find((m) => m._id === selected)?._id || '';
  const url = '/issues/' + issue._id + '/reviews';
  const expectedVersion = issue.__v;
  const contentVersion = issue.contentVersion ?? issue.__v;
  const person = (id) => nameOf(project, id);
  function respond(round, action) {
    save('post', url + '/' + round._id, { action, expectedVersion });
  }
  function result(round) {
    const { status, reviewedVersion, updatedAt } = round;
    return (
      <div key={round._id} className="review-line">
        <p>
          {status === 'cancelled'
            ? 'Review cancelled for ' + person(round.reviewer)
            : person(round.reviewer) +
              (status === 'approved' ? ' approved' : ' requested changes') +
              ' on version ' +
              (reviewedVersion + 1)}
        </p>
        <small>
          {when(updatedAt)}
          {reviewedVersion != null &&
            contentVersion !== reviewedVersion &&
            ' · Issue changed since this review'}
        </small>
      </div>
    );
  }
  const more = pages.more && (
    <button className="btn" disabled={busy || pages.loading} onClick={pages.load}>
      {pages.loading ? 'Loading…' : pages.failed ? 'Retry loading reviews' : 'Load more reviews'}
    </button>
  );
  return (
    <section className="reviews" aria-label="DevLog reviews">
      <h2 className="issue-heading">DevLog reviews</h2>
      {open.map((r) => (
        <div key={r._id} className="review-line">
          <p>
            {person(r.requester)} requested{' '}
            {r.reviewer === user._id ? 'your review' : 'a review from ' + person(r.reviewer)}.
          </p>
          <small>
            {when(r.createdAt)} · Requested on version {r.requestedVersion + 1}
          </small>
          {r.requestedVersion !== contentVersion && (
            <p>The issue changed. Check version {contentVersion + 1} before responding.</p>
          )}
          {r.reviewer === user._id && (
            <div className="review-actions">
              <button className="btn primary" disabled={busy} onClick={() => respond(r, 'approve')}>
                Approve version {contentVersion + 1}
              </button>
              <button className="btn" disabled={busy} onClick={() => respond(r, 'changes')}>
                Request changes
              </button>
            </div>
          )}
          {r.requester === user._id && (
            <button className="btn" disabled={busy} onClick={() => respond(r, 'cancel')}>
              Cancel request
            </button>
          )}
        </div>
      ))}
      {pages.more && (
        <small aria-live="polite">
          Showing {pages.items.length} of {issue.reviewTotal} reviews · {pending.size} open
        </small>
      )}
      {closed.length === 0 && more}
      {closed.length > 0 && result(closed[0])}
      {closed.length > 0 && closedTotal > 1 && (
        <details>
          <summary>Earlier reviews ({closedTotal - 1})</summary>
          {closed.slice(1).map(result)}
          {more}
        </details>
      )}
      {canEdit(project, user) &&
        (eligible.length > 0 ? (
          <div className="review-actions">
            <select
              aria-label="Reviewer"
              disabled={busy}
              value={reviewer}
              onChange={(e) => select(e.target.value)}
            >
              <option value="">Choose a reviewer</option>
              {eligible.map((m) => (
                <option key={m._id} value={m._id}>
                  {m.name}
                </option>
              ))}
            </select>
            <button
              className="btn"
              disabled={busy || !reviewer}
              onClick={() => save('post', url, { reviewer, expectedVersion }, () => select(''))}
            >
              Request review
            </button>
          </div>
        ) : (
          !open.length && <small>A review needs another project member.</small>
        ))}
    </section>
  );
}
