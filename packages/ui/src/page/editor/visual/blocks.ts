import type { Node, Slice } from '@milkdown/kit/prose/model';
import type { Transaction } from '@milkdown/kit/prose/state';
import { Transform } from '@milkdown/kit/prose/transform';
import { normalizeIdentifier } from 'micromark-util-normalize-identifier';
import { withoutEndBreaks } from './config';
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
// so text changed inside a link leaves it one.
function inPlace(doc: Node, next: Node, [a, aEnd]: Range, [b, bEnd]: Range): Slice {
  const ids = new Map<unknown, unknown>();
  for (const [kept, read] of [
    [doc.resolve(a).nodeBefore, next.resolve(b).nodeBefore],
    [doc.resolve(aEnd).nodeAfter, next.resolve(bEnd).nodeAfter],
  ]) {
    const [mine, theirs] = [linkOf(kept), linkOf(read)];
    if (mine && theirs) ids.set(theirs.attrs['id'], mine.attrs['id']);
  }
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
// make `mine`'s content, from `at` in `doc`, `read`'s, from `from` in
// `next`. Children the same at either end are left; a first or last of the
// same kind as `read`'s there is changed inside, and those between go in
// whole. Each fits as it is, so nothing is made that neither has.
function closed(
  [doc, mine, at]: readonly [Node, Node, number],
  [next, read, from]: readonly [Node, Node, number],
  edits: Edit[],
) {
  if (mine.isTextblock) {
    const range = differing(mine, read);
    if (!range) return;
    const [[a, aEnd], [b, bEnd]] = range;
    const [kept, put]: [Range, Range] = [
      [at + a, at + aEnd],
      [from + b, from + bEnd],
    ];
    edits.push({ from: kept[0], to: kept[1], slice: inPlace(doc, next, kept, put) });
    return;
  }
  const child = (node: Node, i: number) => node.child(i);
  let [first, endA, endB] = [0, mine.childCount, read.childCount];
  let [a, b] = [at, from];
  while (first < endA && first < endB && child(mine, first).eq(child(read, first))) {
    a += child(mine, first).nodeSize;
    b += child(read, first).nodeSize;
    first++;
  }
  let [aEnd, bEnd] = [at + mine.content.size, from + read.content.size];
  while (endA > first && endB > first && child(mine, endA - 1).eq(child(read, endB - 1))) {
    endA--;
    endB--;
    aEnd -= child(mine, endA).nodeSize;
    bEnd -= child(read, endB).nodeSize;
  }
  const alike = (i: number, j: number) =>
    !child(mine, i).isLeaf && child(mine, i).sameMarkup(child(read, j));
  if (first < endA && first < endB && alike(first, first)) {
    closed([doc, child(mine, first), a + 1], [next, child(read, first), b + 1], edits);
    a += child(mine, first).nodeSize;
    b += child(read, first).nodeSize;
    first++;
  }
  const last: Edit[] = [];
  if (endA > first && endB > first && alike(endA - 1, endB - 1)) {
    endA--;
    endB--;
    aEnd -= child(mine, endA).nodeSize;
    bEnd -= child(read, endB).nodeSize;
    closed([doc, child(mine, endA), aEnd + 1], [next, child(read, endB), bEnd + 1], last);
  }
  if (a < aEnd || b < bEnd) edits.push({ from: a, to: aEnd, slice: next.slice(b, bEnd) });
  edits.push(...last);
}

/**
 * The edits, in order, that make `doc` show as `next`, a reading of other
 * text, links they change inside keeping their ids; null if they show the
 * same. One, where the characters that differ can simply be replaced; but
 * ProseMirror fits a slice open inside a node into what's there, which can
 * make nodes neither has: a row a table takes in where the blank line after
 * it went came as a second table, with an empty header and row. There, each
 * edit is of whole nodes, or inside a textblock, so the rest of the
 * document, and what's mapped through the change, stays where it was.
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
  const edits: Edit[] = [];
  apart(bare.doc, next, edits, held);
  if (edits.length === 0) return null;
  // Back in `doc`, each edit ends before the breaks where it ends at them.
  const back = bare.mapping.invert();
  return edits.map(({ from, to, slice }) => ({
    from: back.map(from, -1),
    to: back.map(to, -1),
    slice,
  }));
}

// Past this many pairs of blocks to compare, those the same in both are
// found in one pass (`inOrder`): about 2 MB and a few milliseconds.
const PAIRS_MAX = 250_000;

// The top-level blocks that are between those `mine` and `read` differ in
// at either end, the same in both and in the same order: each a pair of
// indexes. As many as can be, by size: a block other than a text block put
// in again is made anew, as a table mended (#901), so any one of those
// counts for more than every text block, whose place only moves.
function alikeBetween(mine: Node, read: Node): [number, number][] {
  let [first, endA, endB] = [0, mine.childCount, read.childCount];
  while (first < endA && first < endB && mine.child(first).eq(read.child(first))) first++;
  while (endA > first && endB > first && mine.child(endA - 1).eq(read.child(endB - 1))) {
    endA--;
    endB--;
  }
  const [n, m] = [endA - first, endB - first];
  if (n === 0 || m === 0) return [];
  // Each block as a number, the same for blocks of the same kind, size and
  // text: those that may be the same.
  const keys = new Map<string, number>();
  const id = (node: Node) => {
    const key = `${node.type.name}\0${node.nodeSize}\0${node.textContent}`;
    const known = keys.get(key);
    if (known !== undefined) return known;
    keys.set(key, keys.size);
    return keys.size - 1;
  };
  const a = Array.from({ length: n }, (_, i) => id(mine.child(first + i)));
  const b = Array.from({ length: m }, (_, j) => id(read.child(first + j)));
  const alike = (i: number, j: number) => mine.child(first + i).eq(read.child(first + j));
  const pairs = n * m > PAIRS_MAX ? inOrder(a, b, alike) : heaviest(mine, first, a, b, alike);
  return pairs.map(([i, j]) => [first + i, first + j]);
}

// The pairs of `a` and `b`'s blocks, by number, that are `alike`, in order,
// keeping as much as can be (`alikeBetween`), the blocks of `mine` from
// `first`.
function heaviest(
  mine: Node,
  first: number,
  a: readonly number[],
  b: readonly number[],
  alike: (i: number, j: number) => boolean,
): [number, number][] {
  const [n, m] = [a.length, b.length];
  let text = 0;
  for (let i = 0; i < n; i++) {
    const block = mine.child(first + i);
    if (block.isTextblock) text += block.nodeSize;
  }
  const weight = (i: number) => {
    const block = mine.child(first + i);
    return block.nodeSize + (block.isTextblock ? 0 : text);
  };
  // What's kept, at most, of `a` from `i` and `b` from `j`.
  const most = new Float64Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  const kept = (i: number, j: number) => most[at(i, j)] ?? 0;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) {
      const skip = Math.max(kept(i + 1, j), kept(i, j + 1));
      most[at(i, j)] = a[i] === b[j] ? Math.max(skip, weight(i) + kept(i + 1, j + 1)) : skip;
    }
  const pairs: [number, number][] = [];
  let [i, j] = [0, 0];
  while (i < n && j < m) {
    if (a[i] === b[j] && kept(i, j) === weight(i) + kept(i + 1, j + 1) && alike(i, j)) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (kept(i + 1, j) >= kept(i, j + 1)) i++;
    else j++;
  }
  return pairs;
}

// The pairs of `a` and `b`'s blocks, by number, that are `alike`: for each
// of `a`'s, the first the same in `b` after the last pair.
function inOrder(
  a: readonly number[],
  b: readonly number[],
  alike: (i: number, j: number) => boolean,
): [number, number][] {
  // Each number's places in `b`, in order, and how many of them are behind.
  const places = new Map<number, { at: number[]; passed: number }>();
  b.forEach((key, j) => {
    const found = places.get(key);
    if (found) found.at.push(j);
    else places.set(key, { at: [j], passed: 0 });
  });
  const pairs: [number, number][] = [];
  let next = 0;
  a.forEach((key, i) => {
    const found = places.get(key);
    if (!found) return;
    while ((found.at[found.passed] ?? Infinity) < next) found.passed++;
    for (let k = found.passed; k < found.at.length; k++) {
      const j = found.at[k] ?? 0;
      if (!alike(i, j)) continue;
      pairs.push([i, j]);
      next = j + 1;
      return;
    }
  });
  return pairs;
}

// `edits`, in order, with those that make `doc` `next` (`replacement`),
// none of them over a top-level block the same in both between those that
// differ. Such a block, spanned by an edit, would be put in again, though
// nobody changed it: a header-only table was then mended with a row as one
// a change reached (#901). `held` are where line breaks a block ended with
// were (`within`).
function apart(doc: Node, next: Node, edits: Edit[], held: readonly number[]) {
  const mine = unnumbered(doc);
  const read = unnumbered(next);
  const pairs = alikeBetween(mine, read);
  if (pairs.length === 0) {
    within(doc, next, edits, held, mine, read);
    return;
  }
  const blocks = (node: Node, from: number, to: number) =>
    node.type.create(null, node.content.content.slice(from, to));
  // Where each block starts.
  const starts = (node: Node) => {
    const at = [0];
    node.forEach((child) => at.push((at.at(-1) ?? 0) + child.nodeSize));
    return at;
  };
  const [inMine, inRead] = [starts(doc), starts(next)];
  const ends: [number, number][] = [...pairs, [doc.childCount, next.childCount]];
  let [i, j] = [0, 0];
  for (const [endA, endB] of ends) {
    const [a, b] = [inMine[i] ?? 0, inRead[j] ?? 0];
    const aEnd = inMine[endA] ?? a;
    if (i === endA || j === endB) {
      // Blocks only taken out, or only put in.
      if (i < endA || j < endB)
        edits.push({ from: a, to: aEnd, slice: next.slice(b, inRead[endB] ?? b) });
    } else {
      const part: Edit[] = [];
      const [was, now] = [blocks(mine, i, endA), blocks(read, j, endB)];
      const there = held.filter((at) => at >= a && at <= aEnd).map((at) => at - a);
      within(blocks(doc, i, endA), blocks(next, j, endB), part, there, was, now);
      for (const edit of part) edits.push({ ...edit, from: a + edit.from, to: a + edit.to });
    }
    [i, j] = [endA + 1, endB + 1];
  }
}

// `edits`, in order, with those that make `doc` `next`, as `replacement`
// says. Not one edit over where line breaks a block ended with were
// (`held`), unless it's in that block's text: the breaks would go, or end
// up in a block it put in (#889).
function within(
  doc: Node,
  next: Node,
  edits: Edit[],
  held: readonly number[],
  mine = unnumbered(doc),
  read = unnumbered(next),
) {
  const range = differing(mine, read);
  if (!range) return;
  const [[a, aEnd], [b, bEnd]] = range;
  const inText = () => {
    const [$a, $aEnd] = [mine.resolve(a), mine.resolve(aEnd)];
    return (
      $a.parent.isTextblock &&
      $a.sameParent($aEnd) &&
      read.resolve(b).sameParent(read.resolve(bEnd))
    );
  };
  const over = held.some((at) => a <= at && at <= aEnd) && !inText();
  if (!over && new Transform(mine).replace(a, aEnd, read.slice(b, bEnd)).doc.eq(read)) {
    edits.push({ from: a, to: aEnd, slice: inPlace(doc, next, range[0], range[1]) });
    return;
  }
  closed([doc, mine, 0], [next, read, 0], edits);
}

/** `tr` with `edits`, of the document from `at` in it, put in. */
export function replaceIn(tr: Transaction, edits: readonly Edit[], at = 0): Transaction {
  for (const edit of edits.toReversed()) tr.replace(at + edit.from, at + edit.to, edit.slice);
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
