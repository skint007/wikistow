import { Fragment, Slice, type Node } from '@milkdown/kit/prose/model';
import type { Transaction } from '@milkdown/kit/prose/state';
import { Transform } from '@milkdown/kit/prose/transform';
import { normalizeIdentifier } from 'micromark-util-normalize-identifier';
import { withoutEndBreaks } from './config';
import { mapFromOutside } from './plugins';
import { BLOCK_TIMED, withLf } from './fidelity';
import { inText, spansOf, type Span } from './sources';

// Text from outside taken into the visual editor a block at a time (ADR
// 0015 decision 3, step 2): only the top-level blocks a change touches are
// read again, with those beside them, as a paste is, not the whole page.

/** A run of a document's top-level blocks that writes as something, and where it is in the page. */
export type Run = {
  /** Its first block, by index, and how many it has. */
  readonly first: number;
  readonly count: number;
  readonly from: number;
  readonly to: number;
};

/** Top-level blocks to put in place of some of a document's, and where every block then is. */
export type Taken = {
  /** The blocks replaced: `count` from the one at index `first`. */
  readonly first: number;
  readonly count: number;
  /** What replaces them, as read from the text taken in. */
  readonly nodes: readonly Node[];
  /** Where each top-level block of the document then is in that text. */
  readonly spans: readonly (Span | null)[];
};

/** `doc` with no link's `id`, which each reading gives anew: two readings of the same text are then the same. */
export function unnumbered(doc: Node): Node {
  const type = doc.type.schema.marks['link'];
  if (!type) return doc;
  const tr = new Transform(doc);
  doc.descendants((node, pos) => {
    const link = type.isInSet(node.marks);
    if (link && link.attrs['id'] !== null)
      tr.addMark(pos, pos + node.nodeSize, type.create({ ...link.attrs, id: null }));
  });
  return tr.doc;
}

const linkOf = (node: Node | null | undefined) =>
  node?.marks.find((mark) => mark.type.name === 'link');

// `next` from `b` to `bEnd`, to stand for `doc` from `a` to `aEnd`, with
// each link running on past either end given the id it has there in `doc`,
// so text changed inside a link leaves it one. Null if one link of `next`
// runs past both ends where `doc` has two, or two where `doc` has one:
// they've been joined or split, which an edit between them can't do.
function inPlace(doc: Node, next: Node, [a, aEnd]: Range, [b, bEnd]: Range): Slice | null {
  const ids = new Map<unknown, unknown>();
  for (const [kept, read] of [
    [doc.resolve(a).nodeBefore, next.resolve(b).nodeBefore],
    [doc.resolve(aEnd).nodeAfter, next.resolve(bEnd).nodeAfter],
  ]) {
    const [mine, theirs] = [linkOf(kept), linkOf(read)];
    if (!mine || !theirs) continue;
    const [id, as] = [theirs.attrs['id'], mine.attrs['id']];
    const had = ids.get(id);
    if (had !== undefined ? had !== as : [...ids.values()].includes(as)) return null;
    ids.set(id, as);
  }
  if (ids.size === 0) return next.slice(b, bEnd);
  const tr = new Transform(next);
  next.nodesBetween(b, bEnd, (node, pos) => {
    const link = linkOf(node);
    const id = link && ids.get(link.attrs['id']);
    if (!link || id === undefined) return;
    const [from, to] = [Math.max(pos, b), Math.min(pos + node.nodeSize, bEnd)];
    tr.addMark(from, to, link.type.create({ ...link.attrs, id }));
  });
  return tr.doc.slice(b, bEnd);
}

type Range = readonly [from: number, to: number];

/** Part of a document, from `from` to `to`, and what goes in its place. */
export type Edit = { readonly from: number; readonly to: number; readonly slice: Slice };

// Where `mine` and `read`, with no link ids, differ in `content`: the
// range in each, null if they don't.
function differing(mine: Node, read: Node): [Range, Range] | null {
  const start = mine.content.findDiffStart(read.content);
  const end = mine.content.findDiffEnd(read.content);
  if (start === null || !end) return null;
  let { a, b } = end;
  const overlap = start - Math.min(a, b);
  if (overlap > 0) [a, b] = [a + overlap, b + overlap];
  return [
    [start, a],
    [start, b],
  ];
}

// The edits, each of whole nodes or of a textblock's inline content, that
// make `mine`'s content, from `at`, `read`'s, from `from`: `doc` and `next`
// are `mine` and `read` with their links' ids. Children the same at either
// end are left, and so are those the same in both between them
// (`alikeIn`). Between those, children of the same kind each side are
// changed inside, from either end, and those left go in whole. Each fits
// as it is, so nothing is made that neither has. A textblock's change
// goes in apart around text both have, while `budget` lasts (`apart`).
function closed(
  [doc, mine, at]: readonly [Node, Node, number],
  [next, read, from]: readonly [Node, Node, number],
  edits: Edit[],
  budget: Budget,
) {
  if (mine.isTextblock) {
    const range = differing(mine, read);
    if (!range) return;
    const parts = apart([doc, mine], [next, read], range[0], range[1], budget);
    // Links joined: all it holds, as read.
    if (parts)
      for (const { from, to, slice } of parts) edits.push({ from: at + from, to: at + to, slice });
    else edits.push({ from: at, to: at + mine.content.size, slice: next.slice(0) });
    return;
  }
  let [first, endA, endB] = [0, mine.childCount, read.childCount];
  while (first < endA && first < endB && mine.child(first).eq(read.child(first))) first++;
  while (endA > first && endB > first && mine.child(endA - 1).eq(read.child(endB - 1))) {
    endA--;
    endB--;
  }
  // Where each child starts.
  const starts = (node: Node, start: number) => {
    const places = [start];
    node.forEach((child) => places.push((places.at(-1) ?? start) + child.nodeSize));
    return places;
  };
  const [inMine, inRead] = [starts(mine, at), starts(read, from)];
  const ends = alikeIn(mine, read, first, endA, endB);
  ends.push([endA, endB]);
  let [i, j] = [first, first];
  for (const [stop, stopB] of ends) {
    between([doc, mine, inMine], [next, read, inRead], [i, stop], [j, stopB], edits, budget);
    [i, j] = [stop + 1, stopB + 1];
  }
}

