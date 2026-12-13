// A change made in a copy of a session's document goes into it once its
// save lands (protocol section 5.10, **The document**), concurrent with what
// the person did meanwhile. Where both took text out of one run of a
// character, as `xx`, each can take out a different one of its characters,
// and Yjs takes out both: more than either meant (#1001). Said by Yjs items,
// so text either put in, and changes to other text, never count.
import * as Y from 'yjs';
import { coverage, TEXT_ROOTS, type ClockRange, type TextRoot } from './decode.ts';

/** Deleted items, by the client that made them: ranges of their clocks. */
export type Deletions = ReadonlyMap<number, readonly ClockRange[]>;

/** Characters to put back into `root`, where the item `at` was. */
export type TakenTwice = { root: TextRoot; at: { client: number; clock: number }; text: string };

/** Deletions by client, merged, so each lookup is a binary search. */
export function byClient(
  deleted: Iterable<{ client: number; clock: number; length: number }>,
): Map<number, ClockRange[]> {
  const lists = new Map<number, ClockRange[]>();
  for (const { client, clock, length } of deleted) {
    const list = lists.get(client) ?? [];
    list.push({ clock, length });
    lists.set(client, list);
  }
  return new Map([...lists].map(([client, ranges]) => [client, coverage(ranges)]));
}

// Whether the item at `clock` of `client` is among `deletions`, merged by `byClient`.
function holds(deletions: Deletions, client: number, clock: number): boolean {
  const ranges = deletions.get(client);
  if (!ranges) return false;
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const range = ranges[mid] as ClockRange;
    if (clock < range.clock) high = mid - 1;
    else if (clock >= range.clock + range.length) low = mid + 1;
    else return true;
  }
  return false;
}

type Id = { client: number; clock: number };

/** A run to put back into, with the characters of the base either side of it, if any. */
type Found = TakenTwice & { before: Id | null; after: Id | null };

/**
 * At most this many runs, and characters (UTF-16 units), are put back at
 * once: past either, as after a change of many scattered characters or of
 * a long run, none are, and Yjs's merge stays. So the change put back
 * stays small and quick to make, and always fits the one message of its
 * own it goes in.
 */
// Runs looked at for text put in beside them, at most: four times as many.
export const MOST_RUNS = 64;
export const MOST_CHARACTERS = 1024;

/**
 * What to put back into `now`, the document once a copy of it as `base`
 * (an update holding it) is in, which took out `theirs` while the person
 * took out `mine`, both of `base`'s characters: in each run of one
 * character repeated, as `base` reads, where both took some out, as many as
 * the smaller of the two took out, less those both took out, so the run
 * ends as short as the one that took out more would have made it. Counted
 * by code point. Only for a run whose characters were just taken out:
 * where `now` holds text put in since among or beside them, as when either
 * replaced one, there's no telling what each meant. Nothing else: runs only
 * one of them took from, deletions of other text, and runs `others` (other
 * windows, meanwhile) took any character from, whose deletion may have
 * meant the whole run, stay as Yjs merged them. Each set of deletions must
 * be merged as `byClient` merges.
 */
