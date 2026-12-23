// The You tab's `Held` (`src/tab-held.ts`), for its rows.
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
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
  // Made once, apart from what is held, which a request that keeps it mustn't keep too.
  const change = useCallback(
    (visit: number, name: string, next: unknown) =>
      setHeld((now) => holding(now, visit, name, next)),
    [],
  );
  const value = useMemo(() => ({ held, change }), [held, change]);
  return <HeldContext value={value}>{children}</HeldContext>;
}

/**
 * A row's state, held by the tab under `name`: the row's screen opened again
 * finds it, and so does its place in the list. What sets it later, as an
 * answer does, sets nothing once the tab was left since it was drawn. It
 * knows only which visit it is from: a request under way keeps it, and would
 * keep two-factor keys and codes in memory after the tab let go of them.
 */
export function useTabState<T>(name: string, initial: T): [T, (value: T) => void] {
  const { held, change } = use(HeldContext);
  const value = name in held.values ? (held.values[name] as T) : initial;
  return [value, setterOf(change, held.visit, name)];
}

/** Made where nothing held is in scope, so the setter can't keep it. */
const setterOf =
  (change: (visit: number, name: string, value: unknown) => void, visit: number, name: string) =>
  (value: unknown) =>
    change(visit, name, value);
