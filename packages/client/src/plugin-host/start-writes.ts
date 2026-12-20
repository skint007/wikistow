/**
 * A plugin's start, made once a session for each version, where the app
 * starts it again in every document that shows it (#1469). The web starts a
 * plugin once: its `activate` runs in one place, and what it writes as it
 * starts is written once. On the phone each document, and each frame in it
 * that draws one of its views, runs its `activate` again, so the app makes
 * the writes of only the first start of a version, and answers every other
 * start's writes from it: the n-th write of a kind (`pages.create`, say) a
 * later start makes is answered as the first start's n-th of that kind was,
 * and not made again. One the first start never made is made, as no other
 * start made it. Reads are always answered afresh.
 *
 * A later start that makes a write before the first start has made its
 * counterpart waits for it, until the first start ends, or `waitMs` passes
 * without either, as when its document went before it could say so.
 */

/** The writes a start may make, of the page operations a plugin calls (`HostPages`). */
export const START_WRITES: ReadonlySet<string> = new Set([
  'pages.create',
  'pages.createFolder',
  'pages.saveDraft',
  'pages.saveDrafts',
  'pages.move',
  'pages.trash',
  'pages.relink',
]);

/** How long a later start waits for the first start's counterpart of a write. */
export const START_WAIT_MS = 5_000;

type FirstStart = {
  /** The first start's own ID, as its document numbers its starts. */
  start: string;
  /** Its writes so far, by kind, in the order it made them. */
  made: Map<string, Promise<unknown>[]>;
  ended: boolean;
  /** Told as it makes a write or ends: what later starts wait on. */
  waiting: Set<() => void>;
  /** How many writes of each kind each later start has made, by its ID. */
  counted: Map<string, Map<string, number>>;
};

export type StartWrites = {
  /**
   * Answer `call`, a write made by the start `start` of the plugin version
   * `version` (a key the app gives, such as the plugin's ID and installed
   * hash): `make` makes it, for the first start of that version, or for a
   * write of a later one the first start never made.
   */
  answer(
    version: string,
    start: string,
    call: string,
    make: () => Promise<unknown>,
  ): Promise<unknown>;
  /** The start `start` of `version` ended: its `activate` finished, failed, or its frame went. */
  ended(version: string, start: string): void;
  /** Forget `version`'s first start, so its next start is a first again, as when it is turned off. */
  forget(version: string): void;
};

export function startWrites({ waitMs = START_WAIT_MS }: { waitMs?: number } = {}): StartWrites {
  const firsts = new Map<string, FirstStart>();
  const tell = (first: FirstStart) => {
    for (const listener of [...first.waiting]) listener();
  };

  /** The first start's `index`-th write of `call`, once it has one; null once it can't. */
  const counterpart = (first: FirstStart, call: string, index: number) =>
    new Promise<Promise<unknown> | null>((resolve) => {
      const look = () => {
        const found = first.made.get(call)?.[index];
        if (found) return done(found);
        if (first.ended) return done(null);
      };
      const timer = setTimeout(() => done(null), waitMs);
      const done = (found: Promise<unknown> | null) => {
        clearTimeout(timer);
        first.waiting.delete(look);
        resolve(found);
      };
      first.waiting.add(look);
      look();
    });

  return {
    async answer(version, start, call, make) {
      let first = firsts.get(version);
      if (!first) {
        first = { start, made: new Map(), ended: false, waiting: new Set(), counted: new Map() };
        firsts.set(version, first);
      }
      if (first.start === start) {
        const made = make();
        // Its answer is each later start's, failure and all.
        made.catch(() => {});
        const kind = first.made.get(call) ?? [];
        kind.push(made);
        first.made.set(call, kind);
        tell(first);
        return made;
      }
      const counts = first.counted.get(start) ?? new Map<string, number>();
      first.counted.set(start, counts);
      const index = counts.get(call) ?? 0;
      counts.set(call, index + 1);
      const found = await counterpart(first, call, index);
      return found ?? make();
    },
    ended(version, start) {
      const first = firsts.get(version);
      if (!first) return;
      if (first.start === start) {
        first.ended = true;
        tell(first);
      } else first.counted.delete(start);
    },
    forget(version) {
      const first = firsts.get(version);
      if (!first) return;
      firsts.delete(version);
      first.ended = true;
      tell(first);
    },
  };
}
