/**
 * Text the visual editor is to be given and doesn't show yet, as its check
 * runs, or as it can't show it. While it's checked, the editor takes edits,
 * which the page editor carries onto that text (`GivenText`, #1602); while
 * it can't be shown, it takes none, saying why.
 */
export type Hold = {
  /** Whether there is such text. */
  on(): boolean;
  /** Whether it's still being checked, or can't be shown: not once it only waits for what the person writes. */
  checking(): boolean;
  /** Whether the editor takes no edit. */
  refuses(): boolean;
  /**
   * Whether that text, if there is any, still has the lines the editor's
   * own, `written`, has from one place to another, just so: what's put in
   * their place goes over nothing newer.
   */
  keeps(written: string, from: number, to: number): boolean;
  /** `markdown`, pasted or dropped, can't go in here any more: the page takes it, at its end. */
  lost(markdown: string): void;
  /** Hear once `on` or `checking` may have changed. */
  subscribe(listener: () => void): () => void;
};

/** A hold as `state` says, whose listeners hear of it once `changed` is called. */
export function holdOf(state: Omit<Hold, 'subscribe'>): Hold & { changed(): void } {
  const listeners = new Set<() => void>();
  return {
    ...state,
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
