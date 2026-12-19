import { ApiError } from '@wikistow/client/api';
import * as reading from '@wikistow/client/reading-changes';
import type { Flushed, MadeOn, ReadingChange } from '@wikistow/client/reading-changes';
import { describe, expect, it } from 'vite-plus/test';
import {
  forgetPageTicks,
  leaveAll,
  madeNow,
  pageTicks,
  PageTicks,
  readingSettled,
  type Visit,
} from '../src/page-ticks.ts';
import { settleEdits } from '../src/unsaved.ts';

const TEXT = '# Jobs\n\n- [ ] sow peas\n- [ ] water\n';
const sow: ReadingChange = {
  kind: 'task',
  offset: TEXT.indexOf('- [ ] sow'),
  line: 'sow peas',
  checked: true,
};
const water: ReadingChange = {
  kind: 'task',
  offset: TEXT.indexOf('- [ ] water'),
  line: 'water',
  checked: true,
};
const made = (): MadeOn => madeNow({ version: null, publishedOn: 'p1' });

/** A page's ticks whose flushes the test answers: each saves, or fails while `failing`. */
function page(pageId: string) {
  const saved: string[][] = [];
  const tried: string[][] = [];
  // `dropping`: each flush leaves every change out, as one made on a draft gone.
  const state = { failing: false, dropping: false };
  // A flush held open until the test lets it go, when `holding` is set.
  let hold: { until: Promise<void>; go: () => void; started: () => void } | null = null;
  // While `gated`, each flush waits for its own release, handed to `nextRun`'s waiter.
  let gated = false;
  const runs: (() => void)[] = [];
  const runStarted: ((go: () => void) => void)[] = [];
  const ticks = new PageTicks(
    pageId,
    reading,
    { title: 'Jobs' },
    async (_now, changes): Promise<Flushed> => {
      const lines = changes.map((change) => (change.kind === 'task' ? change.line : ''));
      tried.push(lines);
      if (gated) {
        await new Promise<void>((go) => {
          const waiter = runStarted.shift();
          if (waiter) waiter(go);
          else runs.push(go);
        });
      }
      if (hold) {
        hold.started();
        await hold.until;
      }
      if (state.failing) throw new ApiError(403, 'forbidden', 'refused');
      if (state.dropping)
        return {
          outcome: 'unchanged',
          dropped: changes.map((change) => ({ change, reason: 'gone' })),
        };
      saved.push(lines);
      return { outcome: 'published', dropped: [] };
    },
    // Only flushes save, as the test calls them: no timer ever runs out.
    { quietMs: 3000, atMostMs: 15_000, clock: { now: () => 0, after: () => () => {} } },
  );
  /** Flushes wait until let go; `started` settles once one is under way. */
  const holdFlushes = () => {
    let go = () => {};
    let started = () => {};
    const until = new Promise<void>((resolve) => (go = resolve));
    const begun = new Promise<void>((resolve) => (started = resolve));
    hold = { until, go, started };
    return Object.assign(
      () => {
        hold = null;
        go();
      },
      { started: begun },
    );
  };
  /** Every flush waits until the test lets it go; `nextRun` gives the next one's release. */
  const gate = (on: boolean) => {
    gated = on;
  };
  const nextRun = () =>
    new Promise<() => void>((resolve) => {
      const started = runs.shift();
      if (started) resolve(started);
      else runStarted.push(resolve);
    });
  return { ticks, saved, tried, state, holdFlushes, gate, nextRun };
}

