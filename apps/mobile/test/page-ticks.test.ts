import { ApiError } from '@wikistow/client/api';
import * as reading from '@wikistow/client/reading-changes';
import type { Flushed, MadeOn, ReadingChange } from '@wikistow/client/reading-changes';
import { describe, expect, it } from 'vite-plus/test';
import {
  endTicks,
  forgetPageTicks,
  leaveAll,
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
const made = (): MadeOn => ({ version: null, publishedOn: 'p1' });

// The open session, which every page's ticks here belong to.
const session = {};

/** A page's ticks whose flushes the test answers: each saves, or fails while `failing`. */
function page(pageId: string) {
  const saved: string[][] = [];
  const tried: string[][] = [];
  const state = { failing: false };
  // A flush held open until the test lets it go, when `holding` is set.
  let hold: { until: Promise<void>; go: () => void; started: () => void } | null = null;
  // While `gated`, each flush waits for its own release, handed to `nextRun`'s waiter.
  let gated = false;
  const runs: (() => void)[] = [];
  const runStarted: ((go: () => void) => void)[] = [];
  const ticks = new PageTicks(
    session,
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
      saved.push(lines);
      return { outcome: 'published', dropped: [] };
    },
    // Only flushes save, as the test calls them: no timer ever runs out.
    { quietMs: 3000, atMostMs: 15_000, clock: { now: () => 0, after: () => () => {} } },
    // The clock the page's loads are asked on (`load`).
    () => ++clock,
  );
  let clock = 0;
  /** A load of the page asked for now: when, as the page shown from it says. */
  const load = () => ++clock;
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
  return { ticks, saved, tried, state, holdFlushes, gate, nextRun, load };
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
    expect(await settleEdits(() => true, ask)).toBe(false);
    expect(asked).toBe(1);
    await ticks.end(visit);
    expect(await settleEdits(() => true, ask)).toBe(true);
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
    const opening = readingSettled(session, 'page-g', reading).then(() => (opened = true));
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
    await readingSettled(session, 'page-g', reading);
    expect(ticks.queue.get().changes).toHaveLength(0);
    forgetPageTicks();
  });
});

describe('the session’s pages', () => {
  it('hold up nothing of the next session with a save that never gets an answer (#1654)', async () => {
    const { ticks, holdFlushes } = page('page-n');
    pageTicks(session, 'page-n', () => ticks);
    const letGo = holdFlushes();
    ticks.queue.add(sow, made());
    const leaving = ticks.leave();
    await letGo.started;
    // The session ends, as the server ended it, with the save still out.
    const ended = endTicks(session, reading);
    // The next one's lock goes on, and its editor opens the page.
    expect(
      await settleEdits(
        () => true,
        async () => false,
      ),
    ).toBe(true);
    await readingSettled({}, 'page-n', reading);
    letGo();
    await Promise.all([leaving, ended]);
  });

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
  pageTicks(session, pageId, () => made.ticks);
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
    await readingSettled(session, 'page-r3', reading);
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
    const opening = readingSettled(session, 'page-t1', reading).then(() => (opened = true));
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
    const locking = settleEdits(
      () => true,
      async () => false,
    );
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
    const opening = readingSettled(session, 'page-u1', reading);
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
    const opening = readingSettled(session, 'page-u4', reading, () => editing);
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
});