// The edits for `mine`'s children from `i` to `endA`, and `read`'s from
// `j` to `endB`, each child placed as `inMine` and `inRead` say (`closed`).
function between(
  [doc, mine, inMine]: readonly [Node, Node, readonly number[]],
  [next, read, inRead]: readonly [Node, Node, readonly number[]],
  [i, endA]: Range,
  [j, endB]: Range,
  edits: Edit[],
  budget: Budget,
) {
  const place = (places: readonly number[], k: number) => places[k] ?? 0;
  const alike = (k: number, l: number) =>
    !mine.child(k).isLeaf && mine.child(k).sameMarkup(read.child(l));
  const inside = (k: number, l: number, into: Edit[]) =>
    closed(
      [doc.child(k), mine.child(k), place(inMine, k) + 1],
      [next.child(l), read.child(l), place(inRead, l) + 1],
      into,
      budget,
    );
  // From either end in turn, so one put in between goes in whole.
  const last: Edit[][] = [];
  for (let moved = true; moved;) {
    moved = false;
    if (i < endA && j < endB && alike(i, j)) {
      inside(i, j, edits);
      [i, j, moved] = [i + 1, j + 1, true];
    }
    if (i < endA && j < endB && alike(endA - 1, endB - 1)) {
      [endA, endB, moved] = [endA - 1, endB - 1, true];
      const part: Edit[] = [];
      inside(endA, endB, part);
      last.push(part);
    }
  }
  const whole = (k: number, endK: number, l: number, endL: number) =>
    edits.push({
      from: place(inMine, k),
      to: place(inMine, endK),
      slice: new Slice(Fragment.fromArray(next.content.content.slice(l, endL)), 0, 0),
    });
  // As many each side: each changed inside if of the same kind, else put
  // in in its place, so a paragraph between two made headings keeps what
  // it holds.
  if (endA - i === endB - j)
    for (let k = 0; k < endA - i; k++) {
      if (alike(i + k, j + k)) inside(i + k, j + k, edits);
      else whole(i + k, i + k + 1, j + k, j + k + 1);
    }
  else if (i < endA || j < endB) whole(i, endA, j, endB);
  for (const part of last.toReversed()) for (const edit of part) edits.push(edit);
}

/**
 * The edits, in order, that make `doc` show as `next`, a reading of other
 * text, links they change inside keeping their ids; null if they show the
 * same. One, where the characters that differ can simply be replaced; but
 * ProseMirror fits a slice open inside a node into what's there, which can
 * make nodes neither has: a row a table takes in where the blank line after
 * it went came as a second table, with an empty header and row. And one
 * over a whole block puts that block in again, though nobody changed it:
 * a header-only table was then mended with a row as one a change reached
 * (#901), and a cursor in it went to its edge. There, each edit is of whole
 * nodes, or inside a textblock, so the rest of the document, and what's
 * mapped through the change, stays where it was.
 */
export function replacement(doc: Node, next: Node): readonly Edit[] | null {
  // The line breaks a block ends with are left: Markdown can't end a block
  // with one, so `next`, read from it, never has them, and what's typed
  // after one Shift+Enter put in went on the line before (#889). They're
  // only at a block's end, so leaving them out moves nothing before them.
  const bare = withoutEndBreaks(doc);
  // Where they were, in the document without them.
  const held: number[] = [];
  bare.mapping.maps.forEach((map, i) =>
    map.forEach((_from, _to, at) => held.push(bare.mapping.slice(i + 1).map(at, -1))),
  );
  const edits = within(bare.doc, next, held);
  if (edits.length === 0) return null;
  // Back in `doc`, each edit ends before the breaks where it ends at them.
  const back = bare.mapping.invert();
  return edits.map(({ from, to, slice }) => ({
    from: back.map(from, -1),
    to: back.map(to, -1),
    slice,
  }));
}

