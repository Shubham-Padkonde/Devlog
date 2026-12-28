import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import { message, requestKey } from '../utils/api';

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

// The authenticated shell owns these entries. A replacement dialog observes the
// same pending operation even if Back unmounted the form that submitted it.
export function creationDrafts() {
  const entries = new Map();
  const listeners = new Set();
  function set(id, entry) {
    if (entry) entries.set(id, entry);
    else entries.delete(id);
    for (const notify of listeners) notify();
  }
  return {
    keys: () => entries.keys(),
    get: id => entries.get(id),
    set,
    delete: id => set(id, null),
    subscribe(notify) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
  };
}

// Match the API trim rules and include empty controls so edit-then-undo
// produces the same payload and keeps a lost response retryable.
function creationBody(projectId, draft) {
  return { ...draft, projectId, title: draft.title.trim(), description: draft.description.trim() };
}

export function useCreationDraft(store, id, status) {
  const [editor] = useState(() => Symbol());
  const entry = useSyncExternalStore(store.subscribe, () => store.get(id));
  const draft = entry?.draft || {
    title: '', description: '', status, priority: 'medium', type: 'Task', assignee: null, due: '', labels: [],
  };
  function update(name, value) {
    const current = store.get(id) || { draft, editor };
    store.set(id, { ...current, draft: { ...current.draft, [name]: value }, error: '' });
  }
  async function submit() {
    if (!entry || entry.pending || entry !== store.get(id)) throw Error('Draft changed');
    const body = creationBody(id, draft);
    const send = entry.send || requestKey();
    store.set(id, { ...entry, send, pending: true, error: '' });
    let saved;
    let error;
    try {
      saved = await send('post', '/issues', body);
      if (!saved?._id) throw Error('Missing issue confirmation');
      return saved;
    } catch (err) {
      error = message(err);
      throw err;
    } finally {
      const current = store.get(id);
      // Cancellation or loss of access may have removed the whole draft.
      // Only settle the operation that still owns this project slot.
      if (current?.send === send) {
        const latest = creationBody(id, current.draft);
        const unchanged = Object.keys(body).every(key => equal(body[key], latest[key]));
        if (saved?._id && unchanged) store.delete(id);
        else store.set(id, { ...current, pending: false, error: unchanged ? error : '' });
      }
    }
  }
  return {
    draft, update, submit, pending: entry?.pending,
    restored: entry && entry.editor !== editor,
    error: entry?.error,
  };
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
