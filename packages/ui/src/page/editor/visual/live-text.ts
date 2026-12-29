// The visual editor's own edits, as they go into a live session's `body`
// (ADR 0015 decision 3, **Its own edits**): each run of lines it changed,
// as the smallest change in characters from the text it last took in, and,
// where someone else's change has reached `body` but not the editor yet,
// carried onto `body` as it is now by a character diff, so both people's
// typing stays. Every change starts and ends between whole characters,
// never inside an emoji's two halves, which Yjs would store as two U+FFFD.
import { diffChars, diffLines, type ChangeObject } from 'diff';
import type * as Y from 'yjs';
import { wordPieces } from './word-pieces';

/** A change to a text: delete `remove` UTF-16 units at `from`, then insert `insert` there. */
export type TextChange = {
  readonly from: number;
  readonly remove: number;
  readonly insert: string;
  /**
   * Where in `body` what it puts in goes, among what others put in between
   * the characters it's between (`Mapping.carry`): after all of that if not given.
   */
  readonly at?: number;
};

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;
/** Whether `at` falls between the two halves of a surrogate pair in `text`. */
const splits = (text: string, at: number) =>
  at > 0 && at < text.length && isHigh(text.charCodeAt(at - 1)) && isLow(text.charCodeAt(at));

// A diff of a few thousand characters takes a millisecond or two; one of
// very different texts grows with the square of their size, so it gives up
// after this long and the change goes in as one span.
const DIFF_MS = 50;

/**
 * Where `a` and `b` differ: the common start's length, and where each
 * one's common end begins, all between whole characters of both.
 */