// The edits that make `doc` `next`, as `replacement` says: one, if it's
// over no whole block, nor where line breaks a block ended with were
// (`held`) other than in that block's text, which it would take out or
// leave in a block it put in.
function within(doc: Node, next: Node, held: readonly number[]): Edit[] {
  const mine = unnumbered(doc);
  const read = unnumbered(next);
  const range = differing(mine, read);
  if (!range) return [];
  const [[a, aEnd], [b, bEnd]] = range;
  const budget: Budget = { pairs: PAIRS_MAX };
  const [$a, $aEnd, $b] = [mine.resolve(a), mine.resolve(aEnd), read.resolve(b)];
  const inText = $a.parent.isTextblock && $a.sameParent($aEnd) && $b.sameParent(read.resolve(bEnd));
  // Inside one textblock: apart, either side of text both have (`apart`).
  if (inText) {
    const [start, startB] = [$a.start(), $b.start()];
    const parts = apart(
      [doc.resolve(a).parent, $a.parent],
      [next.resolve(b).parent, $b.parent],
      [a - start, aEnd - start],
      [b - startB, bEnd - startB],
      budget,
    );
    if (parts)
      return parts.map(({ from, to, slice }) => ({ from: start + from, to: start + to, slice }));
  }
  let whole = false;
  if (!inText)
    mine.nodesBetween(a, aEnd, (node, pos) => {
      whole ||= node.isBlock && pos >= a && pos + node.nodeSize <= aEnd;
      return !whole;
    });
  const over = !inText && held.some((place) => a <= place && place <= aEnd);
  const fits = () => new Transform(mine).replace(a, aEnd, read.slice(b, bEnd)).doc.eq(read);
  const one = () => {
    const slice = fits() ? inPlace(doc, next, range[0], range[1]) : null;
    return slice && [{ from: a, to: aEnd, slice }];
  };
  const single = !whole && !over && one();
  if (single) return single;
  const closedEdits = (budget: Budget) => {
    const edits: Edit[] = [];
    closed([doc, mine, 0], [next, read, 0], edits, budget);
    return edits;
  };
  let edits = closedEdits(budget);
  // Too many apart: each textblock's change whole, as one each.
  if (edits.length > EDITS_MAX) edits = closedEdits({ pairs: 0 });
  if (edits.length <= EDITS_MAX) return edits;
  // So many, each mapped through the rest, would hold up the editor for
  // seconds: one, as before blocks were kept, if it can be, else the
  // top-level blocks from the first that differs to the last put in whole.
  const joined = (whole || over) && one();
  if (joined) return joined;
  let [first, endA, endB] = [0, mine.childCount, read.childCount];
  while (first < endA && first < endB && mine.child(first).eq(read.child(first))) first++;
  while (endA > first && endB > first && mine.child(endA - 1).eq(read.child(endB - 1))) {
    endA--;
    endB--;
  }
  let [from, to] = [0, 0];
  for (let i = 0; i < endA; i++) {
    if (i === first) from = to;
    to += mine.child(i).nodeSize;
  }
  const blocks = Fragment.fromArray(next.content.content.slice(first, endB));
  return [{ from: first === endA ? to : from, to, slice: new Slice(blocks, 0, 0) }];
}

/**
 * The edits that make a textblock's inline content, `mine` from `a` to
 * `aEnd`, what `read` has from `b` to `bEnd`, the slices from `doc` and
 * `next`, `mine` and `read` with their links' ids (`inPlace`): one on each
 * side of a run of text both have, if it's certain that run stayed, else
 * one over it all. A place in that run then stays where it was, as the
 * person's cursor or where files uploading go, not at the edge of one edit
 * over both of someone else's changes (#1056). Null if links were joined
 * or split (`inPlace`).
 */
function apart(
  [doc, mine]: readonly [Node, Node],
  [next, read]: readonly [Node, Node],
  [a, aEnd]: Range,
  [b, bEnd]: Range,
  budget: Budget,
): Edit[] | null {
  const one = () => {
    const slice = inPlace(doc, next, [a, aEnd], [b, bEnd]);
    return slice && [{ from: a, to: aEnd, slice }];
  };
  // Only put in, or only taken out: no text between changes to keep.
  if (a === aEnd || b === bEnd) return one();
  // A little of the text the same at either end too: where they differ
  // starts and ends as early and late as can be, which can cut into text
  // they share, as the `M` and `ing` of `Meeting` when `My ` goes before it
  // and `this evening` after it. Whole characters, never from between the
  // halves of one.
  const [same, sameAfter] = [Math.min(a, b), mine.content.size - aEnd];
  let [before, after] = [Math.min(EDGE, same), Math.min(EDGE, sameAfter)];
  // And on to where a word ends, if one does soon: an edge inside one
  // would count as where it ends (`slid`).
  const inside = (at: number) => wordyAt(mine, at - 1) && wordyAt(mine, at);
  while (before < Math.min(same, EDGE_WORD) && inside(a - before)) before++;
  while (after < Math.min(sameAfter, EDGE_WORD) && inside(aEnd + after)) after++;
  if (before < same && secondHalfAt(mine, a - before)) before++;
  if (after < sameAfter && secondHalfAt(mine, aEnd + after)) after++;
  const [from, to] = [a - before, aEnd + after];
  const [fromB, toB] = [b - before, bEnd + after];
  const pairs: [Range, Range][] = [];
  // Of the runs both have, only those reaching where they differ count:
  // the text the same at either end is no run of its own.
  const differ: Range = [before, before + aEnd - a];
  const differB: Range = [before, before + bEnd - b];
  if (!partsOf(mine, read, [from, to], [fromB, toB], [differ, differB], pairs, budget))
    return one();
  if (!pairs.length) return one();
  const edits: Edit[] = [];
  const check = new Transform(doc);
  for (const [range, rangeB] of pairs.toReversed()) {
    const slice = inPlace(doc, next, range, rangeB);
    if (!slice) return one();
    edits.unshift({ from: range[0], to: range[1], slice });
    check.replace(range[0], range[1], slice);
  }
  // The parts put in make what was read, its links each where they are, or
  // it's one after all: text kept between two links read may still be in
  // one, which no id says.
  const made = check.doc;
  return unnumbered(made).eq(read) && linksSame(made, next) ? edits : one();
}

// How far past where two blocks differ the text they share is compared
// (`apart`), and how far, at most, to reach the end of a word there.
const EDGE = 32;
const EDGE_WORD = 64;

