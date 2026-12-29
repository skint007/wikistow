import { Fragment, Slice, type Mark, type Node } from '@milkdown/kit/prose/model';
import type { Transaction } from '@milkdown/kit/prose/state';
import { Mapping, ReplaceStep, Transform } from '@milkdown/kit/prose/transform';
import { normalizeIdentifier } from 'micromark-util-normalize-identifier';
import { withoutEndBreaks } from './config';
import { mapFromOutside, onlyAt, PLACES, sameButIds, type Places } from './plugins';
import { BLOCK_TIMED, withLf } from './fidelity';
import { inText, spansOf, type Span } from './sources';
import { versions } from '../versions';
import { wordEnds } from './words';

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

/**
 * `doc` with no link's `id`, which each reading gives anew: two readings of
 * the same text are then the same. Links side by side, the same but for
 * their ids, are then one, as a step taking each id out would make them.
 * Made in one pass, a node at a time, with what has no link with an id
 * kept as it is: a step for each link copies the document each time, over
 * a second for thousands of links (#1101).
 */
export function unnumbered(doc: Node): Node {
  const type = doc.type.schema.marks['link'];
  if (!type) return doc;
  const bare = (node: Node): Node => {
    let children: Node[] | null = null;
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      const kept = bare(child);
      if (kept !== child) children ??= node.content.content.slice(0, i);
      children?.push(kept);
    }
    // Joined where text is then marked the same (`fromArray`).
    const content = children ? Fragment.fromArray(children) : node.content;
    const link = type.isInSet(node.marks);
    const marks =
      link && link.attrs['id'] !== null
        ? node.marks.map((mark) =>
            mark === link ? type.create({ ...link.attrs, id: null }) : mark,
          )
        : node.marks;
    return (children ? node.copy(content) : node).mark(marks);
  };
  return bare(doc);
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

/**
 * Part of a document, from `from` to `to`, and what goes in its place;
 * with `parts`, the edits, in order, that make the same apart, either side
 * of text both have (`apart`), which places in that text map through
 * (`replaceIn`).
 */
export type Edit = {
  readonly from: number;
  readonly to: number;
  readonly slice: Slice;
  readonly parts?: readonly Edit[] | undefined;
};

// `edit` moved by `by`, its parts too.
const moved = (edit: Edit, by: (at: number) => number): Edit => ({
  from: by(edit.from),
  to: by(edit.to),
  slice: edit.slice,
  parts: edit.parts?.map((part) => moved(part, by)),
});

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
    const edit = apart([doc, mine], [next, read], range[0], range[1], budget);
    // Links joined: all it holds, as read.
    if (edit) edits.push(moved(edit, (place) => at + place));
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
  const edits = withLinkRuns(bare.doc, next, within(bare.doc, next, held));
  if (edits.length === 0) return null;
  // Back in `doc`, each edit ends before the breaks where it ends at them.
  const back = bare.mapping.invert();
  return edits.map((edit) => moved(edit, (at) => back.map(at, -1)));
}

/**
 * `replacement`, a top-level block at a time: each that `next` has is left,
 * or changed on its own, and others are put in whole beside them. So where
 * the person is writing, undo finds what they wrote as they left it: the
 * least change of all would put a list given before theirs, that starts the
 * same, in among theirs.
 */
export function replacementBeside(doc: Node, next: Node): readonly Edit[] | null {
  const [old, now] = [doc.content.content, next.content.content];
  const [were, are] = [old, now].map((nodes) => nodes.map((node) => node.textContent));
  const was = versions(were ?? [], are ?? []);
  const edits: Edit[] = [];
  let [at, i] = [0, 0];
  // Those `next` doesn't have, up to the one at `end`.
  const goOn = (end: number) => {
    const from = at;
    for (; i < end; i++) at += old[i]?.nodeSize ?? 0;
    if (at > from) edits.push({ from, to: at, slice: Slice.empty });
  };
  for (const [j, node] of now.entries()) {
    const one = old[was[j] ?? -1];
    if (!one) {
      edits.push({ from: at, to: at, slice: new Slice(Fragment.from(node), 0, 0) });
      continue;
    }
    goOn(was[j] ?? 0);
    const from = at;
    const [before, after] = [one, node].map((each) => doc.type.create(null, each)) as [Node, Node];
    if (!same(one, node))
      edits.push(
        ...(replacement(before, after) ?? []).map((edit) => moved(edit, (to) => from + to)),
      );
    at += one.nodeSize;
    i++;
  }
  goOn(old.length);
  return edits.length > 0 ? edits : null;
}

