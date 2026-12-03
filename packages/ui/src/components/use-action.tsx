import { use, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { errorMessage } from '../errors';
import { HoldOpen } from './hold-open';

export { HoldOpen, useHoldOpen } from './hold-open';

/**
 * Holds a dialog (`hold`) from the first of overlapping runs starting to the
 * last one finishing, so one run ending can't let go for another. `start`
 * returns the run's `finish`. `drop` lets go at once, when the component
 * that started them goes; runs from before it no longer count.
 */
function runHold(hold: ((held: boolean) => void) | null) {
  let running = 0;
  let generation = 0;
  return {
    start() {
      if (running++ === 0) hold?.(true);
      const started = generation;
      return () => {
        if (started === generation && --running === 0) hold?.(false);
      };
    },
    drop() {
      if (running > 0) hold?.(false);
      running = 0;
      generation += 1;
    },
  };
}

/**
 * Run an action, with its failure as a clear message (`describe`,
 * `errorMessage` unless given). `run` resolves whether it succeeded.
 * `busy` and the hold on the dialog around it last from the first run
 * starting to the last one finishing, or until the component that started
 * them goes (their outcome showing in what replaced it).
 */
export function useAction(describe: (error: unknown) => string = errorMessage) {
  const hold = use(HoldOpen);
  const [running, setRunning] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // What the last run threw, for a failure that offers a way past it.
  const [failure, setFailure] = useState<unknown>(null);
  const holding = useMemo(() => runHold(hold), [hold]);
  useEffect(() => () => holding.drop(), [holding]);
  const run = useCallback(
    async (action: () => Promise<void>): Promise<boolean> => {
      setRunning((n) => n + 1);
      setError(null);
      setFailure(null);
      const finish = holding.start();
      try {
        await action();
        return true;
      } catch (caught) {
        setError(describe(caught));
        setFailure(caught);
        return false;
      } finally {
        setRunning((n) => n - 1);
        finish();
      }
    },
    [holding, describe],
  );
  return { busy: running > 0, error, failure, setError, run };
}

/** A failure line under a form, or nothing without one. */
export function ErrorLine({ error, className }: { error: ReactNode; className?: string }) {
  return error ? (
    <p role="alert" className={cn('text-sm text-destructive', className)}>
      {error}
    </p>
  ) : null;
}
