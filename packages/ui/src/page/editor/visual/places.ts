import type { Node } from '@milkdown/kit/prose/model';
import { nodeSpan, rawPlace, textSpans, type Span, type TextSpan } from './sources';
import { withLf } from './fidelity';

// Places in the visual editor's document and in the page's Markdown, each
// turned into the other here only: to say where the cursor is in the shared
// text (ADR 0015 decision 7), and to keep the person's place as they turn
// from one editor to another (#1763).

/**
 * What a place is: a cursor, or the start or end of a selection, which
 * takes in only what's inside it. Markdown's marks are beside the text they
 * mark: a selection of a bold word is that word, without its `**`.
 */
export type Side = 'cursor' | 'start' | 'end';

/** Top-level blocks written together, and where they are in the document and in the page's text. */
export type PlacedBlocks = {
  readonly nodes: readonly Node[];
  /** Where the first starts in the document. */
  readonly pos: number;
  readonly from: number;
  readonly to: number;
};

/** How places are worked out in blocks: the editor's own reading and writing. */
export type PlaceTools = {
  /** `markdown`, one run of blocks alone, as the editor reads it. */
  parse(markdown: string): Node;
  /** An inline node that isn't text as the editor writes it alone. */
  atom(node: Node): string;
};

/**
 * A textblock, its text from `pos` to `end`, or a block drawn whole, as a
 * rule or math, from before it to after it; and where it is in its blocks'
 * Markdown. Positions are from the start of the first of those blocks.
 */
type Leaf = {
  readonly node: Node;
  readonly pos: number;
  readonly end: number;
  readonly from: number;
  readonly to: number;
  /** Where its text starts, past a fence's first line or a cell's `|`. */
  readonly text: number;
  /** Where each node in it that isn't text is, in order, as far as it's known. */
  readonly atoms: readonly (Span | null)[];
};

/** Blocks' Markdown, the same with only the text that shows left in it (`onlyText`), and where that is. */
type Written = {
  readonly markdown: string;
  readonly text: string;
  readonly spans: readonly TextSpan[];
};

/** One character of a textblock, or a node in it that isn't text, and where it's written. */
type Piece = {
  readonly pos: number;
  readonly end: number;
  readonly from: number;
  readonly to: number;
  readonly atom: boolean;
  /** What's after it is on the next line. */
  readonly breaks: boolean;
};

const isLeaf = (node: Node) => node.isTextblock || (node.isBlock && node.isLeaf);

// `nodes`' textblocks and blocks drawn whole, in order, each with the
// nodes it's in, nearest first; an empty paragraph at the top, which
// writes as nothing, left out.
function leavesIn(nodes: readonly Node[]) {
  const found: { node: Node; pos: number; within: Node[] }[] = [];
  const visit = (node: Node, pos: number, within: Node[]) => {
    if (isLeaf(node)) return void found.push({ node, pos, within });
    node.forEach((child, offset) => visit(child, pos + 1 + offset, [node, ...within]));
  };
  let pos = 0;
  for (const node of nodes) {
    const blank = node.type.name === 'paragraph' && node.content.size === 0;
    if (!blank) visit(node, pos, []);
    pos += node.nodeSize;
  }
  return found;
}

// Where a leaf read is in the text it was read from: its own place, else
// what it holds, as a paragraph made around HTML, else what it's in, as an
// empty list item's or a table cell's paragraph.
function spanIn(node: Node, within: readonly Node[]): Span | null {
  const own = nodeSpan(node);
  if (own) return own;
  const inside = node.content.content.map(nodeSpan);
  const [first, last] = [inside[0], inside.at(-1)];
  // Text has none of its own, so only where it's other nodes at both ends.
  if (first && last) return { from: first.from, to: last.to };
  for (const around of within) {
    const span = nodeSpan(around);
    if (span) return span;
  }
  return null;
}