// Whether the character at `at`, in `block`'s content, is of a word (`wordy`).
function wordyAt(block: Node, at: number): boolean {
  if (at < 0 || at >= block.content.size) return false;
  const { node, offset } = block.childAfter(at);
  return !!node?.isText && wordy(pointAt(node.text ?? '', at - offset));
}

// Whether `at`, in `block`'s content, is between the halves of a character of two code units.
function secondHalfAt(block: Node, at: number): boolean {
  const unit = block.textBetween(at, at + 1).charCodeAt(0);
  return unit >= 0xdc00 && unit <= 0xdfff;
}

/** What a replacement may yet spend comparing text to split its edits (`partsOf`). */
type Budget = { pairs: number };

// Whether `a` and `b`, textblocks, have their links over the same text,
// each told from the next by its id.
function linksSame(a: Node, b: Node): boolean {
  const runs = (block: Node) => {
    const found: number[] = [];
    let last: unknown;
    block.forEach((child, offset) => {
      const link = linkOf(child);
      const id: unknown = link ? (link.attrs['id'] ?? link) : undefined;
      const end = offset + child.nodeSize;
      if (link && id === last && found.at(-1) === offset) found.splice(-1, 1, end);
      else if (link) found.push(offset, end);
      last = id;
    });
    return found;
  };
  const [ours, theirs] = [runs(a), runs(b)];
  return ours.length === theirs.length && ours.every((at, i) => at === theirs[i]);
}

// A run of text this long, at least, found once each side, is text both
// have, which stayed: shorter, as a letter two words share, it can't be told.
const RUN_MIN = 3;

/**
 * `pairs` with the parts, in order, of `mine` from `a` to `aEnd` and of
 * `read` from `b` to `bEnd` that differ, between the runs of text both
 * have, as long as it can be, each found once each side (`RUN_MIN`). False
 * if what's between holds an inline node with content, whose places aren't
 * one each, or the two are too long to compare (`budget`).
 */
function partsOf(
  mine: Node,
  read: Node,
  [a, aEnd]: Range,
  [b, bEnd]: Range,
  differ: readonly [Range, Range],
  pairs: [Range, Range][],
  budget: Budget,
): boolean {
  // No run fits, or comparing them costs more than is left (`sharedRun`).
  const [n, m] = [aEnd - a, bEnd - b];
  if (n < RUN_MIN || m < RUN_MIN || n * m > budget.pairs) return false;
  const known = new Map<string, number>();
  const [ours, theirs] = [unitsOf(mine, a, aEnd, known), unitsOf(read, b, bEnd, known)];
  // The characters just outside what's compared, which say where a word there ends.
  const outside = (block: Node, at: number) =>
    (at >= 0 && at < block.content.size ? unitsOf(block, at, at + 1, known)?.[0] : undefined) ?? -1;
  const beside: Range = [outside(mine, a - 1), outside(mine, aEnd)];
  const besideB: Range = [outside(read, b - 1), outside(read, bEnd)];
  if (!ours || !theirs) return false;
  const parts: [Range, Range][] = [];
  const split = (i: number, endI: number, j: number, endJ: number) => {
    const run = sharedRun(ours, theirs, [i, endI], [j, endJ], differ, [beside, besideB], budget);
    if (!run) {
      // Without what it starts and ends with the same, as the edges
      // compared past where they differ (`apart`).
      while (i < endI && j < endJ && ours[i] === theirs[j]) [i, j] = [i + 1, j + 1];
      while (endI > i && endJ > j && ours[endI - 1] === theirs[endJ - 1])
        [endI, endJ] = [endI - 1, endJ - 1];
      if (i < endI || j < endJ)
        parts.push([
          [i, endI],
          [j, endJ],
        ]);
      return;
    }
    const [at, atB, length] = run;
    split(i, at, j, atB);
    split(at + length, endI, atB + length, endJ);
  };
  split(0, ours.length, 0, theirs.length);
  // Each part slid along the text the same beside it to where it's least
  // inside a word (`slid`), between the parts beside it.
  let [lo, loB] = [0, 0];
  parts.forEach((part, k) => {
    const after = parts[k + 1];
    const [hi, hiB] = after ? [after[0][0], after[1][0]] : [ours.length, theirs.length];
    const [[i, endI], [j, endJ]] = slid(ours, theirs, part, [lo, hi], [loB, hiB], beside);
    pairs.push([
      [a + i, a + endI],
      [b + j, b + endJ],
    ]);
    [lo, loB] = [endI, endJ];
  });
  return true;
}

/**
 * `part`, where `ours` and `theirs` differ, moved along the text the same
 * on either side of it, within `ours` from `lo` to `hi` and `theirs` from
 * `loB` to `hiB`, to where its ends in `ours` are least inside a word: the
 * same change, as `My ` put in before `Meeting` is `y M` after its `M`,
 * but there it leaves a selection of `Meeting` as it was. Only what's put
 * in or taken out alone can move: a part changed on both sides ends where
 * the two differ.
 */
