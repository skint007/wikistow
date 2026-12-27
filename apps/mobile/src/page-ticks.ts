// Each page's ticks for the whole session (#1251): one `ReadingQueue` per
// page, which every visit to it shows. The phone keeps each visit mounted
// in the Pages stack, so a queue per visit, as the web has one per page
// view, would leave several for one page at once, with their leave
// flushes, the draft switch, the editor's wait and Cancel overlapping.
// With one, each acts on the same changes, and a failure stays in one
// place. No screen here, so it runs in Node's tests.
import type { Flushed, MadeOn, ReadingChange } from '@wikistow/client/reading-changes';
import { tick } from './access';
import { forgetReading, type ReadingLibrary } from './reading-ticks';
import { settleBeforeLeaving, workAdded } from './unsaved';

/** A visit to the page: a screen of it in the stack, focused or not. */
export type Visit = object;

/** What the page's ticks run on: the client's queue, and its turns. */
export type TicksLibrary = Pick<
  ReadingLibrary,
  'ReadingQueue' | 'inTurn' | 'holding' | 'pageFlushing'
>;

type Queue = InstanceType<ReadingLibrary['ReadingQueue']>;

/**
 * An Undo of what the page's ticks queued on the phone (#1385): whether one
 * is under way, and when the last one took them back, on the clock the
 * page's loads are asked on (`tick`). A page shown from a load asked for
 * before then still shows the draft it took back.
 */
export type UndoState = { undoing: boolean; undoneAt: number };

/**
 * One page's ticks: its queue, which visit is focused and what it shows,
 * and the rules each visit would otherwise apply to a queue of its own.
 * `now` is what the next flush runs with, as the visits last gave it.
 */
export class PageTicks<Now> {
  readonly queue: Queue;
  now: Now;
  readonly #session: object;
  readonly #pageId: string;
  readonly #reading: TicksLibrary;
  #focused: Visit | null = null;
  readonly #views = new Map<Visit, string | null>();
  /** Whether the focused visit shows anything but the publication, as the draft. */
  #offLatest = false;
  /** Whether the last flush settled with no visit focused: said when one is, as the web's `leftOutcome`. */
  #unseen = false;
  #saving = false;
  /** How many changes waited when the queue last changed. */
  #waiting = 0;
  /** Each turn to the draft, so a drop after its flush is that turn's alone. */
  #turn = 0;
  /** The last turn's flush and drop, settled once both are done. */
  #turning: Promise<void> = Promise.resolve();
  readonly #ends: (() => void)[] = [];
  /** The clock the page's loads are asked on, which an Undo is marked on. */
  readonly #clock: () => number;
  #undo: UndoState = { undoing: false, undoneAt: 0 };
  /** The Undo under way, which batches wait for before taking their turn. */
  #undoing: Promise<void> | null = null;
  /** How many Undos took the page's ticks back. */
  #undos = 0;
  /** How many Undos had, as each change was made (`add`). */
  readonly #madeAfter = new WeakMap<MadeOn, number>();
  readonly #undoListeners = new Set<() => void>();

  constructor(
    session: object,
    pageId: string,
    reading: TicksLibrary,
    now: Now,
    flush: (
      now: Now,
      changes: readonly ReadingChange[],
      on: readonly (MadeOn | null)[],
    ) => Promise<Flushed>,
    pace?: ConstructorParameters<ReadingLibrary['ReadingQueue']>[1],
    clock: () => number = tick,
  ) {
    this.#session = session;
    this.#pageId = pageId;
    this.#reading = reading;
    this.now = now;
    this.#clock = clock;
    // In turn with the page's other flushes, never during an Undo, which
    // a batch waits for before it takes its turn, so the Undo never waits
    // behind one that started after it. What was made before an Undo that
    // took the page's ticks back goes unsaved, on a draft that is gone.
    this.queue = new reading.ReadingQueue(async (changes, on) => {
      while (this.#undoing) await this.#undoing.catch(() => {});
      return reading.inTurn(session, pageId, () => {
        const kept = changes.flatMap((change, at) =>
          this.#undone(on[at] ?? null) ? [] : [{ change, on: on[at] ?? null }],
        );
        if (kept.length === 0)
          return Promise.resolve<Flushed>({ outcome: 'unchanged', dropped: [] });
        return flush(
          this.now,
          kept.map((each) => each.change),
          kept.map((each) => each.on),
        );
      });
    }, pace);
    this.#ends.push(
      this.queue.subscribe(() => this.#changed()),
      // Lock and sign-out wait for it, and ask where it couldn't be saved,
      // while the page is in the stack: as the web's guard, which goes with
      // the page's view.
      settleBeforeLeaving({
        settle: () => this.queue.flush().catch(() => {}),
        unsaved: () => this.#views.size > 0 && this.queue.busy(),
      }),
    );
  }

  #changed() {
    const { saving, changes } = this.queue.get();
    if (this.#saving && !saving) this.#unseen = this.#focused === null;
    this.#saving = saving;
    // A tick made: a lock or sign-out waiting now saves it too.
    if (changes.length > this.#waiting) workAdded();
    this.#waiting = changes.length;
  }

  /**
   * Changes that failed to save don't wait to go in under the draft the
   * person now looks at or edits, which they would overwrite: the page
   * said why (the web's `failedBeforeDraft`). Only those a flush tried and
   * failed to save (`discardFailed`): a tick made since, which none has
   * tried, stays to be saved.
   */
  #dropFailed() {
    this.queue.discardFailed();
  }

  /**
   * `drop` run, if `still` holds, once no flush is saving: a background or
   * leave flush that overlaps the one waited for took every change too, so
   * its failure is the one to go by, not skipped for being under way.
   */
  #whenIdle(still: () => boolean, drop: () => void): Promise<void> {
    return new Promise((resolve) => {
      const now = () => {
        if (this.queue.get().saving) return false;
        if (still()) drop();
        resolve();
        return true;
      };
      if (now()) return;
      const ends = this.queue.subscribe(() => {
        if (now()) ends();
      });
    });
  }

