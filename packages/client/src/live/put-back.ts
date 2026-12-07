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
  const backs: TakenTwice[] = [];
  for (const root of TEXT_ROOTS) {
    // Runs to put back into, each with the characters either side of it in `base`, if any.
    const found: (TakenTwice & { before: Id | null; after: Id | null })[] = [];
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
        found.push({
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
    for (let item = doc.getText(root)._start; item !== null; item = item.right) {
      if (item.deleted || !item.countable) continue;
      if (!(item.content instanceof Y.ContentString)) {
        // An embed isn't a character: it ends a run.
        last = { client: item.id.client, clock: item.id.clock };
        end(last, last);
        continue;
      }
      const text = item.content.str;
      for (let i = 0; i < text.length;) {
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
    if (found.length > 0) backs.push(...justTakenOut(found, now.getText(root), doc));
  }
  doc.destroy();
  return backs;
}

/**
 * Of `found`, the runs `text` holds nothing put in since `base` (`based`)
 * among or beside: between the characters either side of it there.
 */
function justTakenOut(
  found: readonly (TakenTwice & { before: Id | null; after: Id | null })[],
  text: Y.Text,
  based: Y.Doc,
): TakenTwice[] {
  const vector = Y.decodeStateVector(Y.encodeStateVector(based));
  // Each unit of `based`'s items by place in `text`, and where text put in since and still there starts.
  const places = new Map<string, number>();
  const added: number[] = [];
  let place = 0;
  for (let item = text._start; item !== null; item = item.right) {
    const { client, clock } = item.id;
    const known = vector.get(client) ?? 0;
    for (let i = 0; i < item.length; i++) {
      if (clock + i < known) places.set(`${client}:${clock + i}`, place + i);
      else if (!item.deleted && item.countable && (i === 0 || clock + i === known)) {
        added.push(place + i);
      }
    }
    place += item.length;
  }
  return found
    .filter(({ before, after }) => {
      const from = before ? (places.get(`${before.client}:${before.clock}`) ?? NaN) : -1;
      const to = after ? (places.get(`${after.client}:${after.clock}`) ?? NaN) : Infinity;
      // A place not found: nothing put back.
      if (Number.isNaN(from) || Number.isNaN(to)) return false;
      return !added.some((at) => at > from && at < to);
    })
    .map(({ root, at, text: chars }) => ({ root, at, text: chars }));
}

/**
 * Put `backs` into `doc`, each where its item was, which both changes
 * have taken out of it by now. Call within a transaction.
 */
export function putBack(doc: Y.Doc, backs: readonly TakenTwice[]): void {
  for (const { root, at, text } of backs) {
    const type = doc.getText(root);
    const place = Y.createAbsolutePositionFromRelativePosition(
      Y.createRelativePositionFromJSON({ item: at, assoc: 0 }),
      doc,
    );
    if (!place || place.type !== type) continue;
    type.insert(place.index, text);
  }
}