function slid(
  ours: readonly number[],
  theirs: readonly number[],
  [[i, endI], [j, endJ]]: readonly [Range, Range],
  [lo, hi]: Range,
  [loB, hiB]: Range,
  beside: Range,
): [Range, Range] {
  const at = (units: readonly number[], k: number) => units[k] ?? -1;
  // Ends in `ours` not inside a word count.
  const score = (start: number, end: number) =>
    [start, end].filter((p) => !inWord(ours, p, beside)).length;
  const back = (k: number) => {
    const [x, xEnd, y, yEnd] = [i - k, endI - k, j - k, endJ - k];
    const last = (units: readonly number[], from: number, to: number) =>
      at(units, to > from ? to - 1 : from - 1);
    return (
      x > lo &&
      y > loB &&
      at(ours, x - 1) === at(theirs, y - 1) &&
      last(ours, x, xEnd) === last(theirs, y, yEnd)
    );
  };
  const on = (k: number) => {
    const [x, xEnd, y, yEnd] = [i + k, endI + k, j + k, endJ + k];
    const first = (units: readonly number[], from: number, to: number) =>
      at(units, to > from ? from : to);
    return (
      xEnd < hi &&
      yEnd < hiB &&
      at(ours, xEnd) === at(theirs, yEnd) &&
      first(ours, x, xEnd) === first(theirs, y, yEnd)
    );
  };
  // The nearest of those as good as can be.
  let [best, most] = [0, score(i, endI)];
  const consider = (k: number) => {
    const there = score(i + k, endI + k);
    if (there > most || (there === most && Math.abs(k) < Math.abs(best))) [best, most] = [k, there];
  };
  for (let k = 1; back(k - 1); k++) consider(-k);
  for (let k = 1; on(k - 1); k++) consider(k);
  return [
    [i + best, endI + best],
    [j + best, endJ + best],
  ];
}

/**
 * `node`'s inline content from `from` to `to`, one number a place: a
 * character with its marks, or an inline leaf, as an image or line break,
 * the same for those the same, each mark set and leaf numbered as `known`
 * has it, by what it writes as JSON. Null if it holds an inline node with
 * content.
 */
function unitsOf(
  node: Node,
  from: number,
  to: number,
  known: Map<string, number>,
): number[] | null {
  const units: number[] = [];
  let flat = true;
  const idOf = (key: string) => {
    const found = known.get(key);
    if (found !== undefined) return found;
    known.set(key, known.size);
    return known.size - 1;
  };
  node.nodesBetween(from, to, (child, pos) => {
    if (!flat || !child.isInline) return flat;
    if (child.isText) {
      const set = idOf(`marks:${JSON.stringify(child.marks.map((mark) => mark.toJSON()))}`);
      const text = child.text ?? '';
      for (let p = Math.max(from, pos); p < Math.min(to, pos + child.nodeSize); p++)
        units.push(set * UNIT + pointAt(text, p - pos));
    } else if (child.isLeaf) units.push(-1 - idOf(`leaf:${JSON.stringify(child.toJSON())}`));
    else flat = false;
    return false;
  });
  return flat ? units : null;
}

// Whether a unit is of a word: a letter, a mark on one, a digit or `_`.
const wordy = (unit: number) =>
  unit >= 0 && /[\p{L}\p{M}\p{N}_]/u.test(String.fromCodePoint(Math.floor((unit % UNIT) / 2)));

// Whether `at`, in `units`, is inside a word, `beside` the units just
// before and after them all.
function inWord(units: readonly number[], at: number, [before, after]: Range): boolean {
  const unit = (k: number) => (k < 0 ? before : k >= units.length ? after : (units[k] ?? -1));
  return wordy(unit(at - 1)) && wordy(unit(at));
}

// A character a place (`pointAt`): past every one.
const UNIT = 0x220000;

// The character `text` has at `at`, a UTF-16 code unit, as a number: each
// half of a pair as its whole code point, first or second, so two pairs'
// halves are the same only where both are, and no run both have starts
// or ends inside one, as one whose first half they share.
function pointAt(text: string, at: number): number {
  const unit = text.charCodeAt(at);
  const pair = (start: number) => {
    const point = text.codePointAt(start) ?? unit;
    return point > 0xffff ? point * 2 + (start === at ? 0 : 1) : unit * 2;
  };
  if (unit >= 0xd800 && unit <= 0xdbff) return pair(at);
  if (unit >= 0xdc00 && unit <= 0xdfff && at > 0) return pair(at - 1);
  return unit * 2;
}

/**
 * The longest run `ours` from `i` to `endI` and `theirs` from `j` to
 * `endJ` both have, found once in each, as where it starts in each and
 * its length; null if none is at least `RUN_MIN` long, or comparing them
 * would cost more than `budget` has left. Of runs as long, the first found
 * once in each.
 */
