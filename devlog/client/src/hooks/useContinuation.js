import { useInfiniteQuery } from '@tanstack/react-query';
import { get, refresh } from '../utils/api';

// The signed first cursor changes with the viewer, scope or any project
// revision. Old pages then disappear without mixing two snapshots.
export default function useContinuation(url, first, rows, next, param) {
  const cursor = first?.[next];
  const query = useInfiniteQuery({
    queryKey: ['continuation', url, cursor],
    enabled: false,
    gcTime: 0,
    initialPageParam: cursor,
    getNextPageParam: (page) => page[next] || undefined,
    queryFn: async ({ signal, pageParam }) => {
      try {
        return await get(url, { [param]: pageParam }, signal);
      } catch (error) {
        if (!signal.aborted && [400, 403, 404, 409].includes(error.response?.status)) refresh();
        throw error;
      }
    },
  });
  return {
    items: [...(first?.[rows] || []), ...(query.data?.pages.flatMap((page) => page[rows]) || [])],
    more: !!cursor && (!query.data || query.hasNextPage),
    loading: query.isFetching,
    failed: query.isError,
    load: () => query.fetchNextPage({ cancelRefetch: false }),
  };
}
