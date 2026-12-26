import axios from 'axios';
import { QueryClient } from '@tanstack/react-query';

export const cache = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 20000, refetchOnWindowFocus: 'always' } },
});

export const api = axios.create({
  baseURL: '/api',
  withCredentials: true,
  timeout: 15000,
  headers: { 'X-DevLog': '1' },
});
api.interceptors.response.use(
  (r) => r,
  (error) => {
    if (error.response?.status === 401 && !error.config.url.startsWith('/auth/')) {
      clearPrivateQueries();
      cache.setQueryData(['session'], { user: null });
    }
    return Promise.reject(error);
  }
);

export const get = async (url, params, signal) => (await api.get(url, { params, signal })).data;
export const message = (error) =>
  error?.response?.data?.message ||
  (error.code === 'ECONNABORTED'
    ? 'The server took too long. Please retry.'
    : 'Could not connect. Please try again.');

export function refresh() {
  return cache.invalidateQueries({ predicate: (q) => !['session', 'candidates'].includes(q.queryKey[0]) });
}

// Retain a key after a network error. A retry of the same draft cannot create two records.
export function requestKey() {
  let previous, key;
  return async (method, url, data) => {
    const value = JSON.stringify([method, url, data]);
    if (previous !== value) {
      previous = value;
      key = crypto.randomUUID();
    }
    const response = await api({ method, url, data, headers: { 'Idempotency-Key': key } });
    previous = null;
    refresh();
    return response.data;
  };
}

function clearPrivateQueries() {
  cache.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
}

export async function session() {
  try {
    const current = await get('/auth/me');
    const previous = cache.getQueryData(['session'])?.user;
    if (previous && current.user._id !== previous._id) clearPrivateQueries();
    return current;
  } catch (error) {
    if (error.response?.status !== 401) throw error;
    clearPrivateQueries();
    const demo = error.response.headers['x-devlog-demo'] === '1';
    if (demo && !sessionStorage.getItem('signedOut')) {
      const { data } = await api.post('/demo');
      return { ...data, demo };
    }
    return { user: null, demo };
  }
}