describe('a page’s ticks, one queue for every visit', () => {
  it('drops what failed once the visit the person sees turns to the draft, from any visit', async () => {
    const { ticks, saved, state } = page('page-a');
    const reader: Visit = {};
    const drafted: Visit = {};
    ticks.view(reader, 'published');
    ticks.focus(reader);
    state.failing = true;
    ticks.queue.add(sow, made());
    await ticks.blur(reader);
    expect(ticks.queue.get().error).not.toBeNull();
    expect(ticks.queue.get().changes).toHaveLength(1);
    // A later visit to the page, under the first in the stack, shows its draft:
    // what failed is tried once more, then goes.
    ticks.view(drafted, 'draft');
    ticks.focus(drafted);
    await ticks.turned();
    expect(ticks.queue.get().changes).toHaveLength(0);
    expect(saved).toEqual([]);
    // Back on the publication, a new tick is saved alone.
    await ticks.blur(drafted);
    ticks.focus(reader);
    state.failing = false;
    ticks.queue.add(water, made());
    await ticks.queue.flush();
    expect(saved).toEqual([['water']]);
    ticks.forget();
  });

  it('keeps what failed while a visit not in sight shows the draft', async () => {
    const { ticks, state } = page('page-b');
    const drafted: Visit = {};
    const reader: Visit = {};
    ticks.view(drafted, 'draft');
    ticks.view(reader, 'published');
    ticks.focus(reader);
    state.failing = true;
    ticks.queue.add(sow, made());
    await ticks.queue.flush().catch(() => {});
    // The draft's visit is under this one: what this one shows stays, to try again.
    expect(ticks.queue.get().changes).toHaveLength(1);
    expect(ticks.queue.get().error).not.toBeNull();
    ticks.forget();
  });

  it('turning to the draft saves what waits at once, saying only how that went', async () => {
    const { ticks, saved } = page('page-c');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    ticks.queue.add(sow, made());
    await ticks.queue.flush();
    expect(ticks.queue.get().last?.outcome).toBe('published');
    ticks.queue.add(water, made());
    ticks.view(visit, 'draft');
    expect(ticks.queue.get().last).toBeNull();
    await ticks.turned();
    expect(saved).toEqual([['sow peas'], ['water']]);
    ticks.forget();
  });

  it('says how a flush went that settled out of sight, and not again one seen', async () => {
    const { ticks } = page('page-d');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    ticks.queue.add(sow, made());
    await ticks.queue.flush();
    // Seen as it settled: the next visit says nothing of it.
    await ticks.blur(visit);
    ticks.focus(visit);
    expect(ticks.queue.get().last).toBeNull();
    // Settled while the person was on another page: said when they come back.
    ticks.queue.add(water, made());
    await ticks.blur(visit);
    ticks.focus(visit);
    expect(ticks.queue.get().before?.last?.outcome).toBe('published');
    ticks.forget();
  });

  it('drops what fails as the page’s last visit goes, and the next visit says why', async () => {
    const { ticks, state } = page('page-e');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    state.failing = true;
    ticks.queue.add(sow, made());
    await ticks.end(visit);
    expect(ticks.queue.get().changes).toHaveLength(0);
    const again: Visit = {};
    ticks.view(again, 'published');
    ticks.focus(again);
    expect(ticks.queue.get().before?.error).toBeInstanceOf(ApiError);
    ticks.forget();
  });

  it('asks before a lock only while the page is in the stack', async () => {
    const { ticks, state } = page('page-f');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    state.failing = true;
    ticks.queue.add(sow, made());
    let asked = 0;
    const ask = async () => {
      asked += 1;
      return false;
    };
    expect(await settleEdits(ask)).toBe(false);
    expect(asked).toBe(1);
    await ticks.end(visit);
    expect(await settleEdits(ask)).toBe(true);
    expect(asked).toBe(1);
    ticks.forget();
  });
});

describe('what the editor waits for', () => {
  it('saves what waits, drops what fails, and waits for the page’s flushes', async () => {
    const { ticks, saved, state, holdFlushes } = pageTicksIn('page-g');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    ticks.queue.add(sow, made());
    // The visit is left for the editor, its leave flush still running.
    const letGo = holdFlushes();
    const leaving = ticks.blur(visit);
    let opened = false;
    const opening = readingSettled('page-g', reading).then(() => (opened = true));
    // Opened only once the leave flush is done, not while it runs.
    await letGo.started;
    expect(opened).toBe(false);
    letGo();
    await opening;
    await leaving;
    expect(saved).toEqual([['sow peas']]);
    // What fails as the editor opens never waits to go in under the draft.
    ticks.focus(visit);
    state.failing = true;
    ticks.queue.add(water, made());
    void ticks.blur(visit);
    await readingSettled('page-g', reading);
    expect(ticks.queue.get().changes).toHaveLength(0);
    forgetPageTicks();
  });
});

describe('Undo of what ticks queued on the phone', () => {
  it('never saves a tick made before it, one a flush under way kept included', async () => {
    const { ticks, saved, holdFlushes } = page('page-h');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    ticks.queue.add(sow, made());
    const letGo = holdFlushes();
    const first = ticks.queue.flush();
    await letGo.started;
    // Made while the first is saving, then undone: it goes, unsaved.
    ticks.queue.add(water, made());
    await ticks.undo(1, async () => {});
    expect(ticks.queue.get().changes.map(({ change }) => change)).toEqual([sow]);
    letGo();
    await first;
    await ticks.queue.flush();
    expect(saved).toEqual([['sow peas']]);
    ticks.forget();
  });

  it('leaves every tick where the undo is refused', async () => {
    const { ticks } = page('page-h2');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    ticks.queue.add(sow, made());
    await expect(
      ticks.undo(1, async () => {
        throw new ApiError(409, 'stale-head', 'sending');
      }),
    ).rejects.toBeInstanceOf(ApiError);
    expect(ticks.queue.get().changes).toHaveLength(1);
    ticks.forget();
  });

  it('saves a tick made after it', async () => {
    const { ticks, saved } = page('page-h3');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    ticks.queue.add(sow, made());
    await ticks.undo(1, async () => {});
    ticks.queue.add(water, made());
    await ticks.queue.flush();
    expect(saved).toEqual([['water']]);
    ticks.forget();
  });
});