// Where the text of `node`, written from `from` to `to`, starts.
function textStart(markdown: string, node: Node, { from, to }: Span, inCell: boolean): number {
  const written = markdown.slice(from, to);
  if (node.type.spec.code) {
    if (!/^[ \t]*(?:`{3}|~{3})/.test(written)) return from;
    const line = written.indexOf('\n');
    return line < 0 ? to : from + line + 1;
  }
  if (node.content.size > 0)
    return inCell ? from + (/^[ \t]*\|/.exec(written)?.[0].length ?? 0) : from;
  // Nothing in it: after the item's bullet, or a cell's first space.
  return inCell && /^[ \t]*\|/.test(written)
    ? from + (/^[ \t]*\| ?(?!\|)/.exec(written)?.[0].length ?? 1)
    : to;
}

// A character written as an entity, as `&amp;`.
const ENTITY = /&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/iy;
const AMPERSAND = /^&(?:amp|#38|#x26);$/i;

// What a line in a quote or an item starts with, which is in the text going on there.
const LINE_STARTS = /\n[ \t]*(?:>[ \t]*)*/g;

// `markdown` with only the text at `spans` left, and its line breaks: no
// text is found in the marks, tags and addresses around it.
function onlyText(markdown: string, spans: readonly Span[]): string {
  const hidden = (written: string) => written.replace(/[^\n]/g, '\0');
  const blank = (from: number, to: number) => hidden(markdown.slice(from, to));
  let [text, at] = ['', 0];
  for (const { from, to } of spans) {
    text += blank(at, from) + markdown.slice(from, to).replace(LINE_STARTS, hidden);
    at = to;
  }
  return text + blank(at, markdown.length);
}

/**
 * The pieces of the textblock `leaf`, in order, each found after the one
 * before: a node in `written`, its blocks' Markdown, and a character in the
 * text that shows. One that can't be found is where it would have been, and
 * moves none after it.
 */
function* piecesOf(
  leaf: Leaf,
  { markdown, text, spans }: Written,
  tools: PlaceTools,
): Generator<Piece> {
  const { node, to } = leaf;
  const inCode = !!node.type.spec.code;
  const shown = inCode ? markdown : text;
  let found = leaf.text;
  // White space not placed yet: what's after it says how far it can be.
  let spaces: { pos: number; end: number; breaks: boolean }[] = [];
  const isSpace = (at: number) => at < to && /\s/.test(shown[at] ?? '');
  // Where text goes on after what's found, past marks that show nothing.
  const onward = () => {
    let at = found;
    while (at < to && shown[at] === '\0') at++;
    return at;
  };
  const isVerbatim = (at: number) =>
    inCode || spans.some(({ from, to, verbatim }) => verbatim && from <= at && at < to);
  // The entity at `at`, which stands for one character.
  const entityAt = (at: number) => {
    ENTITY.lastIndex = at;
    const entity = ENTITY.exec(shown)?.[0];
    return entity && !isVerbatim(at) ? entity : undefined;
  };
  function* placeSpaces(until: number): Generator<Piece> {
    for (const { breaks, ...space } of spaces) {
      let from = found;
      while (from < until && !isSpace(from)) from++;
      const there = from < until;
      yield {
        ...space,
        from: there ? from : found,
        to: there ? from + 1 : found,
        atom: false,
        breaks,
      };
      if (there) found = from + 1;
    }
    spaces = [];
  }
  // Those right after what's found, written as they are or as entities (`&nbsp;`).
  function* placeSpacesHere(): Generator<Piece> {
    for (let space = spaces[0]; space; space = spaces[0]) {
      const from = onward();
      const length = isSpace(from) ? 1 : entityAt(from)?.length;
      if (length === undefined) return;
      spaces.shift();
      found = from + length;
      yield { ...space, from, to: found, atom: false };
    }
  }
  // Where white space right after what's found ends: that at the text's end is only there.
  const spaceEnd = () => {
    let at = found;
    while (isSpace(at)) at++;
    return at;
  };
  let atoms = 0;
  for (let i = 0, offset = 0; i < node.childCount; i++) {
    const child = node.child(i);
    const pos = leaf.pos + offset;
    offset += child.nodeSize;
    if (!child.isText) {
      const end = pos + child.nodeSize;
      const span = leaf.atoms[atoms++];
      yield* placeSpacesHere();
      if (child.type.name === 'hardbreak') {
        yield* placeSpaces(spaceEnd());
        const line = markdown.indexOf('\n', found);
        const from = found;
        if (line >= 0 && line < to) found = line + 1;
        yield { pos, end, from, to: found, atom: true, breaks: true };
        continue;
      }
      const written = span ? '' : tools.atom(child).trim();
      const at = span ? span.from : written === '' ? -1 : markdown.indexOf(written, found);
      const length = span ? span.to - span.from : written.length;
      const there = at >= found && at + length <= to;
      yield* placeSpaces(there ? at : spaceEnd());
      const from = there ? at : found;
      if (there) found = at + length;
      yield { pos, end, from, to: found, atom: true, breaks: false };
      continue;
    }
    let place = pos;
    for (const char of child.text ?? '') {
      const [start, end] = [place, place + char.length];
      place = end;
      if (/\s/.test(char)) {
        spaces.push({ pos: start, end, breaks: char === '\n' });
        continue;
      }
      yield* placeSpacesHere();
      const next = onward();
      const written = entityAt(next);
      // An `&` of its own may start what looks like one, as in an address.
      const entity = written && (char !== '&' || AMPERSAND.test(written)) ? written : null;
      const at = entity ? next : shown.indexOf(char, found);
      // A backslash is written as two, but where text is as it's written.
      const escaped = char === '\\' && shown[at + 1] === '\\' && !isVerbatim(at);
      const length = entity?.length ?? (escaped ? 2 : char.length);
      const there = at >= 0 && at + length <= to;
      yield* placeSpaces(there ? at : spaceEnd());
      const from = there ? at : found;
      if (there) found = at + length;
      yield { pos: start, end, from, to: found, atom: false, breaks: false };
    }
    yield* placeSpacesHere();
  }
  yield* placeSpacesHere();
  yield* placeSpaces(spaceEnd());
}

// Where the nodes in `read` that aren't text are, if `node` has as many of the same.
function atomsIn(node: Node, read: Node | undefined): (Span | null)[] {
  const atoms = (of: Node) => of.content.content.filter((child) => !child.isText);
  const [mine, theirs] = [atoms(node), read ? atoms(read) : []];
  return mine.length === theirs.length && mine.every((atom, i) => atom.type === theirs[i]?.type)
    ? theirs.map(nodeSpan)
    : [];
}

// Where each leaf of `nodes` is in `markdown`, which they're written as: as
// reading it alone finds each, or, if that makes others, as a table whose
// missing cells were filled in, where its text is found, in turn.
function leavesOf(
  nodes: readonly Node[],
  markdown: string,
  tools: PlaceTools,
): Written & { leaves: Leaf[] } {
  const mine = leavesIn(nodes);
  let read: ReturnType<typeof leavesIn> = [];
  let text = markdown;
  let spans: readonly TextSpan[] = [];
  try {
    const doc = tools.parse(markdown);
    read = leavesIn(doc.content.content);
    const shown = textSpans(doc);
    if (shown) [text, spans] = [onlyText(markdown, shown), shown];
  } catch {
    // Found in turn.
  }
  const alike =
    read.length === mine.length && read.every(({ node }, i) => node.type === mine[i]?.node.type);
  const written = { markdown, text, spans };
  const leaves: Leaf[] = [];
  for (const [i, { node, pos }] of mine.entries()) {
    const there = alike ? read[i] : undefined;
    const last = leaves.at(-1)?.to ?? 0;
    const span = there && spanIn(there.node, there.within);
    const inside = node.isTextblock ? 1 : 0;
    const inCell = there?.within[0]?.type.spec['tableRole'] !== undefined;
    const leaf = {
      node,
      pos: pos + inside,
      end: pos + node.nodeSize - inside,
      ...(span ?? { from: last, to: markdown.length }),
      atoms: atomsIn(node, there?.node),
    };
    const placed = {
      ...leaf,
      text: span ? textStart(markdown, node, span, inCell) : last,
    };
    if (span) leaves.push(placed);
    else {
      let [from, to]: [number | null, number] = [null, last];
      if (node.isTextblock)
        for (const piece of piecesOf(placed, written, tools)) {
          from ??= piece.from;
          to = piece.to;
        }
      leaves.push({ ...placed, from: from ?? last, to, text: from ?? last });
    }
  }
  return { ...written, leaves };
}

/**
 * Which of `items`, in order in `text`, the place `at` is in; else, between
 * two, the next for a selection's start, the one before for its end, and
 * for a cursor, the one fewer lines away, so it stays on its line.
 */
function nearest<T extends Span>(items: readonly T[], text: string, at: number, side: Side) {
  const inside = items.find(
    ({ from, to }) =>
      (side === 'end' ? from < at : from <= at) && (side === 'start' ? at < to : at <= to),
  );
  if (inside) return inside;
  const before = items.findLast(({ to }) => to <= at);
  const after = items.find(({ from }) => from >= at);
  if (!before || !after) return before ?? after;
  if (side !== 'cursor') return side === 'start' ? after : before;
  const lines = (from: number, to: number) => text.slice(from, to).split('\n').length;
  return lines(before.to, at) <= lines(at, after.from) ? before : after;
}

// Leaves worked out for blocks, by the first, while it's there.
type Known = Written & { nodes: readonly Node[]; leaves: Leaf[] };
const known = new WeakMap<Node, Known>();

/**
 * Places in a document and in `text`, what the page holds for it, each as
 * the other: to the character where the block's text is found as it's
 * written, else the nearest in its block. A place in Markdown's own marks
 * is beside the text they mark, and one in a block drawn whole, that block.
 */
export class Places {
  readonly text: string;
  readonly #blocks: readonly PlacedBlocks[];
  readonly #tools: PlaceTools;

  constructor(text: string, blocks: readonly PlacedBlocks[], tools: PlaceTools) {
    this.text = text;
    this.#blocks = blocks;
    this.#tools = tools;
  }

  #within(block: PlacedBlocks) {
    const raw = this.text.slice(block.from, block.to);
    const markdown = withLf(raw);
    const [first] = block.nodes;
    const was = first && known.get(first);
    const same =
      was?.markdown === markdown &&
      was.nodes.length === block.nodes.length &&
      was.nodes.every((node, i) => node === block.nodes[i]);
    if (same) return { raw, ...was };
    const { nodes } = block;
    const now = { nodes, ...leavesOf(nodes, markdown, this.#tools) };
    if (first) known.set(first, now);
    return { raw, ...now };
  }

  /** Where `pos` in the document is in the text. */
  toText(pos: number, side: Side = 'cursor'): number {
    const block = this.#blocks.findLast((block) => block.pos <= pos) ?? this.#blocks[0];
    if (!block) return 0;
    const { raw, leaves, ...written } = this.#within(block);
    const at = pos - block.pos;
    const leaf =
      leaves.find((leaf) => leaf.pos <= at && at <= leaf.end) ??
      (side === 'end'
        ? (leaves.findLast((leaf) => leaf.end < at) ?? leaves[0])
        : (leaves.find((leaf) => leaf.pos > at) ?? leaves.at(-1)));
    if (!leaf) return block.from;
    return block.from + rawPlace(raw, this.#written(leaf, written, at, side));
  }

  // Where `at`, in or beside `leaf`, is in its blocks' Markdown.
  #written(leaf: Leaf, written: Written, at: number, side: Side): number {
    if (!leaf.node.isTextblock) return side === 'end' || at >= leaf.end ? leaf.to : leaf.from;
    let before: Piece | undefined;
    for (const piece of piecesOf(leaf, written, this.#tools)) {
      if (piece.pos >= at) {
        const next = side === 'start' || !before || (side === 'cursor' && before.breaks);
        return next ? piece.from : before!.to;
      }
      before = piece;
    }
    return before?.to ?? leaf.text;
  }

  /** Where `at` in the text is in the document: in a block drawn whole, just before or after it. */
  toDoc(offset: number, side: Side = 'cursor'): number {
    // Not inside a CRLF line break, which is one place.
    const at = this.text.slice(offset - 1, offset + 1) === '\r\n' ? offset - 1 : offset;
    const block = nearest(this.#blocks, this.text, at, side);
    if (!block) return 0;
    const { raw, leaves, ...written } = this.#within(block);
    const there = withLf(raw.slice(0, Math.max(0, at - block.from))).length;
    const leaf = nearest(leaves, written.markdown, there, side);
    return block.pos + (leaf ? this.#shown(leaf, written, there, side) : 0);
  }

  // Where `at` in its blocks' Markdown, in or beside `leaf`, is in them.
  #shown(leaf: Leaf, written: Written, at: number, side: Side): number {
    if (!leaf.node.isTextblock) {
      if (side === 'end') return at >= leaf.to ? leaf.end : leaf.pos;
      return side === 'start' && at > leaf.from ? leaf.end : leaf.pos;
    }
    let end = leaf.pos;
    for (const { pos, end: next, from, to, atom, breaks } of piecesOf(leaf, written, this.#tools)) {
      if (side === 'start' && to > at) return pos;
      // A line's end, past the marks that close it, is before its break.
      if (breaks && at < to) return side === 'end' ? end : pos;
      if (side === 'end' && from >= at) return end;
      if (side === 'cursor' && from >= at) return pos;
      // In a node drawn whole, as a wikilink: whichever side is nearer.
      if (side === 'cursor' && atom && at < to) return at - from < to - at ? pos : next;
      end = next;
    }
    return end;
  }
}