describe('Undo of what was ticked offline (#1385)', () => {
  /** An Undo whose take the test answers: `took` once it is asked, `answer` to let it go. */
  function heldUndo(ticks: PageTicks<unknown>) {
    let answer: (error?: Error) => void = () => {};
    let took = () => {};
    const asked = new Promise<void>((resolve) => (took = resolve));
    const undone = ticks.undo(
      () =>
        new Promise<void>((resolve, reject) => {
          took();
          answer = (error) => (error ? reject(error) : resolve());
        }),
    );
    return { undone, asked, answer: (error?: Error) => answer(error) };
  }

  it('takes no tick from Undo pressed until the page shows a load asked for after it', async () => {
    const { ticks, saved, load } = page('page-x1');
    const shown = load();
    expect(ticks.add(sow, made(), shown)).toBe(true);
    const undo = heldUndo(ticks);
    expect(ticks.undoState().undoing).toBe(true);
    // A tap while the Undo runs, attachments being read: not taken.
    expect(ticks.add(water, made(), shown)).toBe(false);
    // A load asked for while it runs still shows the draft it takes back.
    const during = load();
    await undo.asked;
    undo.answer();
    await undo.undone;
    expect(ticks.undoState().undoing).toBe(false);
    // The tick made before it went, unsaved; none since on the page as shown.
    expect(ticks.queue.get().changes).toEqual([]);
    expect(ticks.add(water, made(), shown)).toBe(false);
    expect(ticks.add(water, made(), during)).toBe(false);
    // Shown from a load asked for after it: ticks are taken again.
    expect(ticks.add(water, made(), load())).toBe(true);
    await ticks.queue.flush();
    expect(saved).toEqual([['water']]);
    ticks.forget();
  });

  it('starts no batch during an Undo, and the one waiting saves nothing made before it', async () => {
    const { ticks, saved, tried, load } = page('page-x2');
    ticks.add(sow, made(), load());
    const undo = heldUndo(ticks);
    // A leave flush, as the app goes to the background, waits for the Undo.
    const leaving = ticks.leave();
    await undo.asked;
    expect(tried).toEqual([]);
    undo.answer();
    await undo.undone;
    await leaving;
    expect(tried).toEqual([]);
    expect(saved).toEqual([]);
    expect(ticks.queue.get().changes).toEqual([]);
    ticks.forget();
  });

  it('runs after a flush under way, whose save it then takes back too', async () => {
    const { ticks, saved, holdFlushes, load } = page('page-x3');
    ticks.add(sow, made(), load());
    const letGo = holdFlushes();
    const flushing = ticks.queue.flush();
    await letGo.started;
    let sawSaved: string[][] = [];
    const undone = ticks.undo(async () => {
      sawSaved = saved.map((lines) => [...lines]);
    });
    letGo();
    await flushing;
    await undone;
    // The Undo read the queue once the flush had saved into the draft.
    expect(sawSaved).toEqual([['sow peas']]);
    ticks.forget();
  });

  it('leaves every tick where the Undo is refused, and takes ticks again at once', async () => {
    const { ticks, saved, load } = page('page-x4');
    const shown = load();
    ticks.add(sow, made(), shown);
    const undo = heldUndo(ticks);
    await undo.asked;
    undo.answer(new ApiError(409, 'stale-head', 'changed'));
    await expect(undo.undone).rejects.toThrow('changed');
    expect(ticks.undoState().undoing).toBe(false);
    expect(ticks.add(water, made(), shown)).toBe(true);
    await ticks.queue.flush();
    expect(saved).toEqual([['sow peas', 'water']]);
    ticks.forget();
  });

  it('a batch that took a tick before the Undo leaves it out once the Undo took the draft back', async () => {
    const { ticks, tried, gate, nextRun, load } = page('page-x5');
    ticks.add(sow, made(), load());
    // A batch that has the tick but waits behind another of the page's flushes.
    gate(true);
    const first = ticks.queue.flush();
    const run = await nextRun();
    // Undo pressed meanwhile; it takes its turn after the run under way.
    const undone = ticks.undo(async () => {});
    gate(false);
    run();
    await first;
    await undone;
    // The first run was under way before Undo; nothing was waiting after it.
    expect(tried).toEqual([['sow peas']]);
    expect(ticks.queue.get().changes).toEqual([]);
    ticks.forget();
  });

  it('one Undo at a time; a second press while one runs is the same', async () => {
    const { ticks, load } = page('page-x6');
    ticks.add(sow, made(), load());
    const undo = heldUndo(ticks);
    let second = 0;
    const again = ticks.undo(async () => {
      second += 1;
    });
    await undo.asked;
    undo.answer();
    await Promise.all([undo.undone, again]);
    expect(second).toBe(0);
    ticks.forget();
  });

  it('says as the Undo starts and settles, to whoever follows it', async () => {
    const { ticks, load } = page('page-x7');
    ticks.add(sow, made(), load());
    const seen: boolean[] = [];
    const stop = ticks.subscribeUndo(() => seen.push(ticks.undoState().undoing));
    await ticks.undo(async () => {});
    stop();
    expect(seen).toEqual([true, false]);
    expect(ticks.undoState().undoneAt).toBeGreaterThan(0);
    ticks.forget();
  });
});

describe('round 1 of #1385', () => {
  it('a tap on boxes sent before an Undo is not taken, though the page shows a load since', async () => {
    const { ticks, load } = page('page-y1');
    const before = load();
    await ticks.undo(async () => {});
    const after = load();
    // The read was kept across the Undo's load: the boxes tapped are from before it.
    expect(ticks.add(sow, made(), Math.min(before, after))).toBe(false);
    expect(ticks.add(sow, made(), Math.min(after, after))).toBe(true);
    ticks.forget();
  });
});

describe('round 2 of #1385', () => {
  it('a successful Undo says no more how a flush of what it took back went', async () => {
    const { ticks, state, load } = page('page-y2');
    state.failing = true;
    ticks.add(sow, made(), load());
    await ticks.queue.flush().catch(() => {});
    expect(ticks.queue.get().error).not.toBeNull();
    await ticks.undo(async () => {});
    expect(ticks.queue.get().changes).toEqual([]);
    expect(ticks.queue.get().error).toBeNull();
    ticks.forget();
  });
});

describe('round 3 of #1385', () => {
  it('a successful Undo says no more how an earlier visit’s flush went either', async () => {
    const { ticks, load } = page('page-y3');
    ticks.add(sow, made(), load());
    ticks.queue.told({ last: null, error: new Error('refused') });
    await ticks.undo(async () => {});
    expect(ticks.queue.get().before).toBeNull();
    ticks.forget();
  });
});
