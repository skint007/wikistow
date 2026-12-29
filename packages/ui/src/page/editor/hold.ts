/**
 * Whether the visual editor takes no edit for now: while text the page
 * editor is to give it is checked, or while it can't show the page's text.
 */
export type Hold = {
  on(): boolean;
  /** Hear once `on` may have changed. */
  subscribe(listener: () => void): () => void;
};

/** A hold that is on while `on` says so, whose listeners hear of it once `changed` is called. */
export function holdOf(on: () => boolean): Hold & { changed(): void } {
  const listeners = new Set<() => void>();
  return {
    on,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    // Once whatever changed it is done, as one text given may be held in turn after another.
    changed: () =>
      queueMicrotask(() => {
        for (const listener of listeners) listener();
      }),
  };
}