function edges(a: string, b: string): { start: number; endA: number; endB: number } {
  const shortest = Math.min(a.length, b.length);
  let start = 0;
  while (start < shortest && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  while (start > 0 && (splits(a, start) || splits(b, start))) start--;
  while ((endA < a.length && splits(a, endA)) || (endB < b.length && splits(b, endB))) {
    endA++;
    endB++;
  }
  return { start, endA, endB };
}

/** The one span in which `before` and `after` differ, from `at` in a longer text, or null. */
function smallest(before: string, after: string, at: number): TextChange | null {
  if (before === after) return null;
  const { start, endA, endB } = edges(before, after);
  return { from: at + start, remove: endA - start, insert: after.slice(start, endB) };
}

/**
 * The changes that make `before` read `after`, each the smallest in
 * characters: by a character diff of the lines between the common start and
 * end, so text the editor didn't change, between or within its changes,
 * stays as it is in `body`, and others' changes there with it. Past
 * `DIFF_MS`, by lines, each run of lines that differ its smallest change;
 * failing that, one span.
 */
export function ownChanges(before: string, after: string): TextChange[] {
  const changes: TextChange[] = [];
  for (const change of changesOf(before, after)) {
    const moved = fromLineStart(before, change);
    // Only where it stays after the change before it, so they keep their order.
    const last = changes.at(-1);
    const end = last ? last.from + last.remove : 0;
    const ordered = !last || moved.from > end || (moved.from === end && last.remove > 0);
    changes.push(ordered ? moved : change);
  }
  return changes;
}

/**
 * `change`, if it only puts in a table's whole rows but starts partway
 * through one, as a diff puts a new row after the `| ` the next row starts
 * with, moved to that line's start: the same text, but someone else's
 * typing at the start of the next line stays there, not in the new line.
 */
// A line of a GFM table, as the visual editor writes one.
const isTableRow = (line: string) => /^[ \t]*\|.*\|[ \t]*\r?$/.test(line);

function fromLineStart(before: string, change: TextChange): TextChange {
  const { from, remove, insert } = change;
  // A line broken where it's typed, as a paste starting with one, stays as typed.
  if (remove !== 0 || !insert.includes('\n') || insert.startsWith('\n')) return change;
  let back = 0;
  while (
    back < insert.length &&
    from - back > 0 &&
    before[from - back - 1] !== '\n' &&
    before[from - back - 1] === insert[insert.length - back - 1]
  )
    back++;
  const at = from - back;
  if (back === 0 || (at > 0 && before[at - 1] !== '\n') || splits(before, at)) return change;
  const moved = before.slice(at, from) + insert.slice(0, insert.length - back);
  // Only a table's rows: elsewhere, as for a paste, the diff's place is as good.
  const rows = moved.endsWith('\n') && moved.split('\n').slice(0, -1).every(isTableRow);
  return rows ? { from: at, remove: 0, insert: moved } : change;
}

function changesOf(before: string, after: string): TextChange[] {
  if (before === after) return [];
  let { start, endA, endB } = edges(before, after);
  // Whole lines, which the line diff, if it comes to that, lines up.
  start = start === 0 ? 0 : before.lastIndexOf('\n', start - 1) + 1;
  const lineEnd = before.indexOf('\n', endA);
  const onward = (lineEnd < 0 ? before.length : lineEnd + 1) - endA;
  endA += onward;
  endB += onward;
  const was = before.slice(start, endA);
  const now = after.slice(start, endB);
  const changes: TextChange[] = [];
  let at = start;
  let removed = '';
  let added = '';
  const flush = (smallestOf: boolean) => {
    const change = smallestOf
      ? smallest(removed, added, at)
      : removed === '' && added === ''
        ? null
        : { from: at, remove: removed.length, insert: added };
    if (change) changes.push(change);
    at += removed.length;
    removed = '';
    added = '';
  };
  const byChars = diffChars(was, now, { timeout: DIFF_MS });
  const parts = byChars ?? diffLines(was, now, { timeout: DIFF_MS });
  if (!parts) {
    const change = smallest(was, now, start);
    return change ? [change] : [];
  }
  // Characters alike by chance, as the "r" of "world" and "there", are
  // left as they are: joining them into one change would undo what someone
  // else did to them meanwhile, which it can't see yet.
  for (const part of parts) {
    if (part.removed) removed += part.value;
    else if (part.added) added += part.value;
    else {
      flush(!byChars);
      at += part.value.length;
    }
  }
  flush(!byChars);
  return changes;
}

/**
 * A run of characters, as the text the editor took in (`held`) and `body`
 * now have them: in both, alike; in `held` only, which someone else took
 * out; or in `body` only, which someone else put in.
 */
type Piece = {
  readonly kind: 'same' | 'held' | 'body';
  readonly length: number;
  /** In `body` only, or in `held` only, by the editor's own writing rather than someone else's. */
  readonly mine?: true;
};

/** A stretch of `held`, and what it is in `body` now. */
type Segment = {
  readonly held: number;
  readonly heldEnd: number;
  readonly body: number;
  readonly bodyEnd: number;
  /** The same characters in both, or a change someone else made. */
  readonly same: boolean;
};

/** A change to `body` as Yjs tells it (`YTextEvent.delta`). */
export type Delta = readonly { insert?: unknown; delete?: number; retain?: number }[];

const lengthOf = (insert: unknown) => (typeof insert === 'string' ? insert.length : 1);

/** `pieces`, runs of a kind next to each other as one, none empty. */
function joined(pieces: readonly Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const piece of pieces) {
    if (piece.length === 0) continue;
    const last = out.at(-1);
    if (last?.kind === piece.kind && last.mine === piece.mine)
      out[out.length - 1] = { ...last, length: last.length + piece.length };
    else out.push(piece);
  }
  return out;
}

// Past this many runs, following each change costs more than the diff
// that then stands in for it, which is bounded in time.
const MAX_PIECES = 2_000;

