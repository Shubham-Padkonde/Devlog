import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useWorkspace } from './data';
import useContinuation from './useContinuation';
import { get } from '../utils/api';

// The authenticated shell owns this list. There is no durable history of
// private titles or URLs and unsuccessful or stale detail reads never enter it.
export function useRecentIssue(issue, authorized) {
  const { user, recentIssues: recentIssuesRef } = useWorkspace();
  const id = issue?._id;
  const project = issue?.project;
  useEffect(() => {
    if (!authorized || !id) return;
    const viewer = user._id;
    recentIssuesRef.current = [{ viewer, issue: id, project },
      ...recentIssuesRef.current.filter(row => row.viewer === viewer && row.issue !== id)].slice(0, 6);
  }, [authorized, id, project, recentIssuesRef, user._id]);
}

function useFirstPage(queryKey, url, params) {
  return useQuery({
    queryKey,
    queryFn: ({ signal }) => get(url, params?.() ?? {}, signal),
    refetchOnMount: 'always',
    gcTime: 0,
  });
}

export default function useToday() {
  const { user, projects, returnToTodayRef, recentIssues } = useWorkspace();
  const { key } = useLocation();
  const [params, setParams] = useSearchParams();
  const filters = {};
  if (Object.hasOwn(focusOptions, params.get('focus'))) filters.focus = params.get('focus');
  if (projects.some(p => p._id === params.get('project'))) filters.project = params.get('project');
  function filter(name, value) {
    const next = { ...filters, [name]: value };
    if (!value) delete next[name];
    setParams(next, { replace: true });
  }
  const container = useRef(null);
  const returning = useRef(null);
  const today = useFirstPage(['today', 'waiting', filters], '/today', () => {
    const recent = recentIssues.current.filter(r => r.viewer === user._id).map(r => r.issue).join(',');
    return recent ? { ...filters, recent } : filters;
  });
  const queue = useContinuation('/today', today.data, 'waiting', 'waitingNext', 'cursor', filters);
  const inbox = useFirstPage(['today', 'mentions'], '/issues/mentions');
  const mentions = useContinuation('/issues/mentions', inbox.data, 'items', 'next', 'cursor');

  // Keep only opaque identities and layout in this signed-in shell. Neither
  // private text nor previously authorized pages or cursors enter history.
  function rememberPosition(event) {
    const link = event.target.closest('a[data-source]');
    if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    returnToTodayRef.current = {
      key,
      user: user._id,
      project: link.closest('[data-project]').dataset.project,
      stream: link.closest('[data-stream]').dataset.stream,
      source: link.dataset.source,
      waiting: queue.pageCount,
      mentions: mentions.pageCount,
      top: link.getBoundingClientRect().top,
    };
  }

  useLayoutEffect(() => {
    const saved = returnToTodayRef.current;
    returnToTodayRef.current = null;
    if (saved?.key === key && saved.user === user._id) returning.current = saved;
  }, [key, user._id, returnToTodayRef]);

  useLayoutEffect(() => {
    const saved = returning.current;
    const root = container.current;
    if (!saved || !root || !today.data) return;
    // A fresh user action while the lists were loading takes priority.
    if (saved.key !== key || saved.user !== user._id || document.activeElement !== document.body) {
      returning.current = null;
      return;
    }
    const permitted = projects.some((p) => p._id === saved.project) &&
      Object.hasOwn(today.data.revisions, saved.project);
    if (!permitted) {
      returning.current = null;
      root.focus({ preventScroll: true });
      window.scrollTo(0, 0);
      return;
    }
    if (today.isFetching || inbox.isFetching || queue.loading || mentions.loading) return;
    const section = root.querySelector('[data-stream="' + saved.stream + '"]');
    const source = section?.querySelector('a[data-source="' + saved.source + '"]');
    // Rebuild from the current signed cursors. A new item can push the last
    // visible row over the next boundary. Look one page beyond the old depth
    // in that case, without scanning an entire queue for a resolved item.
    for (const [stream, pages] of [['waiting', queue], ['mentions', mentions]]) {
      const extra = !source && saved.stream === stream ? 1 : 0;
      if (pages.more && !pages.failed && pages.pageCount < saved[stream] + extra) {
        pages.load();
        return;
      }
    }
    returning.current = null;
    if (source) {
      source.focus({ preventScroll: true });
      window.scrollBy(0, source.getBoundingClientRect().top - saved.top);
    } else {
      // Never focus an unrelated issue just because it occupies the old slot.
      const fallback = section?.querySelector('h2') || root;
      fallback.focus({ preventScroll: true });
      fallback.scrollIntoView({ block: fallback === root ? 'start' : 'center' });
    }
  });
  return { today, queue, inbox, mentions, container, rememberPosition, filters, filter };
}

export const focusOptions = {
  attention: 'Needs attention', assigned: 'Assigned to me', reviews: 'Review requests',
  overdue: 'Overdue', upcoming: 'Due in 7 days', blocked: 'Blocked', sprint: 'In active sprints',
};
