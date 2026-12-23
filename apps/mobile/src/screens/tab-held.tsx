// The You tab's `Held` (`src/tab-held.ts`), for its rows.
import { createContext, use, useEffect, useMemo, useState, type ReactNode } from 'react';
import { holding, left, NOTHING_HELD, type Held } from '../tab-held';

const HeldContext = createContext<{
  held: Held;
  change: (visit: number, name: string, value: unknown) => void;
}>({ held: NOTHING_HELD, change: () => {} });

/** Holds what the tab's rows give it while the tab is `shown`. */
export function HeldByTab({ shown, children }: { shown: boolean; children: ReactNode }) {
  const [held, setHeld] = useState(NOTHING_HELD);
  useEffect(() => {
    if (!shown) setHeld(left);
  }, [shown]);
  const value = useMemo(
    () => ({
      held,
      change: (visit: number, name: string, next: unknown) =>
        setHeld((now) => holding(now, visit, name, next)),
    }),
    [held],
  );
  return <HeldContext value={value}>{children}</HeldContext>;
}

/**
 * A row's state, held by the tab under `name`: the row's screen opened again
 * finds it, and so does its place in the list. What sets it later, as an
 * answer does, sets nothing once the tab was left since it was drawn.
 */
export function useTabState<T>(name: string, initial: T): [T, (value: T) => void] {
  const { held, change } = use(HeldContext);
  const value = name in held.values ? (held.values[name] as T) : initial;
  return [value, (next) => change(held.visit, name, next)];
}