  /** `visit` shows the page; `audience` is what it shows, null while loading. */
  view(visit: Visit, audience: string | null) {
    this.#views.set(visit, audience);
    if (visit === this.#focused) this.#check();
  }

  /**
   * `visit` is the one the person sees now. A flush that settled while none
   * was says how it went; one that settled in sight was said already.
   */
  focus(visit: Visit) {
    this.#focused = visit;
    const { saving, changes, last, error } = this.queue.get();
    if (!saving && changes.length === 0) {
      // Said once more as one from before (`told`), which turning to the
      // draft keeps (`forget`) until a flush starts, as the web's
      // `leftOutcome` is; what was said on a visit before, not again.
      this.queue.forget({ told: true });
      if (this.#unseen && (last !== null || error !== null)) this.queue.told({ last, error });
    }
    this.#unseen = false;
    this.#check();
  }

  /** `visit` is left, for another screen or page: what waits is saved at once. */
  blur(visit: Visit): Promise<void> {
    if (this.#focused === visit) {
      this.#focused = null;
      this.#offLatest = false;
    }
    return this.leave();
  }

  /**
   * `visit` is gone from the stack. With the page's last visit, what waits
   * is saved, and what fails then goes, as with the web's page view: the
   * next visit says why, rather than showing it ticked.
   */
  async end(visit: Visit): Promise<void> {
    this.#views.delete(visit);
    if (this.#focused === visit) {
      this.#focused = null;
      this.#offLatest = false;
    }
    if (this.#views.size > 0) return;
    await this.leave();
    await this.#whenIdle(
      () => this.#views.size === 0,
      () => this.#dropFailed(),
    );
  }

  /** Save what waits at once, held until done, as the app leaves the foreground. */
  leave(): Promise<void> {
    return this.#reading.holding(this.#session, this.queue.flush()).catch(() => {});
  }

  // Turning to the draft saves what waits first, at once, saying only how
  // that went, as the web's page does; what still fails then goes.
  #check() {
    const audience = this.#focused === null ? null : (this.#views.get(this.#focused) ?? null);
    const offLatest = audience !== null && audience !== 'published';
    if (offLatest && !this.#offLatest) {
      this.#offLatest = true;
      const turn = ++this.#turn;
      this.queue.forget();
      // What still fails once this flush has tried it goes, while the
      // person is still on the draft of this same turn.
      this.#turning = this.leave().then(() =>
        this.#whenIdle(
          () => this.#offLatest && this.#turn === turn,
          () => this.#dropFailed(),
        ),
      );
    }
    this.#offLatest = offLatest;
  }

  /**
   * Once what was ticked is saved, or failed to and went, and every flush
   * of the page settled: the editor opens the draft on top of them, never
   * under them (#1251). What failed goes only while the editor is still
   * `opening`: backed out of, the page keeps it to try again.
   */
  async settled(opening: () => boolean = () => true): Promise<void> {
    await this.#turning;
    await this.queue.flush().catch(() => {});
    await this.#whenIdle(opening, () => this.#dropFailed());
    await pageSettled(this.#session, this.#pageId, this.#reading);
  }

  /** Whether a change made on `on` was made before an Undo took the page's ticks back. */
  #undone(on: MadeOn | null): boolean {
    return on !== null && (this.#madeAfter.get(on) ?? this.#undos) < this.#undos;
  }

  /**
   * A tick made on a page shown from a load asked for at `shownAt`, queued
   * on `on`: taken only while no Undo is under way, and only on a page
   * loaded since the last one, which no longer shows the draft it took
   * back. Whether it was taken.
   */
  add(change: ReadingChange, on: MadeOn, shownAt: number): boolean {
    if (!this.takes(shownAt)) return false;
    this.#madeAfter.set(on, this.#undos);
    this.queue.add(change, on);
    return true;
  }

  /** Whether a page shown from a load asked for at `shownAt` takes ticks (`add`). */
  takes(shownAt: number): boolean {
    return !this.#undo.undoing && shownAt > this.#undo.undoneAt;
  }

  /**
   * Undo what the page's ticks queued on the phone, as the web's Undo:
   * `take` takes back the draft and its Publish at once (`undoTicked`),
   * in turn after the page's flushes under way, which may have saved more
   * of the person's ticks into it. From now until the page shows a load
   * asked for after it settled, the page takes no tick (`takes`), and no
   * batch starts. Once it has, every tick made before it goes unsaved:
   * those waiting now, and any batch that took one meanwhile. Refused, it
   * leaves every tick as it was. One at a time.
   */
  undo(take: () => Promise<void>): Promise<void> {
    if (this.#undoing) return this.#undoing;
    this.#setUndo({ ...this.#undo, undoing: true });
    const undoing = (async () => {
      try {
        await this.#reading.inTurn(this.#session, this.#pageId, take);
      } catch (error) {
        this.#setUndo({ ...this.#undo, undoing: false });
        throw error;
      } finally {
        this.#undoing = null;
      }
      this.#undos += 1;
      this.#setUndo({ undoing: false, undoneAt: this.#clock() });
      this.queue.discardWhere(({ on }) => this.#undone(on));
      // How a flush of what it took back went is said no more.
      if (this.queue.get().changes.length === 0) this.queue.forget({ told: true });
    })();
    this.#undoing = undoing;
    return undoing;
  }

  /** The page's Undo as it stands (`UndoState`), the same object until it changes. */
  undoState = (): UndoState => this.#undo;

  /** `listener` called as the page's Undo changes; returns its end. */
  subscribeUndo = (listener: () => void): (() => void) => {
    this.#undoListeners.add(listener);
    return () => void this.#undoListeners.delete(listener);
  };

  #setUndo(state: UndoState) {
    this.#undo = state;
    for (const listener of [...this.#undoListeners]) listener();
  }

  /** Once the last turn to the draft has flushed, and dropped what failed. */
  turned = (): Promise<void> => this.#turning;

  /** Gone with the session. */
  forget() {
    for (const end of this.#ends.splice(0)) end();
    this.#undoListeners.clear();
  }
}

/** Every flush of the page under way in `session` settled, those that start meanwhile included. */
async function pageSettled(
  session: object,
  pageId: string,
  reading: Pick<TicksLibrary, 'pageFlushing'>,
) {
  for (let flushing = reading.pageFlushing(session, pageId); flushing;) {
    await flushing.catch(() => {});
    const next = reading.pageFlushing(session, pageId);
    flushing = next === flushing ? undefined : next;
  }
}

/** Each page's ticks this session, by page, with the session they belong to. */
const pages = new Map<string, { session: object; ticks: PageTicks<unknown> }>();

/** The page's ticks in `session`, made by `make` the first time it's asked for. */
export function pageTicks<Now>(
  session: object,
  pageId: string,
  make: () => PageTicks<Now>,
): PageTicks<Now> {
  const kept = pages.get(pageId);
  if (kept?.session === session) return kept.ticks as PageTicks<Now>;
  kept?.ticks.forget();
  const ticks = make();
  pages.set(pageId, { session, ticks: ticks as PageTicks<unknown> });
  return ticks;
}

/** Save what waits on every page at once, as the app leaves the foreground. */
export function leaveAll(): void {
  for (const { ticks } of pages.values()) void ticks.leave();
}

/**
 * Once what was ticked on the page `pageId` in `session` is saved, or failed to and
 * went while the editor is still `opening`, and its flushes settled: as
 * the editor opens its draft.
 */
export async function readingSettled(
  session: object,
  pageId: string,
  reading: Pick<TicksLibrary, 'pageFlushing'>,
  opening?: () => boolean,
): Promise<void> {
  const kept = pages.get(pageId);
  if (kept?.session === session) await kept.ticks.settled(opening);
  else await pageSettled(session, pageId, reading);
}

/** Every page's ticks of `session` gone, or every page's without one. */
export function forgetPageTicks(session?: object): void {
  for (const [pageId, kept] of pages) {
    if (session !== undefined && kept.session !== session) continue;
    kept.ticks.forget();
    pages.delete(pageId);
  }
}

/**
 * `session` is over: its ticks go at once, so the next one's lock never
 * waits for a save of this one's the server doesn't answer (#1654); the
 * texts kept for them once its flushes, which still read them, have settled.
 */
export function endTicks(
  session: object,
  reading: Pick<ReadingLibrary, 'flushesUnderway' | 'forgetTaskItems'>,
): Promise<void> {
  forgetPageTicks(session);
  return (reading.flushesUnderway(session) ?? Promise.resolve()).finally(() =>
    forgetReading(reading),
  );
}