function sharedRun(
  ours: readonly number[],
  theirs: readonly number[],
  [i, endI]: Range,
  [j, endJ]: Range,
  [[differ, differEnd], [differB, differEndB]]: readonly [Range, Range],
  [beside, besideB]: readonly [Range, Range],
  budget: Budget,
): [number, number, number] | null {
  const [n, m] = [endI - i, endJ - j];
  if (n < RUN_MIN || m < RUN_MIN) return null;
  // Wholly beside where they differ, in either, nothing here counts.
  if (endI <= differ || i >= differEnd || endJ <= differB || j >= differEndB) return null;
  // Comparing each with each; each run tried is paid for as it's looked for (`once`).
  if (n * m > budget.pairs) return null;
  budget.pairs -= n * m;
  // Whether `k` in `ours`, and where it is in `theirs` along a run `offset`
  // further on, is inside a word in either: the same text can end a word
  // in one and not the other, as `Ann` of `Ann now` and of `Anna`.
  const inside = (k: number, offset: number) =>
    inWord(ours, k, beside) || inWord(theirs, k + offset, besideB);
  // Longest common substring, a row at a time; where each as long ends.
  // And of each run, the longest part from a word's start to a word's end
  // in both (`words`): a run ending inside a word, as `call Alic` of `call
  // Alice`, leaves the rest of it to the change beside it, which a
  // selection of the word then takes in.
  let [before, row] = [new Uint32Array(m + 1), new Uint32Array(m + 1)];
  let [starts, startsRow] = [new Int32Array(m + 1), new Int32Array(m + 1)];
  let length = 0;
  let ends: [number, number][] = [];
  let words = 0;
  let wordEnds: [number, number, number][] = [];
  // Reaching into where they differ, in each, or it isn't counted: a run
  // before it, or after it, is one each shorter run ending there is too.
  const counts = (start: number, end: number, offset: number) =>
    end > differ && start < differEnd && end + offset > differB && start + offset < differEndB;
  for (let x = i; x < endI; x++) {
    for (let y = 0; y < m; y++) {
      const run = ours[x] === theirs[j + y] ? (before[y] ?? 0) + 1 : 0;
      row[y + 1] = run;
      if (run === 0) continue;
      const [end, offset] = [x + 1, j + y - x];
      // Where the run's first word starts, the same all along it.
      let first = starts[y] ?? x;
      if (run === 1) {
        first = x;
        while (first < endI && inside(first, offset)) first++;
      }
      startsRow[y + 1] = first;
      if (counts(end - run, end, offset)) {
        if (run > length) [length, ends] = [run, []];
        // One a place in `ours`: those it pairs with in `theirs` are the same run.
        if (run === length && ends.length < RUNS_TRIED && ends.at(-1)?.[0] !== end)
          ends.push([end, end + offset]);
      }
      const whole = end - first;
      if (whole < RUN_MIN || whole < words || inside(end, offset)) continue;
      if (!counts(first, end, offset)) continue;
      if (whole > words) [words, wordEnds] = [whole, []];
      if (wordEnds.length < RUNS_TRIED && wordEnds.at(-1)?.[0] !== first)
        wordEnds.push([first, first + offset, whole]);
    }
    [before, row] = [row, before];
    [starts, startsRow] = [startsRow, starts];
  }
  if (length < RUN_MIN) return null;
  // Whether `ours` from `start`, `length` long, is found once in each, paid for as it's looked for.
  const once = (start: number, length: number) => {
    const scan = (n + m) * length;
    if (scan > budget.pairs) return null;
    budget.pairs -= scan;
    const found = (units: readonly number[], from: number, to: number) => {
      let count = 0;
      for (let at = from; at + length <= to && count < 2; at++) {
        let k = 0;
        while (k < length && units[at + k] === ours[start + k]) k++;
        if (k === length) count++;
      }
      return count === 1;
    };
    return found(ours, i, endI) && found(theirs, j, endJ);
  };
  // The longest of whole words first, then the longest, words or not.
  for (const [start, startB, size] of wordEnds) {
    const fits = once(start, size);
    if (fits === null) return null;
    if (fits) return [start, startB, size];
  }
  for (const [runEnd, runEndB] of ends) {
    const [start, startB] = [runEnd - length, runEndB - length];
    const fits = once(start, length);
    if (fits === null) return null;
    if (fits) return [start, startB, length];
  }
  return null;
}

// Of the places in `ours` the longest runs both have end, as many as are
// tried to find one found once in each.
const RUNS_TRIED = 16;

// Past this many edits, one is made where it can be (`within`): applying
// 1,000 and mapping through them takes about a tenth of a second.
const EDITS_MAX = 1_000;

// Past this many pairs of children to compare, those the same in both are
// found in a pass or two (`inOrder`), not as many as can be: about 2 MB and
// a few milliseconds.
const PAIRS_MAX = 250_000;

/**
 * The children of `mine` from `first` to `endA` the same as those of `read`
 * from `first` to `endB`, in order: each a pair of indexes. As many as can
 * be, by size: a block other than a text block put in again is made anew,
 * as a table mended (#901), so any one of those counts for more than every
 * text block, whose place only moves.
 */
function alikeIn(
  mine: Node,
  read: Node,
  first: number,
  endA: number,
  endB: number,
): [number, number][] {
  const [n, m] = [endA - first, endB - first];
  if (n === 0 || m === 0) return [];
  // Each child as a number, the same for those that are the same.
  const keys = new Map<string, number>();
  const id = (node: Node) => {
    const key = JSON.stringify(node.toJSON());
    const known = keys.get(key);
    if (known !== undefined) return known;
    keys.set(key, keys.size);
    return keys.size - 1;
  };
  const a = Array.from({ length: n }, (_, i) => id(mine.child(first + i)));
  const b = Array.from({ length: m }, (_, j) => id(read.child(first + j)));
  // Tables each holds, which put in again would be mended.
  const tablesIn = (node: Node) => {
    let count = 0;
    if (!node.isTextblock)
      node.descendants((child) => {
        if (child.type.spec['tableRole'] === 'table') count++;
        return !child.isTextblock;
      });
    return node.type.spec['tableRole'] === 'table' ? count + 1 : count;
  };
  const tables = Array.from({ length: n }, (_, i) => tablesIn(mine.child(first + i)));
  let size = 0;
  for (let i = 0; i < n; i++) size += mine.child(first + i).nodeSize;
  const weight = (i: number) => mine.child(first + i).nodeSize + (tables[i] ?? 0) * size;
  const pairs =
    n * m > PAIRS_MAX ? inOrder(a, b, (i) => (tables[i] ?? 0) > 0) : heaviest(a, b, weight);
  return pairs.map(([i, j]) => [first + i, first + j]);
}

