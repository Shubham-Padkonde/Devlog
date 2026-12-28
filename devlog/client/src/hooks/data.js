import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { io } from 'socket.io-client';
import { get, cache, refresh, synchronized, changed, revoke, updateInbox, sessionMarker, clearPrivateQueries } from '../utils/api';

export const Workspace = createContext(null);
export const useWorkspace = () => useContext(Workspace);
export function useDelayed(value) {
  const [result, set] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => set(value), 230);
    return () => clearTimeout(timer);
  }, [value]);
  return result;
}

const subscribe = (notify) => cache.getQueryCache().subscribe(notify);
export function useLive() {
  const synced = useSyncExternalStore(subscribe, synchronized);
  const [state, setState] = useState(navigator.onLine ? 'Connecting' : 'Offline');
  useEffect(() => {
    const socket = io({ transports: ['websocket'], withCredentials: true });
    let degraded = false;
    let last = 0;
    const offline = () => setState('Offline');
    const reconnect = () => setState(navigator.onLine ? 'Reconnecting' : 'Offline');
    function sync() {
      if (!navigator.onLine) return offline();
      if (socket.connected && !degraded) setState('Syncing');
      else reconnect();
      last = Date.now();
      refresh();
    }
    function online() {
      socket.connect();
      sync();
    }
    socket.on('connect', () => {
      degraded = false;
      sync();
    });
    socket.on('connect_error', reconnect);
    socket.on('disconnect', (reason) => {
      reconnect();
      if (reason === 'io server disconnect') cache.invalidateQueries({ queryKey: ['session'] });
    });
    socket.on('degraded', () => {
      degraded = true;
      reconnect();
    });
    socket.on('resync', () => {
      degraded = false;
      sync();
    });
    socket.on('inbox', updateInbox);
    socket.on('invitations', () => {
      cache.invalidateQueries({ queryKey: ['invitations'] });
      updateInbox();
    });
    socket.on('changed', changed);
    socket.on('revoked', revoke);
    // The notification carries a project ID only. Reauthorize each open
    // panel independently, outside the persistent workspace query cache.
    const recheck = project => window.dispatchEvent(new CustomEvent('devlog:engineering', { detail: project }));
    socket.on('engineering', ({ project }) => recheck(project));
    socket.on('revoked', project => recheck(project));
    socket.on('connect', () => recheck());
    socket.on('disconnect', () => recheck());
    socket.on('resync', () => recheck());
    socket.on('seen', () => cache.invalidateQueries({ queryKey: ['today'] }));
    function onAccount(event) {
      // Session cookies are shared across tabs. Remove the previous account's
      // data before checking who is now signed in, even if the network fails.
      if (event.key === sessionMarker) {
        clearPrivateQueries();
        cache.resetQueries({ queryKey: ['session'] });
      }
    }
    window.addEventListener('storage', onAccount);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    // Retry a failed snapshot promptly. Periodically reconcile even a quiet
    // socket, since a final notification may have been lost during failover.
    const timer = setInterval(() => {
      if (!navigator.onLine || cache.isFetching()) return;
      if (!socket.active && !socket.connected) socket.connect();
      const healthy = socket.connected && !degraded && synchronized();
      if (Date.now() - last >= (healthy ? 30000 : 4000)) sync();
    }, 1000);
    return () => {
      clearInterval(timer);
      window.removeEventListener('storage', onAccount);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, []);
  return state === 'Syncing' && synced ? 'Live' : state;
}
export function useIssues(projectId, filters, board = false, enabled = true) {
  return useInfiniteQuery({
    queryKey: ['issues', projectId, filters, board],
    enabled,
    queryFn: async ({ pageParam, signal }) => {
      try {
        return await get(
          board ? '/issues/board' : projectId ? '/issues' : '/issues/mine',
          { projectId, ...filters, cursor: pageParam },
          signal
        );
      } catch (error) {
        if (projectId && error.response?.status === 404) revoke(projectId);
        throw error;
      }
    },
    initialPageParam: undefined,
    getNextPageParam: (page) => page.next || undefined,
    refetchOnMount: 'always',
    gcTime: 0,
  });
}