/**
 * Where links side by side in `doc`, the same but for their ids, meet
 * (`meetings`), and where each link starts and ends, told by its id
 * (`links`), in order, in one pass. Without ids, as `differing` compares,
 * those side by side are one.
 */
function linksOf(doc: Node): { meetings: number[]; links: [number, number][] } {
  const type = doc.type.schema.marks['link'];
  const [meetings, links]: [number[], [number, number][]] = [[], []];
  if (!type) return { meetings, links };
  const bare = (mark: Mark) => type.create({ ...mark.attrs, id: null });
  doc.descendants((node, pos) => {
    if (!node.inlineContent) return true;
    let before: Mark | undefined;
    node.forEach((child, offset) => {
      const at = pos + 1 + offset;
      const link = type.isInSet(child.marks);
      const same = !!link && !!before && before.attrs['id'] === link.attrs['id'];
      if (link && before && !same && bare(before).eq(bare(link))) meetings.push(at);
      const last = links.at(-1);
      if (same && last) last[1] = at + child.nodeSize;
      else if (link) links.push([at, at + child.nodeSize]);
      before = link;
    });
    return false;
  });
  return { meetings, links };
}

// Where the links at `at` start and end, of `links` (`linksOf`): the one
// running across it, or the two meeting there, or the one ending or
// starting there; `at` if none is.
function linksAt(links: readonly [number, number][], at: number): [number, number] {
  const i = lastAtOrBefore(links, at, ([from]) => from);
  const [link, before] = [links[i], links[i - 1]];
  if (!link || link[1] < at) return [at, at];
  if (link[0] < at) return [link[0], link[1]];
  // Starting at it: and one ending there, just before.
  return [before && before[1] === at ? before[0] : at, link[1]];
}