describe('the session’s pages', () => {
  it('give every visit to a page its one queue, and a new session a new one', () => {
    const session = {};
    const make = () => page('page-i').ticks;
    const one = pageTicks(session, 'page-i', make);
    expect(pageTicks(session, 'page-i', make)).toBe(one);
    expect(pageTicks({}, 'page-i', make)).not.toBe(one);
    forgetPageTicks();
  });
});

/** `page`, kept as the session's ticks for `pageId`, as the editor finds them. */
function pageTicksIn(pageId: string) {
  const made = page(pageId);
  pageTicks({}, pageId, () => made.ticks);
  return made;
}

describe('round 1 cases', () => {
  it('tries a tick made while a failing save ran before dropping it on the draft', async () => {
    const { ticks, tried, state, holdFlushes } = page('page-r1');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    state.failing = true;
    ticks.queue.add(sow, made());
    const letGo = holdFlushes();
    const first = ticks.queue.flush();
    await letGo.started;
    // Made while the first save runs, then the person turns to the draft.
    ticks.queue.add(water, made());
    ticks.view(visit, 'draft');
    letGo();
    await first;
    await ticks.turned();
    // The draft's flush tried the newer one too before what failed went.
    expect(tried).toEqual([['sow peas'], ['sow peas', 'water']]);
    expect(ticks.queue.get().changes).toHaveLength(0);
    ticks.forget();
  });

  it('keeps a failure that settled out of sight as the person returns to the draft', async () => {
    const { ticks, state } = pageTicksIn('page-r3');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    state.failing = true;
    ticks.queue.add(sow, made());
    // Edit opens: the visit is left, and the editor waits for the tick, which fails.
    void ticks.blur(visit);
    await readingSettled('page-r3', reading);
    expect(ticks.queue.get().changes).toHaveLength(0);
    // Back from Edit, the page shows its draft: why the tick went is still said.
    ticks.focus(visit);
    ticks.view(visit, 'draft');
    await ticks.turned();
    expect(ticks.queue.get().before?.error).toBeInstanceOf(ApiError);
    forgetPageTicks();
  });
});

describe('round 2 cases', () => {
  it('drops a tick whose save failed under way once it settles, after an Undo', async () => {
    const { ticks, state, holdFlushes } = page('page-s1');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    state.failing = true;
    ticks.queue.add(sow, made());
    const letGo = holdFlushes();
    const first = ticks.queue.flush();
    await letGo.started;
    await ticks.undo(1, async () => {});
    letGo();
    await first;
    // Gone as the failure settles, before any flush tries it; why it failed is still said.
    expect(ticks.queue.get().changes).toHaveLength(0);
    expect(ticks.queue.get().error).toBeInstanceOf(ApiError);
    ticks.forget();
  });

  it('says an outcome from out of sight on one visit, not on every one after', async () => {
    const { ticks } = page('page-s2');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    ticks.queue.add(sow, made());
    await ticks.blur(visit);
    ticks.focus(visit);
    expect(ticks.queue.get().before?.last?.outcome).toBe('published');
    await ticks.blur(visit);
    ticks.focus(visit);
    expect(ticks.queue.get().before).toBeNull();
    ticks.forget();
  });
});

describe('round 3 cases', () => {
  it('drops what failed as the editor opens, a background flush under way meanwhile', async () => {
    const { ticks, state, gate, nextRun } = pageTicksIn('page-t1');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    state.failing = true;
    ticks.queue.add(sow, made());
    gate(true);
    // Edit opens, and the app goes to the background while the save runs.
    void ticks.blur(visit);
    const leaving = await nextRun();
    let opened = false;
    const opening = readingSettled('page-t1', reading).then(() => (opened = true));
    leaveAll();
    leaving();
    // The editor's own try, then the background flush's, each failing.
    (await nextRun())();
    const background = await nextRun();
    await Promise.resolve();
    expect(opened).toBe(false);
    background();
    await opening;
    expect(ticks.queue.get().changes).toHaveLength(0);
    gate(false);
    forgetPageTicks();
  });

  it('lock saves a tick made on a page opened while it waits for another', async () => {
    const a = page('page-t2a');
    const visitA: Visit = {};
    a.ticks.view(visitA, 'published');
    a.ticks.focus(visitA);
    a.ticks.queue.add(sow, made());
    const letGo = a.holdFlushes();
    const locking = settleEdits(async () => false);
    await letGo.started;
    // While the lock waits, the person opens another page and ticks it.
    const b = page('page-t2b');
    const visitB: Visit = {};
    b.ticks.view(visitB, 'published');
    b.ticks.focus(visitB);
    b.ticks.queue.add(water, made());
    letGo();
    expect(await locking).toBe(true);
    expect(b.saved).toEqual([['water']]);
    a.ticks.forget();
    b.ticks.forget();
  });
});

