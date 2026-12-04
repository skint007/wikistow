import type { Clock } from '../src/lib/paced.ts';
import { settle } from './settle.ts';

/**
 * A clock whose timers run only when the test moves it on: `advance` runs
 * the timers due, in order, and nothing else; `pass` also lets the promise
 * callbacks each leaves run before the next, as time passing would.
 */
export function manualClock() {
  let time = 0;
  const timers = new Set<{ at: number; run: () => void }>();
  const clock: Clock = {
    now: () => time,
    after(ms, run) {
      const timer = { at: time + ms, run };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
  };
  const due = (end: number) =>
    [...timers].filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0];
  const advance = (ms: number) => {
    const end = time + ms;
    for (let next = due(end); next; next = due(end)) {
      timers.delete(next);
      time = next.at;
      next.run();
    }
    time = end;
  };
  const pass = async (ms: number) => {
    const end = time + ms;
    await settle();
    for (let next = due(end); next; next = due(end)) {
      timers.delete(next);
      time = next.at;
      next.run();
      await settle();
    }
    time = end;
  };
  return { clock, advance, pass };
}
