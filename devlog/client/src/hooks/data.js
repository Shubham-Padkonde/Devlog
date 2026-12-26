import { createContext, useContext, useEffect, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { io } from 'socket.io-client';
import { get, cache, refresh } from '../utils/api';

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

export function useLive() {
  const [live, setLive] = useState(false);
  useEffect(() => {
    const socket = io({ transports: ['websocket'], withCredentials: true });
    let timer;
    const invalidate = () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 100);
    };
    socket.on('connect', () => {
      setLive(true);
      invalidate();
    });
    socket.on('disconnect', (reason) => {
      setLive(false);
      if (reason === 'io server disconnect') cache.invalidateQueries({ queryKey: ['session'] });
    });
    socket.on('changed', invalidate);
    socket.on('revoked', () => {
      cache.removeQueries({ predicate: (q) => ['detail', 'issues', 'candidates'].includes(q.queryKey[0]) });
      refresh();
    });
    return () => {
      clearTimeout(timer);
      socket.disconnect();
    };
  }, []);
  return live;
}
export function useIssues(projectId, filters) {
  const { live } = useWorkspace();
  return useInfiniteQuery({
    queryKey: ['issues', projectId, filters],
    queryFn: ({ pageParam, signal }) =>
      get(projectId ? '/issues' : '/issues/mine', { projectId, ...filters, cursor: pageParam }, signal),
    initialPageParam: undefined,
    getNextPageParam: (page) => page.next || undefined,
    refetchInterval: live ? false : 30000,
  });
}
