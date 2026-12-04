import { act } from 'react';

/**
 * Let `ms` of real time pass (none: just the timers due now), so the
 * promises and timers waiting meanwhile run. With `act`, inside React's
 * `act`, so what they render is drawn before the test goes on.
 *
 * For fake timers, advance them instead (`vi.advanceTimersByTimeAsync`).
 */
export function settle(ms = 0, { act: inAct = false }: { act?: boolean } = {}): Promise<unknown> {
  const wait = () => new Promise((resolve) => setTimeout(resolve, ms));
  return inAct ? act(wait) : wait();
}
