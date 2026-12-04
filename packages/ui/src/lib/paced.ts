// Work done "once changes pause, but never later than a set time after the
// first": autosave, reading changes, and keeping the two search indexes.
// Time comes through `Clock`, so tests move it by hand.

export type Clock = {
  now(): number;
  /** Run `run` after `ms`, unless the returned function is called first. */
  after(ms: number, run: () => void): () => void;
};

export const systemClock: Clock = {
  now: () => Date.now(),
  after(ms, run) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

/** How a paced run waits: for changes to pause `quietMs`, and at most `atMostMs` after the first. */
export type Pace = {
  quietMs: number;
  atMostMs: number;
  clock?: Clock;
};

export type Paced = ReturnType<typeof paced>;

/**
 * Pace `run`: it runs once changes (`schedule`) pause for `quietMs`, and at
 * most `atMostMs` after the first change since the last run started.
 *
 * One run at a time. A timer that runs out while a run is under way was
 * due: its run follows that one at once, taking what came meanwhile, rather
 * than waiting another pause, which could put it past `atMostMs`. Changes
 * made during a run start a new wait, so typing doesn't run once per round
 * trip.
 *
 * `run` is told whether `flush` called it. It returns true when something
 * is left that a flush should run again for, as changes made during it; a
 * run with nothing to do returns at once. A flush gets the rejection of the
 * run it called; a timer's is dropped, so `run` reports its own failures.
 */
export function paced(pace: Pace, run: (flushing: boolean) => Promise<boolean | void>) {
  const clock = pace.clock ?? systemClock;
  /** When the first change since the last run started was scheduled. */
  let first: number | null = null;
  let timer: { now: boolean; cancel: () => void } | null = null;
  /** Settles once the run under way is done; null while none is. */
  let current: Promise<void> | null = null;
  /** The timer's run waiting for the one under way, if any: one at most, taking every change. */
  let due: object | null = null;

  const stopTimer = () => {
    timer?.cancel();
    timer = null;
  };

  async function go(flushing: boolean): Promise<void> {
    stopTimer();
    if (!flushing && current) {
      if (due) return;
      const waiting = {};
      due = waiting;
      while (current) await current;
      // Cancelled meanwhile.
      if (due !== waiting) return;
      due = null;
    }
    while (current) await current;
    // Its own timer, one set while it waited, or one whose run waits behind
    // it (as a flush's can be): this run takes those changes.
    stopTimer();
    due = null;
    first = null;
    let done = () => {};
    current = new Promise((resolve) => (done = resolve));
    let again: boolean | void;
    try {
      again = await run(flushing);
    } finally {
      current = null;
      done();
    }
    if (flushing && again === true) return go(true);
  }

  return {
    /**
     * Something changed: run once changes pause. With `now`, on the next
     * turn, and changes until then don't put it off.
     */
    schedule(now = false) {
      if (timer?.now) return;
      const at = clock.now();
      if (now) first = at;
      else first ??= at;
      // At most the pause, should the clock be set back.
      const wait = now ? 0 : Math.max(0, Math.min(pace.quietMs, first + pace.atMostMs - at));
      stopTimer();
      const set = {
        now,
        cancel: clock.after(wait, () => {
          if (timer === set) timer = null;
          void go(false).catch(() => {});
        }),
      };
      timer = set;
    },

    /** Run now, after any run under way, and again while one leaves something; resolves once none does. */
    flush(): Promise<void> {
      return go(true);
    },

    /**
     * Stop waiting: the timer stops, as does a timer's run waiting for one
     * under way, and the next change starts a new wait. A run under way,
     * or a flush, goes on.
     */
    cancel() {
      due = null;
      stopTimer();
      first = null;
    },

    /** Whether a run is under way. */
    running(): boolean {
      return current !== null;
    },
  };
}
