// Someone using the app, for locking when idle (`AutoLock`): touches are
// seen at the open app's root, which tells it here, but typing makes none,
// so what is typed does too, the editor's changes and the app's own fields.
const listeners = new Set<() => void>();

/** Something was touched or typed. */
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
