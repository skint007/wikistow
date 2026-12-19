import { describe, expect, it } from 'vite-plus/test';
import { ReadingQueue, type ReadingChange } from '../src/reading-changes.ts';

const tick = (line: string): ReadingChange => ({ kind: 'task', offset: 0, line, checked: true });
const lines = (queue: ReadingQueue) =>
  queue.get().changes.map(({ change }) => (change.kind === 'task' ? change.line : ''));

/** A queue whose flushes the test answers: each fails while `failing`, and waits while held. */
function queue() {
  const state = { failing: false };
  let hold: { until: Promise<void>; started: () => void } | null = null;
  const reading = new ReadingQueue(
    async () => {
      if (hold) {
        hold.started();
        await hold.until;
      }
      if (state.failing) throw new Error('refused');
      return { outcome: 'published', dropped: [] };
    },
    // Only flushes save, as the test calls them: no timer ever runs out.
    { quietMs: 3000, atMostMs: 15_000, clock: { now: () => 0, after: () => () => {} } },
  );
  const holdFlush = () => {
    let go = () => {};
    let started = () => {};
    const until = new Promise<void>((resolve) => (go = resolve));
    const begun = new Promise<void>((resolve) => (started = resolve));
    hold = { until, started };
    return Object.assign(
      () => {
        hold = null;
        go();
      },
      { started: begun },
    );
  };
  return { reading, state, holdFlush };
}

describe('dropping some of a reading queue', () => {
  it('drops only what the last failed flush took, not a change made since', async () => {
    const { reading, state } = queue();
    state.failing = true;
    reading.add(tick('milk'));
    await reading.flush().catch(() => {});
    reading.add(tick('bread'));
    reading.discardFailed();
    expect(lines(reading)).toEqual(['bread']);
  });

  it('never drops what the flush under way took', async () => {
    const { reading, state, holdFlush } = queue();
    state.failing = true;
    reading.add(tick('milk'));
    await reading.flush().catch(() => {});
    const letGo = holdFlush();
    const again = reading.flush().catch(() => {});
    await letGo.started;
    reading.add(tick('bread'));
    // Both named, but `milk` is being tried again: only `bread` goes.
    reading.discardWhere(() => true);
    reading.discardFailed();
    expect(lines(reading)).toEqual(['milk']);
    letGo();
    await again;
    // Its try failed again: now it goes.
    reading.discardFailed();
    expect(lines(reading)).toEqual([]);
  });

  it('forgets a failure once a flush saves what it took', async () => {
    const { reading, state } = queue();
    state.failing = true;
    reading.add(tick('milk'));
    await reading.flush().catch(() => {});
    state.failing = false;
    await reading.flush();
    reading.add(tick('bread'));
    reading.discardFailed();
    expect(lines(reading)).toEqual(['bread']);
  });
});
