import { useLocation, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get } from '../utils/api';
import { useWorkspace, useDelayed } from './data';

const fields = ['status', 'priority', 'assignee', 'reviewer', 'type', 'due', 'blocked'];
export default function useBoardView(mine) {
  const { user, project } = useWorkspace();
  const [params, change] = useSearchParams();
  const { state } = useLocation();
  const id = mine ? null : project?._id;
  const scope = user._id + '/' + (id || 'mine');
  const savedId = id && params.get('saved');
  const views = useQuery({
    queryKey: ['views', id],
    enabled: !!id,
    queryFn: ({ signal }) => get('/projects/' + id + '/views', {}, signal),
    gcTime: 0,
    refetchOnMount: 'always',
  });
  const active = views.data?.views.find((v) => v._id === savedId);
  const defaults = { view: mine ? 'list' : 'board', sort: mine ? 'new' : 'manual' };
  // Keep unsaved free text in this tab's history state, never in a share link.
  // Saved views are resolved afresh by the current member's authorization.
  const privateFields = state?.board?.scope === scope ? state.board : {};
  const { q: savedSearch, sort: savedSort, ...savedFilters } = active?.query || {};
  const search = active ? savedSearch || '' : privateFields.search || '';
  const delayed = useDelayed(search.trim());
  const sort = savedSort || params.get('sort') || defaults.sort;
  const view = mine ? 'list' : active?.mode || (params.get('view') === 'list' ? 'list' : 'board');
  const filters = active
    ? savedFilters
    : Object.fromEntries(fields.filter((key) => params.has(key)).map((key) => [key, params.get(key)]));
  if (!active && privateFields.label) filters.label = privateFields.label;

  function update(patch, replace = false) {
    const next = { view, sort, filters, search, ...patch };
    const query = new URLSearchParams();
    if (next.view !== defaults.view) query.set('view', next.view);
    if (next.sort !== defaults.sort) query.set('sort', next.sort);
    for (const key of fields) if (next.filters[key]) query.set(key, next.filters[key]);
    const board = { scope, search: next.search, label: next.filters.label };
    change(query, { replace, state: { ...state, board } });
  }
  function drawer(issue) {
    const query = new URLSearchParams(params);
    query.delete('comment');
    if (issue) query.set('issue', issue);
    else query.delete('issue');
    change(query, { replace: !issue, state });
  }
  return {
    view, sort, search, q: active ? search.trim() : delayed, filters, views, active, drawer,
    pending: !!savedId && views.isPending,
    unavailable: !!savedId && !views.isPending && !active,
    show: (view) => update({ view }),
    type: (search) => update({ search }, true),
    set: (filters) => update({ filters }),
    order: (sort) => update({ sort }),
    reset: () => update({ filters: {}, search: '', sort: defaults.sort }),
    preset: (filters) => update({ filters, search: '', sort: 'manual' }),
    select: (saved) => change({ saved }),
  };
}