describe('round 4 cases', () => {
  it('the editor’s drop keeps a tick made during its own try', async () => {
    const { ticks, saved, state, holdFlushes } = pageTicksIn('page-u1');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    state.failing = true;
    ticks.queue.add(sow, made());
    await ticks.queue.flush().catch(() => {});
    // Edit opens, and tries the failed tick again; meanwhile another tick
    // is made, which no flush has tried.
    await ticks.blur(visit);
    const letGo = holdFlushes();
    const opening = readingSettled('page-u1', reading);
    await letGo.started;
    ticks.queue.add(water, made());
    letGo();
    await opening;
    // Only what the editor's try failed to save went.
    expect(ticks.queue.get().changes.map(({ change }) => change)).toEqual([water]);
    state.failing = false;
    await ticks.queue.flush();
    expect(saved).toEqual([['water']]);
    forgetPageTicks();
  });

  it('an editor backed out of drops nothing', async () => {
    const { ticks, state, holdFlushes } = pageTicksIn('page-u4');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    state.failing = true;
    ticks.queue.add(sow, made());
    await ticks.queue.flush().catch(() => {});
    void ticks.blur(visit);
    const letGo = holdFlushes();
    let editing = true;
    const opening = readingSettled('page-u4', reading, () => editing);
    await letGo.started;
    // Backed out to the publication, and another tick made there.
    editing = false;
    ticks.focus(visit);
    ticks.queue.add(water, made());
    letGo();
    await opening;
    expect(ticks.queue.get().changes.map(({ change }) => change)).toEqual([sow, water]);
    forgetPageTicks();
  });

  it('Undo takes back the draft at once, never after a flush under way', async () => {
    const { ticks, holdFlushes } = page('page-u2');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    ticks.queue.add(sow, made());
    const letGo = holdFlushes();
    const first = ticks.queue.flush();
    await letGo.started;
    let taken = false;
    const undone = ticks.undo(1, async () => {
      taken = true;
    });
    // Asked of the phone's queue while the flush still runs.
    expect(taken).toBe(true);
    await undone;
    letGo();
    await first;
    ticks.forget();
  });

  it('Undo keeps what the page says of a tick made after it', async () => {
    const { ticks, state, holdFlushes } = page('page-u3');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    ticks.queue.add(sow, made());
    const letGo = holdFlushes();
    const first = ticks.queue.flush();
    await letGo.started;
    await ticks.undo(1, async () => {});
    // Made after the Undo, and left out by the flush that takes it.
    ticks.queue.add(water, made());
    state.dropping = true;
    letGo();
    await first;
    await ticks.queue.flush();
    expect(ticks.queue.get().changes).toHaveLength(0);
    expect(ticks.queue.get().last?.dropped).toHaveLength(1);
    ticks.forget();
  });
});

describe('round 5 cases (PR #1381 round 1)', () => {
  it('a flush that starts while an Undo is under way saves nothing made before it', async () => {
    const { ticks, saved } = page('page-v1');
    const visit: Visit = {};
    ticks.view(visit, 'published');
    ticks.focus(visit);
    ticks.queue.add(sow, made());
    // The phone's queue takes the draft back, slowly (its files' references).
    let answer = () => {};
    const undone = ticks.undo(1, () => new Promise<void>((resolve) => (answer = resolve)));
    // The person leaves the page meanwhile: its leave flush starts.
    const leaving = ticks.blur(visit);
    await Promise.resolve();
    answer();
    await undone;
    await leaving;
    expect(saved).toEqual([]);
    ticks.forget();
  });
});

describe('round 6 cases (PR #1381 rounds 3 and 4)', () => {
  it('knows a draft an Undo took back, and not one a refused Undo left', async () => {
    const { ticks } = page('page-w1');
    expect(ticks.undone(4)).toBe(false);
    await expect(
      ticks.undo(4, async () => {
        throw new ApiError(409, 'stale-head', 'sending');
      }),
    ).rejects.toBeInstanceOf(ApiError);
    // Refused: the draft is still there, and takes ticks.
    expect(ticks.undone(4)).toBe(false);
    await ticks.undo(4, async () => {});
    expect(ticks.undone(4)).toBe(true);
    expect(ticks.undone(5)).toBe(false);
    ticks.forget();
  });
});