// The pairs of `a` and `b`'s children, by number, the same in both, in
// order, keeping as much as can be by `weight`.
function heaviest(
  a: readonly number[],
  b: readonly number[],
  weight: (i: number) => number,
): [number, number][] {
  const [n, m] = [a.length, b.length];
  // What's kept, at most, of `a` from `i` and `b` from `j`.
  const most = new Float64Array((n + 1) * (m + 1));
  const kept = (i: number, j: number) => most[i * (m + 1) + j] ?? 0;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) {
      const skip = Math.max(kept(i + 1, j), kept(i, j + 1));
      most[i * (m + 1) + j] = a[i] === b[j] ? Math.max(skip, weight(i) + kept(i + 1, j + 1)) : skip;
    }
  const pairs: [number, number][] = [];
  let [i, j] = [0, 0];
  while (i < n && j < m) {
    if (a[i] === b[j] && kept(i, j) === weight(i) + kept(i + 1, j + 1)) {
      pairs.push([i, j]);
      [i, j] = [i + 1, j + 1];
    } else if (kept(i + 1, j) >= kept(i, j + 1)) i++;
    else j++;
  }
  return pairs;
}

// The pairs of `a` and `b`'s children, by number, the same in both, in
// order: first those `heavy` says, each paired with the first the same
// after the last pair, then the others between those pairs so.
function inOrder(
  a: readonly number[],
  b: readonly number[],
  heavy: (i: number) => boolean,
): [number, number][] {
  // Pairs of the `a` from `i` to `endA` that `take` says with the same in
  // `b` from `j` to `endB`, each the first after the last.
  const pass = (i: number, endA: number, j: number, endB: number, take: (k: number) => boolean) => {
    const places = new Map<number, number[]>();
    for (let l = j; l < endB; l++) {
      const key = b[l] ?? -1;
      const found = places.get(key);
      if (found) found.push(l);
      else places.set(key, [l]);
    }
    const passed = new Map<number, number>();
    const found: [number, number][] = [];
    let after = j;
    for (let k = i; k < endA; k++) {
      const key = a[k] ?? -1;
      const at = take(k) ? places.get(key) : undefined;
      if (!at) continue;
      let p = passed.get(key) ?? 0;
      while ((at[p] ?? Infinity) < after) p++;
      passed.set(key, p);
      const l = at[p];
      if (l === undefined) continue;
      found.push([k, l]);
      after = l + 1;
    }
    return found;
  };
  const heavyPairs = pass(0, a.length, 0, b.length, heavy);
  const pairs: [number, number][] = [];
  let [i, j] = [0, 0];
  heavyPairs.push([a.length, b.length]);
  for (const [k, l] of heavyPairs) {
    for (const pair of pass(i, k, j, l, (x) => !heavy(x))) pairs.push(pair);
    if (k < a.length) pairs.push([k, l]);
    [i, j] = [k + 1, l + 1];
  }
  return pairs;
}

/**
 * `tr` with `edits`, of the document from `at` in it, put in, as a change
 * from outside: a selection of text keeps to the text it covered
 * (`mapFromOutside`).
 */
export function replaceIn(tr: Transaction, edits: readonly Edit[], at = 0): Transaction {
  const was = tr.selection;
  for (const edit of edits.toReversed()) tr.replace(at + edit.from, at + edit.to, edit.slice);
  const kept = mapFromOutside(was, tr);
  if (!kept.eq(tr.selection)) tr.setSelection(kept);
  return tr;
}

/**
 * Whether two blocks show the same, whatever ids their links were given,
 * and whatever line breaks they end with, which show nothing and are
 * written as nothing (`withoutEndBreaks`).
 */
export function same(a: Node, b: Node): boolean {
  if (a === b || a.eq(b)) return true;
  const { schema } = a.type;
  const doc = (node: Node) =>
    unnumbered(withoutEndBreaks(schema.topNodeType.create(null, node)).doc);
  return doc(a).eq(doc(b));
}

const DEFINITION = 'footnote_definition';

// What's read again, the blocks a change touches and those beside them,
// is at most this long: longer, it's checked off the page's thread, read
// whole, as checking it here would hold up the next key. A list of 1,000
// links beside a change takes about 70 to 100 ms to read again, and a list
// of 3,000 items about half a second to check.
const REGION_MAX = 16_000;

// An empty paragraph, which writes as nothing.
const blank = (node: Node) => node.type.name === 'paragraph' && node.content.size === 0;

// The labels of the footnotes `nodes` define, as written, by label as matched.
function definedIn(nodes: readonly Node[]): Map<string, string> {
  const defined = new Map<string, string>();
  const note = (node: Node) => {
    if (node.type.name === DEFINITION) {
      const label = String(node.attrs['label']);
      defined.set(normalizeIdentifier(label), label);
    }
    // Definitions are blocks: only blocks that hold blocks can hold one.
    return !node.isTextblock && !node.isAtom;
  };
  for (const node of nodes) if (note(node)) node.descendants(note);
  return defined;
}

const sameKeys = (a: ReadonlyMap<string, unknown>, b: ReadonlyMap<string, unknown>) =>
  a.size === b.size && [...a.keys()].every((key) => b.has(key));

/** What's to be read again, checked as `check`, and then read (`finish`): null if it must be read whole. */
export type Plan = { readonly check: string; finish(): Taken | null };