// The last of `sorted` at or before `at`, by `key`, as an index; -1 if none is.
function lastAtOrBefore<T>(sorted: readonly T[], at: number, key: (item: T) => number): number {
  let [lo, hi] = [0, sorted.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(sorted[mid] as T) <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/**
 * `edits`, which make `doc` show as `next`, found without links' ids, and
 * where links side by side, the same but for their ids, meet in one and
 * not the other, outside them, the links that meet or run across there,
 * in either, taken in too, each told by its id: as an edit of their own,
 * or joined to the edits they reach (#1066). Without ids,
 * `[ABC](a)[ABC](a)` and a link `ABCABC` typed on in one are the same, and
 * the editor would keep one link where the page has two. As they are
 * where no such links are side by side, or where that would make more
 * edits, or parts, than places are mapped through quickly (`EDITS_MAX`).
 */
function withLinkRuns(doc: Node, next: Node, edits: readonly Edit[]): readonly Edit[] {
  const [ours, theirs] = [linksOf(doc), linksOf(next)];
  if (ours.meetings.length === 0 && theirs.meetings.length === 0) return edits;
  // Each edit's place in `next`, and how much longer it's made all before it, with it.
  const placed: { from: number; to: number; shift: number }[] = [];
  let shift = 0;
  for (const edit of edits) {
    const from = edit.from + shift;
    shift += edit.slice.size - (edit.to - edit.from);
    placed.push({ from, to: from + edit.slice.size, shift });
  }
  // The last edit starting at or before a place, in `doc` or in `next`.
  const editAt = (at: number) => lastAtOrBefore(edits, at, (edit) => edit.from);
  const placedAt = (at: number) => lastAtOrBefore(placed, at, (edit) => edit.from);
  const inEdit = (at: number) => (edits[editAt(at)]?.to ?? -1) >= at;
  const inPlaced = (at: number) => (placed[placedAt(at)]?.to ?? -1) >= at;
  // A place outside them, from one to the other.
  const toNext = (at: number) => at + (placed[editAt(at)]?.shift ?? 0);
  const toDoc = (at: number) => at - (placed[placedAt(at)]?.shift ?? 0);
  const ourMeetings = new Set(ours.meetings.filter((at) => !inEdit(at)).map(toNext));
  const theirMeetings = new Set(theirs.meetings.filter((at) => !inPlaced(at)));
  const differ = [
    ...[...ourMeetings].filter((at) => !theirMeetings.has(at)),
    ...[...theirMeetings].filter((at) => !ourMeetings.has(at)),
  ];
  if (differ.length === 0) return edits;
  // A place in `next` in `doc`: inside an edit, its start or end.
  const back = (at: number, end: boolean) => {
    const i = placedAt(at);
    const [edit, place] = [edits[i], placed[i]];
    if (edit && place && place.to >= at) return end ? edit.to : edit.from;
    return toDoc(at);
  };
  const spans = differ.map((at): [number, number] => {
    const [from, to] = linksAt(ours.links, toDoc(at));
    const [fromB, toB] = linksAt(theirs.links, at);
    return [Math.min(from, back(fromB, false)), Math.max(to, back(toB, true))];
  });
  // Joined to each other, and to the edits they reach or touch, in order.
  const items = [
    ...edits.map((edit) => ({ from: edit.from, to: edit.to, edit })),
    ...spans.map(([from, to]) => ({ from, to, edit: undefined })),
  ].sort((a, b) => a.from - b.from || a.to - b.to);
  const joined: { from: number; to: number; edits: Edit[]; spans: number }[] = [];
  for (const { from, to, edit } of items) {
    const last = joined.at(-1);
    const group = last && from <= last.to ? last : undefined;
    if (!group) joined.push({ from, to, edits: edit ? [edit] : [], spans: edit ? 0 : 1 });
    else {
      group.to = Math.max(group.to, to);
      if (edit) group.edits.push(edit);
      else group.spans++;
    }
  }
  // As many to map places through as `within` keeps to, parts and all; past that, as they were.
  const count = joined.reduce(
    (sum, group) =>
      sum +
      (group.spans > 0 ? 1 : group.edits.reduce((n, edit) => n + (edit.parts?.length ?? 1), 0)),
    0,
  );
  if (count > EDITS_MAX) return edits;
  // A place in `doc` outside the edits, or at one's start or end, in `next`:
  // after all that ends before it, or with what starts at or before it.
  const nextFrom = (at: number) =>
    at + (placed[lastAtOrBefore(edits, at - 1, (edit) => edit.to)]?.shift ?? 0);
  const nextTo = (at: number) => at + (placed[editAt(at)]?.shift ?? 0);
  return joined.flatMap(({ from, to, edits: kept, spans: count }) => {
    if (count === 0) return kept;
    const slice = inPlace(doc, next, [from, to], [nextFrom(from), nextTo(to)]);
    // Links it can't keep as they are: the edits as they were.
    return slice ? [{ from, to, slice }] : kept;
  });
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
    const edit = apart(
      [doc.resolve(a).parent, $a.parent],
      [next.resolve(b).parent, $b.parent],
      [a - start, aEnd - start],
      [b - startB, bEnd - startB],
      budget,
    );
    if (edit) return [moved(edit, (place) => start + place)];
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
  const edits: Edit[] = [];
  closed([doc, mine, 0], [next, read, 0], edits, budget);
  // Too many parts to map places through quickly: each edit whole.
  const parts = edits.reduce((count, edit) => count + (edit.parts?.length ?? 1), 0);
  if (edits.length <= EDITS_MAX)
    return parts > EDITS_MAX ? edits.map(({ from, to, slice }) => ({ from, to, slice })) : edits;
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
 * The edit that makes a textblock's inline content, `mine` from `a` to
 * `aEnd`, what `read` has from `b` to `bEnd`, the slice from `next`, with
 * the links' ids `doc` has (`inPlace`); and, where it's certain some text
 * both have stayed (`partsOf`), its `parts`, one on each side of each such
 * run. A place in that text then stays where it was, as the person's
 * cursor or where files uploading go, not at the edge of one edit over
 * both of someone else's changes (#1056). Null if links were joined or
 * split (`inPlace`).
 */
function apart(
  [doc, mine]: readonly [Node, Node],
  [next, read]: readonly [Node, Node],
  [a, aEnd]: Range,
  [b, bEnd]: Range,
  budget: Budget,
): Edit | null {
  const slice = inPlace(doc, next, [a, aEnd], [b, bEnd]);
  if (!slice) return null;
  const whole: Edit = { from: a, to: aEnd, slice };
  const pairs = partsOf([doc, mine], [next, read], [a, aEnd], [b, bEnd], budget);
  if (!pairs) return whole;
  const [one] = pairs;
  // Just the edit itself.
  const itself = (range: Range, [from, to]: Range) => range[0] === from && range[1] === to;
  if (pairs.length === 1 && one && itself(one[0], [a, aEnd]) && itself(one[1], [b, bEnd]))
    return whole;
  const parts: Edit[] = [];
  const check = new Transform(doc);
  for (const [range, rangeB] of pairs.toReversed()) {
    const part = inPlace(doc, next, range, rangeB);
    if (!part) return whole;
    parts.unshift({ from: range[0], to: range[1], slice: part });
    check.replace(range[0], range[1], part);
  }
  // The parts put in make what was read, its links each where they are, or
  // there are none: text kept between two links read may still be in one,
  // which no id says. Against `next`, whose links side by side stay two.
  const made = check.doc;
  return sameButIds(made, next) && linksSame(made, next) ? { ...whole, parts } : whole;
}

/** What a replacement may yet spend comparing text to split its edits (`sharedRun`). */
type Budget = { pairs: number };

/**
 * Tests only (#1187): what taking text in has compared, counted where it
 * compares, so a test can tell the work keeps to its budget, or grows no
 * faster than the page, without timing it. `pairs`: places compared with
 * places (`sharedRun`), or read in a pass (`partsOf`); `widened`: places
 * what's compared went out by, to word ends (`partsOf`); `blocks`: blocks
 * compared with blocks (`alikeIn`).
 */
export const compared = { pairs: 0, widened: 0, blocks: 0 };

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

// A run both have: where it starts in each, and its length.
type Kept = readonly [at: number, atB: number, length: number];
// Part of each to compare: from and to in ours, then in theirs.
type Window = readonly [i: number, endI: number, j: number, endJ: number];

// A run of text this long, at least, found once each side, is text both
// have, which stayed: shorter, as a letter two words share, it can't be told.
const RUN_MIN = 3;

/**
 * The parts, in order, of `mine` from `a` to `aEnd` and of `read` from `b`
 * to `bEnd`, `doc` and `next` without their links' ids, that differ, either side of text both have, kept in whole
 * words (#1067). What's compared goes out first, through the text both
 * have, to a word end in both (`wordEnds`, of `doc` and `next`, whose links
 * have their ids): the greedy edges of a diff can stop inside a word, as
 * `eet` of `Meeting`. Inside it, the parts go either
 * side of the longest run found once in each (`sharedRun`), one of whole
 * words if there is one, and so on within each side while `budget` lasts.
 * Text only put in, or only taken out, leaves just one word to keep, the
 * one it went in or came out of: that word, if the other has it once,
 * whole (`onlyAt`), as `May` in `My May holiday` (#1065). Each part is then
 * without the text it starts and ends with the same in both. Null if no
 * run is kept, what's compared holds an inline node with content, whose
 * places aren't one each, or comparing them costs more than is left.
 */
function partsOf(
  [doc, mine]: readonly [Node, Node],
  [next, read]: readonly [Node, Node],
  [a, aEnd]: Range,
  [b, bEnd]: Range,
  budget: Budget,
): [Range, Range][] | null {
  // Word ends where the links have their ids, so two side by side are two (#1108).
  const [said, says] = [wordEnds(doc), wordEnds(next)];
  let [from, fromB, to, toB] = [a, b, aEnd, bEnd];
  const put = a === aEnd || b === bEnd;
  // What comparing them costs: a pass each for text only put in or taken
  // out, every pair otherwise.
  const cost = () => (put ? to - from + toB - fromB : (to - from) * (toB - fromB));
  // Both have the same text before the change and after it, so each moves
  // as far; no further once comparing would cost more than is left.
  while (from > 0 && fromB > 0 && cost() <= budget.pairs && !(said(from) && says(fromB)))
    [from, fromB] = [from - 1, fromB - 1];
  while (
    to < mine.content.size &&
    toB < read.content.size &&
    cost() <= budget.pairs &&
    !(said(to) && says(toB))
  )
    [to, toB] = [to + 1, toB + 1];
  const [n, m] = [to - from, toB - fromB];
  compared.widened += a - from + to - aEnd;
  // No run fits, or comparing them costs more than is left.
  if (n < RUN_MIN || m < RUN_MIN || cost() > budget.pairs) return null;
  const known = new Map<string, number>();
  const [ours, theirs] = [unitsOf(mine, from, to, known), unitsOf(read, fromB, toB, known)];
  if (!ours || !theirs) return null;
  // Where words end, at each place of each, the text either side read too.
  const endsIn = (end: (at: number) => boolean, start: number, length: number) =>
    Uint8Array.from({ length: length + 1 }, (_, k) => (end(start + k) ? 1 : 0));
  const [oursEnd, theirsEnd] = [endsIn(said, from, n), endsIn(says, fromB, m)];
  const pairs: [Range, Range][] = [];
  const push = (i: number, endI: number, j: number, endJ: number) => {
    // Without what it starts and ends with the same in both.
    while (i < endI && j < endJ && ours[i] === theirs[j]) [i, j] = [i + 1, j + 1];
    while (endI > i && endJ > j && ours[endI - 1] === theirs[endJ - 1])
      [endI, endJ] = [endI - 1, endJ - 1];
    // A side with nothing in either, between two runs, is no part.
    if (i < endI || j < endJ)
      pairs.push([
        [from + i, from + endI],
        [fromB + j, fromB + endJ],
      ]);
  };
  if (put) {
    budget.pairs -= cost();
    compared.pairs += cost();
    // One side is the word: where the other has it once, at word ends.
    const [word, other, otherEnd] =
      a === aEnd ? [ours, theirs, theirsEnd] : [theirs, ours, oursEnd];
    const at = onlyAt(other, word, (k) => !!otherEnd[k] && !!otherEnd[k + word.length]);
    if (at < 0) return null;
    if (a === aEnd) {
      push(0, 0, 0, at);
      push(n, n, at + n, m);
    } else {
      push(0, at, 0, 0);
      push(at + m, n, m, m);
    }
    return pairs;
  }
  const runIn = (i: number, endI: number, j: number, endJ: number) =>
    sharedRun([ours, oursEnd], [theirs, theirsEnd], [i, endI], [j, endJ], budget);
  const around = ([at, atB, length]: Kept, [i, endI, j, endJ]: Window) => {
    split([i, at, j, atB]);
    split([at + length, endI, atB + length, endJ]);
  };
  const split = (window: Window) => {
    const run = runIn(...window);
    if (run) around(run, window);
    else push(...window);
  };
  const first = runIn(0, n, 0, m);
  if (!first) return null;
  around(first, [0, n, 0, m]);
  return pairs;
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
 * `endJ` both have, found once in each, as where it starts in each and its
 * length; of those as long, the first in `ours`. One of whole words, which
 * starts and ends at a word end in both (`ends`, a flag a place), if there
 * is one; else any. Null if none is at least `RUN_MIN` long, or comparing
 * them would cost more than `budget` has left.
 *
 * One pass of the longest common suffixes, a row of `ours` at a time: the
 * run both have ending at `x` in `ours` and `y` in `theirs` is found once
 * in each just when no other ending in row `x` or column `y` is as long,
 * for one in `theirs` ending elsewhere would be one there too, and one in
 * `ours` too. So the two longest each row and column has say which are, and
 * nothing is looked for again. The longest of whole words ending there
 * starts at the first word end both have along the run, kept as it goes on
 * (`firsts`); and found once so, among those of whole words, by the same
 * rule, for one ending elsewhere as long is of whole words there too: its
 * text starts as ours does, after the same character.
 */
function sharedRun(
  [ours, oursEnd]: readonly [readonly number[], Uint8Array],
  [theirs, theirsEnd]: readonly [readonly number[], Uint8Array],
  [i, endI]: Range,
  [j, endJ]: Range,
  budget: Budget,
): Kept | null {
  const [n, m] = [endI - i, endJ - j];
  if (n < RUN_MIN || m < RUN_MIN || n * m > budget.pairs) return null;
  budget.pairs -= n * m;
  let [before, row] = [new Uint32Array(m + 1), new Uint32Array(m + 1)];
  // Where the longest run of whole words ending at each starts in `ours`, or -1.
  let [firstsBefore, firsts] = [new Int32Array(m + 1), new Int32Array(m + 1)];
  const [rows, columns] = [new Longest(n), new Longest(m)];
  const [wordRows, wordColumns] = [new Longest(n), new Longest(m)];
  for (let x = 0; x < n; x++) {
    compared.pairs += m;
    const unit = ours[i + x];
    const [starts, ends] = [oursEnd[i + x] === 1, oursEnd[i + x + 1] === 1];
    for (let y = 0; y < m; y++) {
      const run = unit === theirs[j + y] ? (before[y] ?? 0) + 1 : 0;
      row[y + 1] = run;
      if (run === 0) continue;
      rows.note(x, run, y);
      columns.note(y, run);
      let first = run > 1 ? (firstsBefore[y] ?? -1) : -1;
      if (first < 0 && starts && theirsEnd[j + y] === 1) first = x;
      firsts[y + 1] = first;
      if (first < 0 || !ends || theirsEnd[j + y + 1] !== 1) continue;
      wordRows.note(x, x + 1 - first, y);
      wordColumns.note(y, x + 1 - first);
    }
    [before, row] = [row, before];
    [firstsBefore, firsts] = [firsts, firstsBefore];
  }
  const pick = (along: Longest, across: Longest): Kept | null => {
    let found: Kept | null = null;
    for (let x = 0; x < n; x++) {
      const [run, y] = [along.top[x] ?? 0, along.at[x] ?? 0];
      if (run < RUN_MIN || run <= (found?.[2] ?? 0)) continue;
      if (along.only(x, run) && across.only(y, run))
        found = [i + x + 1 - run, j + y + 1 - run, run];
    }
    return found;
  };
  return pick(wordRows, wordColumns) ?? pick(rows, columns);
}

/** The two longest runs ending in each of a number of rows or columns, and where the longest is. */
class Longest {
  readonly top: Uint32Array;
  readonly next: Uint32Array;
  readonly at: Uint32Array;
  constructor(size: number) {
    [this.top, this.next, this.at] = [
      new Uint32Array(size),
      new Uint32Array(size),
      new Uint32Array(size),
    ];
  }
  note(k: number, run: number, at = 0) {
    const top = this.top[k] ?? 0;
    if (run > top) {
      this.next[k] = top;
      this.top[k] = run;
      this.at[k] = at;
    } else if (run > (this.next[k] ?? 0)) this.next[k] = run;
  }
  /** Whether `run`, ending in `k`, is the longest there, and no other as long. */
  only(k: number, run: number): boolean {
    return this.top[k] === run && (this.next[k] ?? 0) < run;
  }
}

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
  for (let i = n - 1; i >= 0; i--) {
    compared.blocks += m;
    for (let j = m - 1; j >= 0; j--) {
      const skip = Math.max(kept(i + 1, j), kept(i, j + 1));
      most[i * (m + 1) + j] = a[i] === b[j] ? Math.max(skip, weight(i) + kept(i + 1, j + 1)) : skip;
    }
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
    compared.blocks += endA - i + endB - j;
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
      const start = passed.get(key) ?? 0;
      let p = start;
      while ((at[p] ?? Infinity) < after) p++;
      compared.blocks += p - start;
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
 * `edit`, of `doc` from `at`, blocks put in open at an edge, as `within`
 * makes where they start or end as the blocks beside them do, moved to the
 * nearest edge of a block around it where it puts the same blocks in
 * whole, if where it is lies inside what undoing one of the person's own
 * changes would replace (`undoes`) and there it doesn't. Undo then leaves
 * what another put in: files put in as a paragraph of their own, and
 * another's paragraph put in before them, at the start of theirs, which
 * undoing the files took out with them (#1168). Which edge is safe is told
 * by the person's own changes, not by the documents: one between the halves
 * of a paragraph split by Enter is inside what undoing the split takes
 * out. As it is, if no edge is safe.
 */
function aroundUndo(doc: Node, at: number, edit: Edit, undoes: (at: number) => boolean): Edit {
  const { from, to, slice, parts } = edit;
  const place = at + from;
  const open = slice.openStart > 0 || slice.openEnd > 0;
  if (from !== to || parts || !open || !undoes(place)) return edit;
  const made = new ReplaceStep(place, place, slice).apply(doc).doc;
  if (!made) return edit;
  const $place = doc.resolve(place);
  const edges: number[] = [];
  for (let depth = $place.depth; depth > 0; depth--)
    edges.push($place.before(depth), $place.after(depth));
  edges.sort((a, b) => Math.abs(a - place) - Math.abs(b - place));
  for (const edge of edges) {
    if (undoes(edge) || edge + slice.size > made.content.size) continue;
    const whole = made.slice(edge, edge + slice.size);
    if (whole.openStart > 0 || whole.openEnd > 0) continue;
    if (new ReplaceStep(edge, edge, whole).apply(doc).doc?.eq(made))
      return { from: edge - at, to: edge - at, slice: whole };
  }
  return edit;
}

/**
 * `tr` with `edits`, of the document from `at` in it, put in, as a change
 * from outside. Each goes in whole, as undo and the rest map through it;
 * places, as the person's selection and where files uploading go, map as
 * if it went in in its parts (`PLACES`), and a selection of text keeps to
 * the text it covered (`mapFromOutside`). With `undoes`, which says what
 * undoing the person's own changes would replace, blocks put in one edit
 * go in where undo leaves them (`aroundUndo`).
 */
export function replaceIn(
  tr: Transaction,
  given: readonly Edit[],
  at = 0,
  undoes?: (at: number) => boolean,
): Transaction {
  const was = tr.selection;
  const [start, before] = [tr.doc, tr.mapping.maps.length];
  const [one] = given;
  const edits = undoes && one && given.length === 1 ? [aroundUndo(start, at, one, undoes)] : given;
  for (const edit of edits.toReversed()) tr.replace(at + edit.from, at + edit.to, edit.slice);
  if (edits.some((edit) => edit.parts)) {
    const apart = new Transform(start);
    for (const edit of edits.toReversed())
      for (const part of (edit.parts ?? [edit]).toReversed())
        apart.replace(at + part.from, at + part.to, part.slice);
    // The same, whatever ids links were given: the whole edit keeps those
    // it can, as its parts do (`inPlace`), but not always the same ones,
    // and each part's links were checked (`apart`).
    if (sameButIds(apart.doc, tr.doc)) {
      const mapping = new Mapping([...tr.mapping.maps.slice(0, before), ...apart.mapping.maps]);
      // The edits split, in the document as `before` steps left it.
      // Its parts can reach past it, out to word ends (`partsOf`).
      const split = edits.flatMap(({ from, to, parts }) => {
        const [first, last] = [parts?.[0], parts?.at(-1)];
        if (!first || !last) return [];
        return [[at + Math.min(from, first.from), at + Math.max(to, last.to)] as const];
      });
      tr.setMeta(PLACES, { mapping, steps: tr.steps.length, split, step: before } satisfies Places);
    }
  }
  // Only through what this put in: `was` has been through the steps before.
  const kept = mapFromOutside(was, tr, before);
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
