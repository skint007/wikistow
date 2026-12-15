// Each page's ticks for the whole session (#1251): one `ReadingQueue` per
// page, which every visit to it shows. The phone keeps each visit mounted
// in the Pages stack, so a queue per visit, as the web has one per page
// view, would leave several for one page at once, with their leave
// flushes, the draft switch, the editor's wait and Cancel overlapping.
// With one, each acts on the same changes, and a failure stays in one
// place. No screen here, so it runs in Node's tests.
import type { Flushed, MadeOn, ReadingChange } from '@wikistow/client/reading-changes';
import type { ReadingLibrary } from './reading-ticks';
import { settleBeforeLeaving, workAdded } from './unsaved';

// When each change was made, by what it was made on (the object the
// queue keeps with it): a change made before a page's Publish was
// cancelled is never saved after it (`PageTicks.stop`).
let clock = 0;
const madeAt = new WeakMap<object, number>();

/** `on`, what a change is made on now, marked with when. */
export function madeNow(on: MadeOn): MadeOn {
  madeAt.set(on, ++clock);
  return on;
}

/** A visit to the page: a screen of it in the stack, focused or not. */
export type Visit = object;

/** What the page's ticks run on: the client's queue, and its turns. */
export type TicksLibrary = Pick<
  ReadingLibrary,
  'ReadingQueue' | 'inTurn' | 'holding' | 'pageFlushing'
>;

type Queue = InstanceType<ReadingLibrary['ReadingQueue']>;

/**
 * One page's ticks: its queue, which visit is focused and what it shows,
 * and the rules each visit would otherwise apply to a queue of its own.
 * `now` is what the next flush runs with, as the visits last gave it.
 */
export class PageTicks<Now> {
  readonly queue: Queue;
  now: Now;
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
  /** When the Publish the page's ticks queued was last cancelled (`stop`). */
  #cancelledAt = 0;
  readonly #ends: (() => void)[] = [];

  constructor(
    pageId: string,
    reading: TicksLibrary,
    now: Now,
    flush: (
      now: Now,
      changes: readonly ReadingChange[],
      on: readonly (MadeOn | null)[],
    ) => Promise<Flushed>,
    pace?: ConstructorParameters<ReadingLibrary['ReadingQueue']>[1],
  ) {
    this.#pageId = pageId;
    this.#reading = reading;
    this.now = now;
    // In turn with the page's other flushes, as a Cancel's; those made
    // before the page's Publish was cancelled go, unsaved, as the batch starts.
    this.queue = new reading.ReadingQueue(
      (changes, on) =>
        reading.inTurn(pageId, async () => {
          const kept = changes.flatMap((change, at) => {
            const made = on[at] ?? null;
            return made !== null && (madeAt.get(made) ?? 0) <= this.#cancelledAt
              ? []
              : [{ change, made }];
          });
          if (kept.length === 0) return { outcome: 'unchanged', dropped: [] };
          return flush(
            this.now,
            kept.map((each) => each.change),
            kept.map((each) => each.made),
          );
        }),
      pace,
    );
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
   * said why (the web's `failedBeforeDraft`). Only once a flush that took
   * every change waiting has failed, so none goes untried.
   */
  #dropFailed() {
    const { error, changes } = this.queue.get();
    if (error !== null && changes.length > 0) this.queue.discard();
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
    return this.#reading.holding(this.queue.flush()).catch(() => {});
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
   * under them (#1251).
   */
  async settled(): Promise<void> {
    await this.#turning;
    await this.queue.flush().catch(() => {});
    await this.#whenIdle(
      () => true,
      () => this.#dropFailed(),
    );
    await pageSettled(this.#pageId, this.#reading);
  }

  /**
   * Cancel `cancel`, the page's Publish its ticks queued: what was ticked
   * before it is never saved after it, one a flush under way kept in the
   * queue included, what waits goes, and the Publish is cancelled in turn
   * with the page's flushes, after one under way, which may queue it again
   * just before (#695). A tick made after it, on the page as shown before,
   * is left out as it is saved, since the draft it left waits with no
   * Publish (`ticksOnDevice`).
   */
  stop<T>(cancel: () => Promise<T>): Promise<T> {
    const at = (this.#cancelledAt = ++clock);
    this.queue.discard();
    const cancelled = this.#reading.inTurn(this.#pageId, cancel);
    // What a flush under way kept, and what its failure said, go once it
    // has settled, where nothing made since waits with them.
    const before = () =>
      this.#cancelledAt === at &&
      this.queue.get().changes.every(({ on }) => on === null || (madeAt.get(on) ?? 0) <= at);
    void cancelled
      .catch(() => {})
      .then(() =>
        this.#whenIdle(before, () => {
          this.queue.discard();
          this.queue.forget();
        }),
      );
    return cancelled;
  }

  /** Once the last turn to the draft has flushed, and dropped what failed. */
  turned = (): Promise<void> => this.#turning;

  /** Gone with the session. */
  forget() {
    for (const end of this.#ends.splice(0)) end();
  }
}

/** Every flush of the page under way settled, those that start meanwhile included. */
async function pageSettled(pageId: string, reading: Pick<TicksLibrary, 'pageFlushing'>) {
  for (let flushing = reading.pageFlushing(pageId); flushing;) {
    await flushing.catch(() => {});
    const next = reading.pageFlushing(pageId);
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
 * Once what was ticked on the page `pageId` is saved, or failed to and
 * went, and its flushes settled: as the editor opens its draft.
 */
export async function readingSettled(
  pageId: string,
  reading: Pick<TicksLibrary, 'pageFlushing'>,
): Promise<void> {
  const kept = pages.get(pageId);
  if (kept) await kept.ticks.settled();
  else await pageSettled(pageId, reading);
}

/** Every page's ticks of `session` gone, or every page's without one. */
export function forgetPageTicks(session?: object): void {
  for (const [pageId, kept] of pages) {
    if (session !== undefined && kept.session !== session) continue;
    kept.ticks.forget();
    pages.delete(pageId);
  }
}
