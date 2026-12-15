// Someone using the app, for locking when idle (`AutoLock`): touches are
// seen at the open app's root, but typing makes none, so what is typed
// tells it here, the editor's changes and the app's own fields.
const listeners = new Set<() => void>();

/** Something was typed. */
export function noteActivity(): void {
  for (const listener of listeners) listener();
}

/** Hear each `noteActivity`. Answers how to stop. */
export function onActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
