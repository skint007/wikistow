import { createContext, useCallback, useState } from 'react';

/** Tells the dialog around an action that it is running, so it stays open. */
export const HoldOpen = createContext<((held: boolean) => void) | null>(null);

/**
 * Keep a dialog open while an action in it runs, so its outcome is always
 * seen. `DialogContent` does this for every `useAction` inside it; put
 * `HoldOpen value={hold}` around content yourself, and pass `locked` to
 * `DialogContent`, only to hold it from somewhere else.
 */
export function useHoldOpen() {
  const [held, setHeld] = useState(0);
  const hold = useCallback((on: boolean) => setHeld((n) => Math.max(0, n + (on ? 1 : -1))), []);
  return { locked: held > 0, hold };
}
