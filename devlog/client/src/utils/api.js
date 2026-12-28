import axios from 'axios';
import toast from 'react-hot-toast';
import { QueryClient } from '@tanstack/react-query';

export const cache = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 20000, refetchOnWindowFocus: 'always' } },
});
const revisions = new Map();
const workspace = {
  predicate: (q) =>
    ['dashboard', 'issues', 'detail', 'today', 'handoff', 'views', 'discovery', 'invitations', 'inbox'].includes(q.queryKey[0]),
};
export const api = axios.create({
  baseURL: '/api',
  withCredentials: true,
  timeout: 15000,
  headers: { 'X-DevLog': '1' },
});

// A random invalidation marker contains no identities, credentials or draft text.
export const sessionMarker = 'devlog:session';
export function sessionChanged() {
  localStorage.setItem(sessionMarker, crypto.randomUUID());
}

export function clearPrivateQueries() {
  revisions.clear();
  toast.remove();
  cache.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
}

api.interceptors.response.use(
  (r) => r,
  (error) => {
    if (error.response?.status === 401 && !error.config.url.startsWith('/auth/')) {
      cache.cancelQueries({ queryKey: ['session'] });
      clearPrivateQueries();
      cache.setQueryData(['session'], { user: null, expired: true });
    }
    return Promise.reject(error);
  }
);

export const message = (error) =>
  error?.response?.data?.message ||
  (!navigator.onLine ? 'Offline. Reconnect and try again.' : error.code === 'ECONNABORTED'
    ? 'The server took too long. Please retry.'
    : 'Could not connect. Please try again.');

export function updateInbox() {
  const filter = { queryKey: ['inbox'] };
  cache.cancelQueries(filter);
  cache.removeQueries({ ...filter, type: 'inactive' });
  return cache.invalidateQueries(filter);
}

export function refresh() {
  // Cancel initial loads too. An older HTTP response must not win after a newer event.
  cache.cancelQueries(workspace);
  cache.removeQueries({ ...workspace, type: 'inactive' });
  return cache.invalidateQueries(workspace);
}

function forgetProject(id) {
  toast.remove();
  cache.removeQueries({
    predicate: (q) =>
      ['issues', 'detail', 'comment', 'candidates', 'handoff', 'command'].includes(q.queryKey[0]) && q.queryKey[1] === id,
  });
  // Cross-project lists, mentions and extra pages can still reference the
  // former project. Drop all their results even if the refetch fails.
  cache.resetQueries({
    predicate: (q) =>
      ['today', 'views', 'discovery', 'invitations', 'inbox', 'continuation'].includes(q.queryKey[0]) ||
      (q.queryKey[0] === 'issues' && !q.queryKey[1]),
  });
}

export function revoke(id, revision) {
  if (revision < revisions.get(id)) return;
  if (revision != null) revisions.set(id, revision);
  cache.cancelQueries(workspace);
  forgetProject(id);
  cache.setQueryData(
    ['dashboard'],
    (data) => data && { mine: 0, projects: data.projects.filter((p) => p._id !== id) }
  );
  refresh();
}

export function changed({ project, revision }) {
  const known = revisions.get(project) ?? -1;
  if (revision <= known) return;
  revisions.set(project, revision);
  // Every notice is an invalidation, never a patch. A gap also discards old page cursors.
  if (revision > known + 1) cache.resetQueries({ queryKey: ['issues', project] });
  refresh();
}

export async function get(url, params, signal) {
  const privateSearch = (params?.q || params?.label) && /^\/issues(\/(mine|board))?$/.test(url);
  const { data } = privateSearch
    ? await api.post(url.replace('/issues', '/issues/query'), params, {signal})
    : await api.get(url, { params, signal });
  signal?.throwIfAborted();
  const roster = url === '/dashboard' && data.projects;
  const versions =
    (roster ? roster.map((p) => [p._id, p.revision]) : null) ??
    (data.projectRevision != null
      ? [[data.project, data.projectRevision]]
      : Object.entries(data.revisions || {}));
  for (const [id, revision] of versions) {
    if (revision < revisions.get(id)) throw Error('Outdated response');
  }
  if (roster) {
    const previous = cache.getQueryData(['dashboard'])?.projects || [];
    for (const p of previous) if (!roster.some((next) => next._id === p._id)) forgetProject(p._id);
  }
  for (const [id, revision] of versions) revisions.set(id, revision);
  return data;
}

// Live is a property of the current views, not just a transport handshake.
export function synchronized() {
  const queries = cache.getQueryCache().findAll({ ...workspace, type: 'active' });
  const projects = cache.getQueryData(['dashboard'])?.projects;
  if (!projects || !queries.some((q) => q.queryKey[0] === 'dashboard')) return false;
  if (projects.some((p) => p.revision < revisions.get(p._id))) return false;
  return queries.every(({ state, queryKey }) => {
    if (state.status !== 'success' || state.fetchStatus !== 'idle' || state.isInvalidated) return false;
    const data = state.data;
    if (queryKey[0] === 'today') {
      return (
        projects.length === Object.keys(data.revisions).length &&
        projects.every((p) => data.revisions[p._id] === p.revision)
      );
    }
    // A single planning, report or release snapshot shares the board's
    // invalidation scope but does not have infinite-query pages.
    if (queryKey[0] === 'detail' || queryKey[0] === 'handoff' ||
      (queryKey[0] === 'issues' && data.projectRevision != null))
      return data.projectRevision === revisions.get(data.project);
    if (queryKey[0] === 'issues') {
      const loaded = data.pages[0]?.revisions;
      return (
        !!loaded &&
        (queryKey[1] || Object.keys(loaded).length === projects.length) &&
        Object.entries(loaded).every(([id, revision]) => revision === revisions.get(id))
      );
    }
    return true;
  });
}

// Coalesce duplicate clicks and retain the key if the server reply is lost.
export function requestKey() {
  let previous, key, pending;
  return (method, url, data) => {
    const value = JSON.stringify([method, url, data]);
    if (pending) return previous === value ? pending : Promise.reject(Error('Another change is saving'));
    if (previous !== value) {
      previous = value;
      key = crypto.randomUUID();
    }
    const user = cache.getQueryData(['session'])?.user;
    pending = api({ method, url, data, headers: { 'Idempotency-Key': key } })
      .then((response) => {
        if (user?._id !== cache.getQueryData(['session'])?.user?._id) throw Error('Session changed');
        previous = null;
        refresh();
        return response.data;
      })
      .catch((error) => {
        if ([403, 404, 409].includes(error.response?.status)) refresh();
        throw error;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  };
}

export async function session({ signal }) {
  try {
    const current = await get('/auth/me', {}, signal);
    const previous = cache.getQueryData(['session'])?.user;
    if (previous && current.user._id !== previous._id) clearPrivateQueries();
    return current;
  } catch (error) {
    if (error.response?.status !== 401) throw error;
    const expired = !!cache.getQueryData(['session'])?.user;
    clearPrivateQueries();
    const demo = import.meta.env.MODE === 'demo' && error.response.headers['x-devlog-demo'] === '1';
    if (demo && !sessionStorage.getItem('signedOut')) {
      const { data } = await api.post('/demo', {}, { signal });
      return { ...data, demo };
    }
    return { user: null, demo, expired };
  }
}
