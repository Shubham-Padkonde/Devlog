import { useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { useWorkspace } from '../hooks/data';
import { get, revoke } from '../utils/api';
import { issueLink, nameOf, when } from '../utils/handoff';
import { Modal, Failure, Skeleton } from './Kit';

function linesFor(project, data) {
  const completed = data.completed.map((issue) => ({
    id: issue._id,
    issue,
    group: 'Completed',
    text: issue.title,
  }));
  const reviews = data.reviews.map((review) => ({
    id: review._id,
    issue: review.issue,
    group: 'Open reviews',
    text:
      review.issue.title +
      ' — ' +
      nameOf(project, review.requester) +
      ' requested a review from ' +
      nameOf(project, review.reviewer),
  }));
  const blockers = data.blockers.map(({ issue, blocker }) => ({
    id: issue._id + '/' + blocker._id,
    issue,
    blocker,
    group: 'Blocked work',
    text: issue.title + ' is blocked by ' + blocker.issueId + ' ' + blocker.title +
      (blocker.assignee ? ' · ' + nameOf(project, blocker.assignee) : ''),
  }));
  return [...completed, ...reviews, ...blockers];
}

function Draft({ project, data, loading, failed, verify }) {
  const [edits, edit] = useState({});
  const [preview, show] = useState(false);
  const [checking, check] = useState(false);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const [notice, report] = useState('');
  const lines = linesFor(project, data);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const range = when(data.from) + ' – ' + when(data.to) + ' · ' + zone;
  const history = data.historyStartedAt
    ? 'History since ' + when(data.historyStartedAt)
    : 'History begins with the first recorded change.';
  const groups = Map.groupBy(lines, (line) => line.group);
  const content = [project.name, range, history];
  for (const [group, entries] of groups) {
    content.push('', group);
    for (const { issue, id, text, blocker } of entries) {
      content.push('• ' + issue.issueId + ' ' + (edits[id] ?? text), location.origin + issueLink(issue));
      if (blocker) content.push('Blocker ' + blocker.issueId + ' ' + location.origin + issueLink(blocker));
    }
  }
  async function copy() {
    check(true);
    report('');
    try {
      const current = await verify();
      if (!active.current) return;
      if (
        !current ||
        current.projectRevision !== data.projectRevision ||
        JSON.stringify(linesFor(project, current)) !== JSON.stringify(lines)
      ) {
        report('The project changed. Check the latest preview before copying.');
        return;
      }
      await navigator.clipboard.writeText(content.join('\n'));
      toast.success('Handoff copied');
    } catch {
      report('Copy unavailable. Check your connection and clipboard permissions.');
    } finally {
      check(false);
    }
  }
  if (!lines.length)
    return (
      <div>
        <p>No recorded completions in this period, open reviews or current blockers.</p>
        <small>{history}</small>
      </div>
    );
  return (
    <div className="handoff">
      {preview ? (
        <div className="handoff-preview">
          <h3>{project.name}</h3>
          <p>{range}</p>
          <small>{history}</small>
          {[...groups].map(([group, entries]) => (
            <section key={group}>
              <h3>{group}</h3>
              {entries.map(({ issue, id, text, blocker }) => (
                <p key={id}>
                  <a href={issueLink(issue)} target="_blank" rel="noreferrer">
                    {issue.issueId}
                  </a>{' '}
                  {edits[id] ?? text}
                  {blocker && (
                    <> · <a href={issueLink(blocker)} target="_blank" rel="noreferrer">
                      Open {blocker.issueId}
                    </a></>
                  )}
                </p>
              ))}
            </section>
          ))}
        </div>
      ) : (
        <>
          <div>
            <p>{range}</p>
            <small>{history}</small>
          </div>
          {lines.map(({ issue, id, text, group }) => (
            <label key={id}>
              {group} · {issue.issueId}
              <textarea
                rows="2"
                maxLength={1000}
                value={edits[id] ?? text}
                onChange={(e) => edit({ ...edits, [id]: e.target.value })}
              />
            </label>
          ))}
        </>
      )}
      {notice && <p role="alert">{notice}</p>}
      <div className="actions">
        {preview ? (
          <>
            <button className="btn" disabled={checking} onClick={() => show(false)}>
              Edit draft
            </button>
            <button className="btn primary" disabled={checking || loading || failed} onClick={copy}>
              {checking ? 'Checking…' : 'Copy handoff'}
            </button>
          </>
        ) : (
          <button
            className="btn primary"
            disabled={failed || lines.some((l) => !(edits[l.id] ?? l.text).trim())}
            onClick={() => show(true)}
          >
            Preview
          </button>
        )}
      </div>
    </div>
  );
}

export default function Handoff({ project, select, close }) {
  const { projects } = useWorkspace();
  const [hours, choose] = useState('24');
  const id = project._id;
  const query = useQuery({
    queryKey: ['handoff', id, hours],
    queryFn: async ({ signal }) => {
      try {
        return await get('/projects/' + id + '/handoff', { hours }, signal);
      } catch (e) {
        if ([403, 404].includes(e.response?.status)) revoke(id);
        throw e;
      }
    },
    gcTime: 0,
  });
  return (
    <Modal label="Prepare handoff" close={close}>
      <div className="handoff-options">
        <label>
          Project
          <select value={id} onChange={(e) => select(e.target.value)}>
            {projects.map((p) => (
              <option key={p._id} value={p._id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Completed in
          <select value={hours} onChange={(e) => choose(e.target.value)}>
            <option value="24">Last 24 hours</option>
            <option value="168">Last 7 days</option>
          </select>
        </label>
      </div>
      <small>
        Open reviews and blockers are current. Changing the project or period starts a new draft. Nothing is posted.
      </small>
      {query.isPending && <Skeleton />}
      {query.isError && <Failure message="Unable to refresh the handoff." retry={query.refetch} />}
      {query.data && (
        <Draft
          key={id + hours}
          project={project}
          data={query.data}
          failed={query.isError}
          loading={query.isFetching}
          verify={async () => (await query.refetch({ throwOnError: true })).data}
        />
      )}
    </Modal>
  );
}