/** Pieces read from the front, a part of one at a time, without copying the rest. */
class Cursor {
  readonly #pieces: readonly Piece[];
  #at = 0;
  /** What's left of the piece at `#at`. */
  #left: number;
  constructor(pieces: readonly Piece[]) {
    this.#pieces = pieces;
    this.#left = pieces[0]?.length ?? 0;
  }
  peek(): Piece | undefined {
    const piece = this.#pieces[this.#at];
    return piece && { ...piece, length: this.#left };
  }
  /** Up to `length` of the piece in front, as a piece of its own. */
  take(length: number): Piece {
    const piece = this.#pieces[this.#at] as Piece;
    const used = Math.min(length, this.#left);
    this.#left -= used;
    if (this.#left === 0) this.#left = this.#pieces[++this.#at]?.length ?? 0;
    return { ...piece, length: used };
  }
  left(): Piece[] {
    const piece = this.peek();
    return piece ? [piece, ...this.#pieces.slice(this.#at + 1)] : [];
  }
}

/**
 * How the text the editor took in, `held`, became `body`, which others'
 * changes reached since, from places in one to places in the other: exactly,
 * as Yjs told each change (`remote`) and the editor's own were written
 * (`afterOwn`); or, where that wasn't followed, by a character diff
 * (`between`). A diff matches characters that are merely alike, so one of
 * someone's replacements can line up with what it replaced. Their changes
 * are usually a few characters in one place, so only what lies between the
 * common start and end is compared; past `DIFF_MS` that's compared by
 * lines, and failing that, taken as replaced.
 */
export class Mapping {
  readonly #pieces: readonly Piece[];
  #cached: Segment[] | null = null;
  /** How long `held` and `body` are. */
  readonly heldLength: number;
  readonly bodyLength: number;

  private constructor(pieces: readonly Piece[]) {
    this.#pieces = joined(pieces);
    let held = 0;
    let body = 0;
    for (const piece of this.#pieces) {
      if (piece.kind !== 'body') held += piece.length;
      if (piece.kind !== 'held') body += piece.length;
    }
    this.heldLength = held;
    this.bodyLength = body;
  }

  /** `held` and `body` the same, `length` long. */
  static identity(length: number): Mapping {
    return new Mapping([{ kind: 'same', length }]);
  }

  /** `held` against `body` by a character diff, for when how one became the other wasn't followed. */
  static between(held: string, body: string): Mapping {
    const { start, endA, endB } = edges(held, body);
    const was = held.slice(start, endA);
    const now = body.slice(start, endB);
    const parts: ChangeObject<string>[] = (was === '' || now === ''
      ? null
      : (diffChars(was, now, { timeout: DIFF_MS }) ??
        diffLines(was, now, { timeout: DIFF_MS }))) ?? [
      { value: was, removed: true, added: false, count: 1 },
      { value: now, removed: false, added: true, count: 1 },
    ];
    const pieces: Piece[] = [{ kind: 'same', length: start }];
    for (const part of parts) {
      const kind = part.removed ? 'held' : part.added ? 'body' : 'same';
      pieces.push({ kind, length: part.value.length });
    }
    pieces.push({ kind: 'same', length: held.length - endA });
    return new Mapping(pieces);
  }

  /** `held` against `body` by lines and words, none the same by chance, or by the letters the person changed if `exact` (`wordPieces`). */
  static byWords(held: string, body: string, exact = false): Mapping {
    return new Mapping(wordPieces(held, body, exact));
  }

  /** The changes that make `held` into `body`, by the runs this tells apart, each without a last line break it leaves as it was. */
  changes(text: string, body: string): TextChange[] {
    const changes: TextChange[] = [];
    let [held, at] = [0, 0];
    let open: { from: number; remove: number; insert: string } | null = null;
    for (const { kind, length } of this.#pieces) {
      if (kind === 'same') open = null;
      else {
        if (!open) changes.push((open = { from: held, remove: 0, insert: '' }));
        if (kind === 'held') open.remove += length;
        else open.insert += body.slice(at, at + length);
      }
      if (kind !== 'body') held += length;
      if (kind !== 'held') at += length;
    }
    for (const [i, change] of changes.entries()) {
      const { from, remove, insert } = change;
      const [last = ''] = /\r?\n$/.exec(insert) ?? [];
      if (last && remove >= last.length && text.startsWith(last, from + remove - last.length))
        changes[i] = {
          from,
          remove: remove - last.length,
          insert: insert.slice(0, -last.length),
        };
    }
    return changes;
  }

  /** As it is with nothing of `held` from `from` to `to` in `body`: what's there was put in by others. */
  without(from: number, to: number): Mapping {
    const out: Piece[] = [];
    let held = 0;
    for (const piece of this.#pieces) {
      const { length } = piece;
      if (piece.kind !== 'same') out.push(piece);
      else {
        const [start, end] = [from, to].map((at) => Math.max(0, Math.min(length, at - held)));
        const [first = 0, last = 0] = [start, end];
        out.push({ kind: 'same', length: first });
        out.push({ kind: 'held', length: last - first }, { kind: 'body', length: last - first });
        out.push({ kind: 'same', length: length - last });
      }
      if (piece.kind !== 'body') held += length;
    }
    return new Mapping(out);
  }

  /**
   * As it is once someone else's change, `delta`, in places of `body`, went
   * into `body`: null once it has grown past `MAX_PIECES`, as so many
   * scattered changes would make following each one cost more than a diff.
   * With `first`, what's put in goes before what of `held` only lies there.
   */
  remote(delta: Delta, mine = false, first = false): Mapping | null {
    const own = mine ? ({ mine: true } as const) : {};
    const out: Piece[] = [];
    const rest = new Cursor(this.#pieces);
    // Take `length` of `body` from `rest`, as `take` says, with what of
    // `held` only lies within it or just before.
    const walk = (length: number, take: (piece: Piece, length: number) => void) => {
      let left = length;
      for (let piece = rest.peek(); piece; piece = rest.peek()) {
        if (first && left === 0) break;
        if (piece.kind === 'held') {
          out.push(rest.take(piece.length));
          continue;
        }
        if (left === 0) break;
        const used = Math.min(left, piece.length);
        take(rest.take(used), used);
        left -= used;
      }
    };
    for (const op of delta) {
      if (op.retain !== undefined) walk(op.retain, (piece) => out.push(piece));
      else if (op.delete !== undefined)
        // Alike, it's now in `held` only; theirs, it's gone.
        walk(op.delete, (piece, length) => {
          if (piece.kind === 'same') out.push({ kind: 'held', length, ...own });
        });
      else if (op.insert !== undefined) {
        // After what of `held` only lies here.
        while (!first && rest.peek()?.kind === 'held') out.push(rest.take(Infinity));
        out.push({ kind: 'body', length: lengthOf(op.insert), ...own });
      }
      if (out.length > MAX_PIECES) return null;
    }
    return Mapping.#bounded([...out, ...rest.left()]);
  }

  /**
   * As it is once `changes`, of `held`, went into `body` as `carry` carries
   * them, and the editor's text became `held` with them: what's put in is
   * in both, what's taken out alike goes from both, and what someone else
   * put in inside it stays in `body` only. Null past `MAX_PIECES`.
   */
  afterOwn(changes: readonly TextChange[]): Mapping | null {
    const out: Piece[] = [];
    const rest = new Cursor(this.#pieces);
    let at = 0;
    let body = 0;
    // Pieces up to `to` in `held`: kept, or, in a range taken out, only
    // what's someone else's in `body`. Theirs at the very end of a range
    // taken out waits for what comes after it.
    const upTo = (to: number, takenOut: boolean, before = Infinity) => {
      for (let piece = rest.peek(); piece; piece = rest.peek()) {
        if (piece.kind === 'body') {
          if (at === to && (takenOut || before <= body)) break;
          const taken = rest.take(at === to ? before - body : Infinity);
          out.push(taken);
          body += taken.length;
          continue;
        }
        if (at >= to) break;
        const used = Math.min(to - at, piece.length);
        const taken = rest.take(used);
        if (!takenOut) out.push(taken);
        if (piece.kind === 'same') body += used;
        at += used;
      }
    };
    for (const change of changes) {
      // Theirs just before an insertion's place comes before it, as `carry` puts it.
      upTo(change.from, false, change.at);
      out.push({ kind: 'same', length: change.insert.toWellFormed().length });
      upTo(change.from + change.remove, true);
      if (out.length > MAX_PIECES) return null;
    }
    return Mapping.#bounded([...out, ...rest.left()]);
  }

  static #bounded(pieces: readonly Piece[]): Mapping | null {
    const mapping = new Mapping(pieces);
    return mapping.#pieces.length > MAX_PIECES ? null : mapping;
  }

  /**
   * `held`, as `text` is, with the editor's own writing since (`remote`'s
   * `mine`) as `body`, now `body` has it, and how that became `body`: what
   * the editor shows of text it checked while it typed on, its typing where
   * `body` has it, others' changes since still to come.
   */
  withOwn(text: string, body: string): { text: string; map: Mapping } {
    let shown = '';
    const pieces: Piece[] = [];
    let [t, b] = [0, 0];
    for (const piece of this.#pieces) {
      const { length } = piece;
      if (piece.kind === 'same' || (piece.kind === 'body' && piece.mine)) {
        shown += body.slice(b, b + length);
        pieces.push({ kind: 'same', length });
      } else if (piece.kind === 'held' && !piece.mine) {
        shown += text.slice(t, t + length);
        pieces.push({ kind: 'held', length });
      } else if (piece.kind === 'body') pieces.push({ kind: 'body', length });
      if (piece.kind !== 'body') t += length;
      if (piece.kind !== 'held') b += length;
    }
    return { text: shown, map: new Mapping(pieces) };
  }

  get #segments(): Segment[] {
    if (this.#cached) return this.#cached;
    const segments: Segment[] = [];
    let held = 0;
    let body = 0;
    for (const piece of this.#pieces) {
      const heldEnd = held + (piece.kind === 'body' ? 0 : piece.length);
      const bodyEnd = body + (piece.kind === 'held' ? 0 : piece.length);
      segments.push({ held, heldEnd, body, bodyEnd, same: piece.kind === 'same' });
      held = heldEnd;
      body = bodyEnd;
    }
    return (this.#cached = segments);
  }

  /**
   * Where `at`, a place in `held`, is in `body`: in text both have, the
   * same place there; in text someone else took out, where it was; after
   * what they added just before it.
   */
  toBody(at: number): number {
    for (const segment of this.#segments) {
      if (at < segment.held || at >= segment.heldEnd) continue;
      return segment.same ? segment.body + (at - segment.held) : segment.body;
    }
    return this.bodyLength;
  }

  /** Where `at`, a place in `body`, is in `held`: as `toBody`, the other way. */
  toHeld(at: number): number {
    for (const segment of this.#segments) {
      if (at < segment.body || at >= segment.bodyEnd) continue;
      return segment.same ? segment.held + (at - segment.body) : segment.held;
    }
    return this.heldLength;
  }

  /** Whether the character at `at` in `held` is in `body` too. */
  has(at: number): boolean {
    return this.hasAny(at, at + 1);
  }

  /** Whether any of `held` from `from` to `to` is in `body` too. */
  hasAny(from: number, to: number): boolean {
    return this.#segments.some(({ same, held, heldEnd }) => same && held < to && from < heldEnd);
  }

  /** Whether `body` has all of `held` from `from` to `to`, with nothing put in between. */
  keeps(from: number, to: number): boolean {
    if (from === to) return true;
    return this.#segments.some(({ same, held, heldEnd }) => same && held <= from && to <= heldEnd);
  }

  /**
   * `changes`, of `held`, carried onto `body`: each deletes only characters
   * both have, alike by this mapping, so what someone else added inside it
   * stays and what they took out isn't taken out again, and inserts where
   * its start is there.
   * In order, none overlapping another, each between whole characters.
   */
  carry(changes: readonly TextChange[]): TextChange[] {
    const carried: TextChange[] = [];
    for (const change of changes) {
      const end = change.from + change.remove;
      const at = change.at ?? this.toBody(change.from);
      const deletes: { from: number; to: number }[] = [];
      for (const segment of this.#segments) {
        if (!segment.same || segment.heldEnd <= change.from || segment.held >= end) continue;
        const from = segment.body + Math.max(change.from, segment.held) - segment.held;
        const to = segment.body + Math.min(end, segment.heldEnd) - segment.held;
        if (to > from) deletes.push({ from, to });
      }
      // The insertion with the first deletion it touches, the rest alone.
      let inserted = false;
      for (const { from, to } of deletes) {
        const here: boolean = !inserted && from === at;
        carried.push({ from, remove: to - from, insert: here ? change.insert : '' });
        inserted ||= here;
      }
      if (!inserted && change.insert !== '') {
        carried.push({ from: at, remove: 0, insert: change.insert });
      }
    }
    // In order of place; an insertion before a deletion at the same place.
    return carried
      .map((change, i) => ({ change, i }))
      .toSorted((x, y) => x.change.from - y.change.from || x.i - y.i)
      .map(({ change }) => change);
  }
}

/** `text` with `changes`, in order and none overlapping, made. */
export function applyTo(text: string, changes: readonly TextChange[]): string {
  let out = '';
  let at = 0;
  for (const change of changes) {
    out += text.slice(at, change.from) + change.insert.toWellFormed();
    at = change.from + change.remove;
  }
  return out + text.slice(at);
}

/** Make `changes`, in order and none overlapping, to `text`: from the last, so each place holds. */
export function putInto(text: Y.Text, changes: readonly TextChange[]): void {
  for (const change of changes.toReversed()) {
    if (change.remove > 0) text.delete(change.from, change.remove);
    const insert = change.insert.toWellFormed();
    if (insert !== '') text.insert(change.from, insert);
  }
}
