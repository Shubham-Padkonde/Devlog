import { useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

// A second submit can arrive before React paints disabled controls. Only the
// mounted form that began this save may consume its reply.
export function useDraftSave(closeOnNavigate) {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const { key } = useLocation();
  const [openedAt] = useState(key);

  // Shell dialogs outlive route changes. Browser Back dismisses the old form,
  // while leaving the HTTP request free to finish and refresh the cache.
  useLayoutEffect(() => {
    if (key !== openedAt) closeOnNavigate?.();
  }, [key, openedAt, closeOnNavigate]);
  useLayoutEffect(() => () => {
    pending.current = false;
  }, []);

  async function save(request, done, fail) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const result = await request();
      if (pending.current) done?.(result);
    } catch (error) {
      if (pending.current) fail(error);
    } finally {
      if (pending.current) {
        pending.current = false;
        setBusy(false);
      }
    }
  }
  return [busy, save];
}

// Keep a snapshot for each field from the moment it became dirty. Untouched
// fields always follow the latest server snapshot, including after a reconnect.
export function useDraft(server) {
  const [changes, setChanges] = useState({});
  const values = { ...server };
  const patch = {};
  const conflicts = [];
  for (const [name, { original, value }] of Object.entries(changes)) {
    if (value === server[name]) continue;
    values[name] = patch[name] = value;
    if (original !== server[name]) conflicts.push(name);
  }
  function change(name, value) {
    const next = { ...changes };
    if (server[name] === value) delete next[name];
    else next[name] = { original: changes[name] ? changes[name].original : server[name], value };
    setChanges(next);
  }
  function resolve(name, keep) {
    const next = { ...changes };
    if (keep) next[name] = { ...changes[name], original: server[name] };
    else delete next[name];
    setChanges(next);
  }
  return {
    server,
    values,
    patch,
    change,
    conflicts,
    resolve,
    canSave: Object.keys(patch).length > 0 && !conflicts.length,
    reset: () => setChanges({}),
  };
}
