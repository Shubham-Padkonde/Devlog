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
function equal(a, b) {
  return a === b || (Array.isArray(a) && Array.isArray(b) &&
    a.length === b.length && a.every((item, i) => b[i] === item));
}

export function useDraft(server, retained) {
  const [changes, show] = useState(() => retained?.store.get(retained.id)?.changes || {});
  function setChanges(next) {
    // Only explicitly edited fields live in the authenticated shell's memory.
    // Never persist titles, descriptions or conflict originals to web storage.
    if (retained) {
      const { store, id, project } = retained;
      if (Object.keys(next).length) store.set(id, { project, changes: next });
      else store.delete(id);
    }
    show(next);
  }
  const values = { ...server };
  const patch = {};
  const conflicts = [];
  for (const [name, { original, value }] of Object.entries(changes)) {
    if (equal(value, server[name])) continue;
    values[name] = patch[name] = value;
    if (!equal(original, server[name])) conflicts.push(name);
  }
  function change(name, value) {
    const next = { ...changes };
    if (equal(server[name], value)) delete next[name];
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
    dirty: Object.keys(patch).length > 0,
    canSave: Object.keys(patch).length > 0 && !conflicts.length,
    reset: () => setChanges({}),
  };
}