/**
 * How `doc`, written as `page`, its blocks in `runs` and each one's place
 * there in `spans`, takes in `text` a block at a time: the blocks the
 * characters that differ fall in, read again from `text` with the block
 * beside them each side, by `parse`, which notes where each block came
 * from (`spansOf`). Footnotes the rest of the page defines have stubs, as
 * the writer reads blocks with (`Writer`). What's read again must be one
 * the editor keeps whole (`check`, checked as a paste is); and once read
 * (`finish`), it must end where the page did: the blocks beside the change
 * read as they were, where they were, and the footnotes defined there the
 * same. Null if it must be read whole: as a fence or HTML left open takes
 * in the block after it, a footnote is defined or no longer is, 1 KB or
 * more of text is new (`BLOCK_TIMED`), or the blocks it touches are, with
 * those beside them, 16 KB or more (`REGION_MAX`).
 */
export function planBlocks({
  doc,
  page,
  runs,
  spans,
  text,
  parse,
}: {
  doc: Node;
  page: string;
  runs: readonly Run[];
  spans: readonly (Span | null)[];
  text: string;
  parse: (markdown: string) => Node;
}): Plan | null {
  const last = runs.length - 1;
  if (last < 0) return null;
  // The characters that differ: from `start` to `end` in `page`, and to as
  // far from its end in `text`.
  const shorter = Math.min(page.length, text.length);
  let start = 0;
  while (start < shorter && page.charCodeAt(start) === text.charCodeAt(start)) start++;
  let tail = 0;
  while (
    tail < shorter - start &&
    page.charCodeAt(page.length - 1 - tail) === text.charCodeAt(text.length - 1 - tail)
  )
    tail++;
  const end = page.length - tail;
  if (text.length - tail - start >= BLOCK_TIMED) return null;
  // The runs it touches, and one each side. A change starting in the text
  // between two runs may go on the one before, as a line added to it does,
  // and one ending there may start the one after: each counts as touched.
  const touched = runs.findIndex((run) => run.to >= start);
  const between = (at: number) => !runs.some((run) => run.from <= at && at <= run.to);
  const lo = (touched < 0 ? runs.length : touched) - (between(start) ? 1 : 0);
  const reached = runs.findLastIndex((run) => run.from <= end);
  const hi = reached + (between(end) && reached < last ? 1 : 0);
  const [a, b] = [Math.max(0, lo - 1), Math.min(last, Math.max(hi, lo) + 1)];
  const [before, after] = [runs[a], runs[b]];
  if (!before || !after) return null;
  // From the page's start, or its end, if no run is beside it there.
  const from = a === 0 ? 0 : before.from;
  const to = b === last ? page.length : after.to;
  const first = a === 0 ? 0 : before.first;
  const past = b === last ? doc.childCount : after.first + after.count;
  if (from > start || end > to) return null;
  const shift = text.length - page.length;
  const region = text.slice(from, to + shift);
  if (region.length >= REGION_MAX) return null;
  const replaced = doc.content.content.slice(first, past);
  // Footnotes, if any are in it: the rest of the page's, as stubs, and those
  // it defines must stay the same.
  const notes = page.slice(from, to).includes('[^') || region.includes('[^');
  const outside = notes
    ? definedIn([...doc.content.content.slice(0, first), ...doc.content.content.slice(past)])
    : new Map<string, string>();
  const stubs = [...outside.values()].map((label) => `[^${label}]: x`);
  const lf = [withLf(region), ...stubs].join('\n\n');
  const finish = (): Taken | null => {
    let read: Node;
    try {
      read = parse(lf);
    } catch {
      return null;
    }
    const found = spansOf(read);
    let nodes = [...read.content.content];
    let at: readonly (Span | null)[] = found ?? [];
    // Nothing but space, read as an empty paragraph.
    if (!found) {
      if (withLf(region).trim() !== '' || stubs.length > 0) return null;
      nodes = [];
    }
    // Without the stubs, each where it was put.
    const ends = nodes.slice(nodes.length - stubs.length);
    const stubbed = ends.every(
      (node, i) =>
        node.type.name === DEFINITION &&
        normalizeIdentifier(String(node.attrs['label'])) === [...outside.keys()][i],
    );
    if (!stubbed || ends.length !== stubs.length) return null;
    nodes = nodes.slice(0, nodes.length - stubs.length);
    at = at.slice(0, nodes.length);
    if (notes && !sameKeys(definedIn(nodes), definedIn(replaced))) return null;
    const placed = inText(region, at).map(
      (span) => span && { from: span.from + from, to: span.to + from },
    );
    // The blocks beside it as they were, where they were, each side the
    // page goes on: read from the same place, the same text reads, and
    // ends, the same.
    const shownIn = (run: Run) =>
      doc.content.content.slice(run.first, run.first + run.count).filter((node) => !blank(node));
    if (a < lo) {
      const was = shownIn(before);
      if (!was.every((node, i) => nodes[i] && same(node, nodes[i] as Node))) return null;
      if (placed[was.length - 1]?.to !== before.to) return null;
    }
    if (b > hi) {
      const was = shownIn(after);
      const offset = nodes.length - was.length;
      if (offset < 0 || !was.every((node, i) => same(node, nodes[offset + i] as Node))) return null;
      if (placed[offset]?.from !== after.from + shift) return null;
    }
    if (first === 0 && past === doc.childCount && nodes.length === 0) return null;
    const moved = (span: Span | null) => span && { from: span.from + shift, to: span.to + shift };
    return {
      first,
      count: past - first,
      nodes,
      spans: [...spans.slice(0, first), ...placed, ...spans.slice(past).map(moved)],
    };
  };
  return { check: lf, finish };
}
