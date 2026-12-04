// When paced work runs (`paced`), on a clock moved by hand.
import { describe, expect, it } from 'vite-plus/test';
import { paced } from '../src/lib/paced.ts';
import { manualClock } from './manual-clock.ts';

/** Paced work whose runs record when they start, and finish once `finish()` is called. */
function work({ again = () => false }: { again?: () => boolean } = {}) {
  const { clock, pass } = manualClock();
  const runs: { at: number; flushing: boolean }[] = [];
  let finish = () => {};
  const pace = paced({ quietMs: 1000, atMostMs: 10_000, clock }, async (flushing) => {
    runs.push({ at: clock.now(), flushing });
    await new Promise<void>((resolve) => (finish = resolve));
    return again();
  });
  return { pace, runs, pass, finish: () => finish(), at: () => runs.map(({ at }) => at) };
}

describe('paced work', () => {
  it('runs once changes pause, and at most a set time after the first', async () => {
    const w = work();
    w.pace.schedule();
    await w.pass(999);
    w.pace.schedule();
    await w.pass(1000);
    expect(w.at()).toEqual([1999]);
    w.finish();
    // Changes that never pause: run ten seconds after the first.
    for (let i = 0; i < 20; i++) {
      w.pace.schedule();
      await w.pass(500);
    }
    expect(w.at()).toEqual([1999, 11_999]);
    w.finish();
    await w.pass(0);
  });

  it('runs a change due at once on the next turn, and later changes don’t put it off', async () => {
    const w = work();
    w.pace.schedule();
    w.pace.schedule(true);
    w.pace.schedule();
    await w.pass(0);
    expect(w.at()).toEqual([0]);
    w.finish();
    await w.pass(0);
  });

  // The one rule for a timer that runs out during a run, for every user.
  it('runs at once after a run that a timer ran out during, once, with what came meanwhile', async () => {
    const w = work();
    w.pace.schedule();
    await w.pass(1000);
    expect(w.runs).toHaveLength(1);
    // Two pauses pass during the run: one run waits, for both.
    w.pace.schedule();
    await w.pass(2000);
    w.pace.schedule();
    await w.pass(2000);
    expect(w.runs).toHaveLength(1);
    expect(w.pace.running()).toBe(true);
    // A change while it waits doesn't put it off.
    w.pace.schedule();
    w.finish();
    await w.pass(0);
    expect(w.runs).toEqual([
      { at: 1000, flushing: false },
      { at: 5000, flushing: false },
    ]);
    w.finish();
    await w.pass(20_000);
    expect(w.runs).toHaveLength(2);
    expect(w.pace.running()).toBe(false);
  });

  it('leaves changes made during a run whose timer hasn’t run out to that timer', async () => {
    const w = work();
    w.pace.schedule();
    await w.pass(1500);
    w.pace.schedule();
    w.finish();
    await w.pass(999);
    expect(w.at()).toEqual([1000]);
    await w.pass(1);
    expect(w.at()).toEqual([1000, 2500]);
    w.finish();
    await w.pass(0);
  });

  it('flushes now, after the run under way, and again while one leaves something', async () => {
    let left = 3;
    const w = work({ again: () => --left > 0 });
    w.pace.schedule();
    await w.pass(1000);
    let flushed = false;
    const flushing = w.pace.flush().then(() => (flushed = true));
    await w.pass(0);
    expect(w.runs).toHaveLength(1);
    w.finish();
    await w.pass(0);
    expect(w.runs.at(-1)).toEqual({ at: 1000, flushing: true });
    w.finish();
    await w.pass(0);
    expect(w.runs).toHaveLength(3);
    expect(flushed).toBe(false);
    w.finish();
    await flushing;
    expect(w.runs.map(({ flushing }) => flushing)).toEqual([false, true, true]);
  });

  it('cancels the wait, and a timer’s run waiting for the one under way', async () => {
    const w = work();
    w.pace.schedule();
    await w.pass(1000);
    w.pace.schedule();
    await w.pass(1000);
    w.pace.cancel();
    w.pace.schedule();
    w.pace.cancel();
    w.finish();
    await w.pass(20_000);
    expect(w.runs).toHaveLength(1);
    // The next change starts a new wait.
    w.pace.schedule();
    await w.pass(1000);
    expect(w.at()).toEqual([1000, 23_000]);
    w.finish();
    await w.pass(0);
  });

  it('drops a timer’s run that waits when a flush takes its changes first', async () => {
    const w = work();
    w.pace.schedule();
    await w.pass(1000);
    const flushing = w.pace.flush();
    // A change whose timer runs out during the run: the flush, waiting first, takes it.
    w.pace.schedule();
    await w.pass(1000);
    w.finish();
    await w.pass(0);
    expect(w.runs).toEqual([
      { at: 1000, flushing: false },
      { at: 2000, flushing: true },
    ]);
    w.finish();
    await flushing;
    await w.pass(20_000);
    expect(w.runs).toHaveLength(2);
  });
});
