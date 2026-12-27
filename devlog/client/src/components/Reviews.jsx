import { useState } from 'react';
import { useWorkspace } from '../hooks/data';
import { nameOf, when } from '../utils/handoff';
import './reviews.css';

export default function Reviews({ issue, busy, save }) {
  const { user, project } = useWorkspace();
  const [selected, select] = useState('');
  const open = issue.reviews.filter((r) => r.status === 'open');
  const closed = issue.reviews.filter((r) => r.status !== 'open');
  const eligible = project.members.filter(
    (m) => m._id !== user._id && !open.some((r) => r.reviewer === m._id)
  );
  const reviewer = eligible.find((m) => m._id === selected)?._id || '';
  const url = '/issues/' + issue._id + '/reviews';
  const expectedVersion = issue.__v;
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
            expectedVersion !== reviewedVersion &&
            ' · Issue changed since this review'}
        </small>
      </div>
    );
  }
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
          {r.requestedVersion !== expectedVersion && (
            <p>The issue changed. Check version {expectedVersion + 1} before responding.</p>
          )}
          {r.reviewer === user._id && (
            <div className="review-actions">
              <button className="btn primary" disabled={busy} onClick={() => respond(r, 'approve')}>
                Approve version {expectedVersion + 1}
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
      {closed.length > 0 && result(closed[0])}
      {closed.length > 1 && (
        <details>
          <summary>Earlier reviews ({closed.length - 1})</summary>
          {closed.slice(1).map(result)}
        </details>
      )}
      {eligible.length > 0 ? (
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
      )}
    </section>
  );
}