export function takenTwice(
  base: Uint8Array,
  now: Y.Doc,
  theirs: Deletions,
  mine: Deletions,
  others: Deletions = new Map(),
): TakenTwice[] {
  if (theirs.size === 0 || mine.size === 0) return [];
  const doc = new Y.Doc();
  Y.applyUpdate(doc, base);
  // Runs to put back into, each with the characters either side of it in `base`, if any.
  const backs: Found[] = [];
  // Past this many, none is put back (below), so reading stops.
  const tooMany = () => backs.length > MOST_RUNS * 4;
  for (const root of TEXT_ROOTS) {
    // The run being read: its character, how many of it each took out, and where the first went.
    const fresh = (before: Id | null) => ({
      text: '',
      theirs: 0,
      mine: 0,
      both: 0,
      others: false,
      at: null as Id | null,
      before,
    });
    let run = fresh(null);
    // The run ends before `after`, or at the text's end.
    const end = (after: Id | null, last: Id | null) => {
      const count = Math.min(run.theirs, run.mine) - run.both;
      if (run.at && count > 0 && !run.others) {
        backs.push({
          root,
          at: run.at,
          text: run.text.repeat(count),
          before: run.before,
          after,
        });
      }
      run = fresh(last);
    };
    let last: Id | null = null;
    for (let item = doc.getText(root)._start; item !== null && !tooMany(); item = item.right) {
      if (item.deleted || !item.countable) continue;
      if (!(item.content instanceof Y.ContentString)) {
        // An embed isn't a character: it ends a run.
        last = { client: item.id.client, clock: item.id.clock };
        end(last, last);
        continue;
      }
      const text = item.content.str;
      for (let i = 0; i < text.length && !tooMany();) {
        const units = (text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1;
        const point = text.slice(i, i + units);
        const at = { client: item.id.client, clock: item.id.clock + i };
        i += units;
        if (run.text !== point) {
          end(at, last);
          run.text = point;
        }
        const byTheirs = holds(theirs, at.client, at.clock);
        const byMine = holds(mine, at.client, at.clock);
        if (byTheirs) run.theirs++;
        if (byMine) run.mine++;
        if (byTheirs && byMine) run.both++;
        if (holds(others, at.client, at.clock)) run.others = true;
        if ((byTheirs || byMine) && !run.at) run.at = at;
        last = { client: at.client, clock: at.clock + units - 1 };
      }
    }
    end(null, last);
  }
  const vector = Y.decodeStateVector(Y.encodeStateVector(doc));
  doc.destroy();
  // Too many to look at each one's neighbourhood: left as Yjs merged them.
  if (tooMany()) return [];
  const due = backs.filter((run) => !putInBeside(now, vector, run));
  // Many runs or characters at once, as a change of many scattered
  // characters or a long run makes: left as Yjs merged them.
  const characters = due.reduce((sum, run) => sum + run.text.length, 0);
  if (due.length > MOST_RUNS || characters > MOST_CHARACTERS) return [];
  return due.map(({ root, at, text }) => ({ root, at, text }));
}

/**
 * Whether `now` holds text put in since the base (past `vector`), and still
 * there, among `run`'s characters or beside them: anywhere between the
 * nearest characters of the base either side of the run that are still
 * there. Walked from the run's first character taken out, item by item, so
 * only the run's own neighbourhood is read. Said so too where it can't
 * tell, so nothing is put back.
 */
function putInBeside(now: Y.Doc, vector: Map<number, number>, run: Found): boolean {
  try {
    const start = Y.getItem(now.store, Y.createID(run.at.client, run.at.clock));
    if (!(start instanceof Y.Item)) return true;
    return seenWalking(start, 1, run.after, vector) || seenWalking(start, -1, run.before, vector);
  } catch {
    return true;
  }
}

// Walking from `start` one way, whether text put in since the base, still
// there, comes before a character of the base still there at or past `bound`
// (none: the text's end), or the end.
function seenWalking(
  start: Y.Item,
  way: 1 | -1,
  bound: Id | null,
  vector: Map<number, number>,
): boolean {
  let passed = false;
  for (let item: Y.Item | null = start; item !== null; item = way > 0 ? item.right : item.left) {
    const { client, clock } = item.id;
    const holdsBound = bound !== null && bound.client === client && bound.clock >= clock;
    const boundAt = holdsBound && bound.clock < clock + item.length ? bound.clock - clock : -1;
    if (item.deleted || !item.countable) {
      if (boundAt >= 0) passed = true;
      continue;
    }
    const known = vector.get(client) ?? 0;
    for (let i = way > 0 ? 0 : item.length - 1; i >= 0 && i < item.length; i += way) {
      if (clock + i >= known) return true;
      if (i === boundAt) passed = true;
      // The run's own characters still there come first.
      if (passed) return false;
    }
  }
  return false;
}

/**
 * Put `backs` into `doc`, each where its item was, which both changes
 * have taken out of it by now. Call within a transaction.
 */
export function putBack(doc: Y.Doc, backs: readonly TakenTwice[]): void {
  // Each place found first, then filled from the last: runs side by side,
  // all of each taken out, put back in their order.
  const placed = backs.flatMap(({ root, at, text }) => {
    const type = doc.getText(root);
    const place = Y.createAbsolutePositionFromRelativePosition(
      Y.createRelativePositionFromJSON({ item: at, assoc: 0 }),
      doc,
    );
    return place && place.type === type ? [{ type, index: place.index, text }] : [];
  });
  for (const { type, index, text } of placed.toReversed()) type.insert(index, text);
}
