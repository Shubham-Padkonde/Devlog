import { useCallback, useEffect, useRef, useState } from 'react';
import { api, message } from '../utils/api';

// Repository data is per-user, independent of the shared issue and project.
// Keep a single live snapshot in the mounted panel. Discard it on access
// checks, backgrounding and errors. Never put it in the workspace cache.
export default function useEngineering(project, issue, picker = false) {
  const base = '/projects/' + project + '/engineering';
  const read = useRef(null);
  const write = useRef(null);
  const [snapshot, show] = useState({});
  const [action, wait] = useState('');
  const [error, report] = useState('');
  const section = useRef(picker ? 'repositories' : '');
  const page = useRef(1);
  const cursors = useRef([]);

  const load = useCallback(async (view = section.current, number = page.current) => {
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    const { signal } = controller;
    show({});
    if (document.hidden) return;
    if (!navigator.onLine) return show({ failure: 'Reconnect to check GitHub access.' });
    try {
      const url = issue ? base + '/issues/' + issue : base;
      const { data } = await api.get(url, { signal });
      signal.throwIfAborted();
      const allowed = data.configured && data.owner && !issue &&
        ((view === 'repositories' && !data.connected) ||
         (view === 'history' && data.connected && data.authorized));
      section.current = allowed ? view : '';
      page.current = allowed ? number : 1;
      if (allowed) {
        const response = await api.get(base + '/' + view, { params: { page: number }, signal });
        signal.throwIfAborted();
        // GitHub installation boundaries can skip cursor values. Only
        // revisit a cursor that the provider actually returned.
        let index = number, previous = number - 1;
        if (view === 'repositories') {
          const found = cursors.current.indexOf(number);
          if (found < 0) cursors.current.push(number);
          else cursors.current.length = found + 1;
          index = cursors.current.length;
          previous = cursors.current.at(-2);
        }
        show({ data, view, page: index, previous, extra: response.data });
      } else show({ data });
    } catch (err) {
      if (!signal.aborted) {
        if (view === 'repositories') section.current = '';
        show({ failure: message(err) });
      }
    }
  }, [base, issue]);

  useEffect(() => {
    const update = () => load();
    function notice(event) {
      if (!event.detail || event.detail === project) update();
    }
    update();
    window.addEventListener('devlog:engineering', notice);
    const events = ['online', 'offline', 'focus', 'pageshow', 'pagehide'];
    events.forEach(event => window.addEventListener(event, update));
    document.addEventListener('visibilitychange', update);
    return () => {
      read.current?.abort();
      write.current?.abort();
      window.removeEventListener('devlog:engineering', notice);
      events.forEach(event => window.removeEventListener(event, update));
      document.removeEventListener('visibilitychange', update);
    };
  }, [load, project]);

  useEffect(() => {
    if (!snapshot.data?.configured || !(snapshot.data.connected || snapshot.extra)) return;
    // A provider grant can expire without a socket notice.
    const timer = setTimeout(() => load(), 60000);
    return () => clearTimeout(timer);
  }, [snapshot, load]);

  async function send(action, body = {}) {
    if (write.current) return;
    const controller = new AbortController();
    write.current = controller;
    const { signal } = controller;
    const version = read.current;
    report('');
    wait(action);
    try {
      const path = (issue ? '/issues/' + issue : '') + '/' + action;
      const { data } = await api.post(base + path, body, {
        signal, headers: { 'Idempotency-Key': crypto.randomUUID() },
      });
      signal.throwIfAborted();
      if (action === 'preview') {
        if (read.current === version) return data;
        report('GitHub access changed. Preview the rule again.');
      } else if (action === 'authorize') {
        window.location.assign(data.url);
      } else {
        await load('', 1);
        return data;
      }
    } catch (err) {
      if (signal.aborted) return;
      report(message(err));
      await load();
    } finally {
      if (!signal.aborted) {
        write.current = null;
        wait('');
      }
    }
  }
  return { ...snapshot, busy: !!action, action, error, send, load };
}
