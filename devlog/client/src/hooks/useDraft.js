import { useState } from 'react';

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
