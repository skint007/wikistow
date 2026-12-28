import { ParserReady, parserCtx, remarkCtx, schemaCtx } from '@milkdown/kit/core';
import type { MilkdownPlugin } from '@milkdown/kit/ctx';
import type { Node, Schema } from '@milkdown/kit/prose/model';
import { ParserState, type MarkdownNode, type RemarkParser } from '@milkdown/kit/transformer';
import type { Parent, Root, RootContent } from 'mdast';

// Where each top-level block of a document was read from (ADR 0015
// decision 3, step 2), so a block nobody edited is written back as its
// source, not in the editor's style.

/** Where a top-level block is in a text: from its first character to just after its last. */
export type Span = { readonly from: number; readonly to: number };

/**
 * A document and the page text it holds, with where each of its top-level
 * blocks is in that text, in order; null for one whose place can't be told,
 * which is written in the editor's style. Text between blocks is the page's
 * own.
 */
export type Source = {
  readonly doc: Node;
  readonly text: string;
  readonly spans: readonly (Span | null)[];
};

// The spans each document read has in the LF text it was read from.
const read = new WeakMap<Node, readonly (Span | null)[]>();

/**
 * Where each top-level block of `doc`, as the editor's parser read it
 * (`readingSpans`), is in the text it was read from; null if it wasn't read
 * so, or its blocks can't be told apart from what was read, as a document
 * the parser filled with an empty paragraph.
 */
export const spansOf = (doc: Node): readonly (Span | null)[] | null => read.get(doc) ?? null;

// Where each block and inline node a parser made, but text, is in the LF
// text it was read from, for places in it (`Places`).
const nodes = new WeakMap<Node, Span>();

/** Where `node`, as a parser that notes spans made it, is in the text it was read from. */
export const nodeSpan = (node: Node): Span | null => nodes.get(node) ?? null;

/** Where text that shows is; `verbatim` if it's written just as it reads, with no escape or entity. */
export type TextSpan = Span & { readonly verbatim: boolean };

// Where the text each document shows is in the LF text it was read from, in
// order, but a code block's: without the marks, tags and addresses around it.
const texts = new WeakMap<Node, readonly TextSpan[]>();

/** Where the text `doc` shows, as a parser that notes spans read it, is in what it was read from. */
export const textSpans = (doc: Node): readonly TextSpan[] | null => texts.get(doc) ?? null;

/** Where the spaces at `at` in `markdown` end. */
function spacesEnd(markdown: string, at: number): number {
  let to = at;
  while (markdown[to] === ' ') to++;
  return to;
}

// What a node that holds text starts and ends with, which is none of it.
const EDGES: Partial<Record<string, readonly [start: RegExp, end: RegExp]>> = {
  heading: [/^#{1,6}[ \t]*/, /$/],
  tableCell: [/^\|?[ \t]*/, /[ \t]*\|?$/],
  strong: [/^[*_]{2}/, /[*_]{2}$/],
  emphasis: [/^[*_]/, /[*_]$/],
  delete: [/^~{1,2}/, /~{1,2}$/],
};

// The places of `tree`'s text in `markdown`, as parsed, before anything
// splits it into nodes that have none. An address the parser finds only
// afterwards (`[see https://…]`) has split its text already: those pieces
// are what's between the nodes beside them.
function textIn(tree: Root, markdown: string): TextSpan[] {
  const found: TextSpan[] = [];
  const spanOf = (node: Root | RootContent): Span | null => {
    const [from, to] = [node.position?.start.offset, node.position?.end.offset];
    return from === undefined || to === undefined ? null : { from, to };
  };
  const visit = (node: Root | RootContent, span: Span | null) => {
    if (!('children' in node)) {
      // An address reads as it's written, `&amp;` in it too, as code does.
      if (span && node.type === 'text')
        found.push({ ...span, verbatim: markdown.slice(span.from, span.to) === node.value });
      if (!span || node.type !== 'inlineCode') return;
      const written = markdown.slice(span.from, span.to);
      const ticks = /^`+/.exec(written)?.[0].length ?? 0;
      const code = written.slice(ticks, -ticks);
      // A space at each end, as around a tick, is only written.
      const padding = /^\s[^]*\S[^]*\s$/.test(code) ? 1 : 0;
      const [from, to] = [span.from + ticks + padding, span.to - ticks - padding];
      found.push({ from, to, verbatim: true });
      return;
    }
    // Where what has no place starts, after the last child that has one.
    let unplaced: number | null = null;
    const written = span ? markdown.slice(span.from, span.to) : markdown;
    const edge = (which: 0 | 1) => EDGES[node.type]?.[which].exec(written)?.[0].length ?? 0;
    let at = (span?.from ?? 0) + edge(0);
    for (const child of node.children) {
      const there = spanOf(child);
      if (!there) {
        unplaced ??= at;
        continue;
      }
      if (unplaced !== null) found.push({ from: unplaced, to: there.from, verbatim: false });
      unplaced = null;
      visit(child, there);
      at = there.to;
    }
    if (unplaced !== null)
      found.push({
        from: unplaced,
        to: (span?.to ?? markdown.length) - edge(1),
        verbatim: false,
      });
    // The spaces it ends with, which show too (`keepEndSpaces`).
    else if (node.type === 'paragraph' || node.type === 'heading') {
      const to = spacesEnd(markdown, at);
      if (to > at) found.push({ from: at, to, verbatim: true });
    }
  };
  visit(tree, spanOf(tree));
  return found;
}

/** Have `state` note where each node it makes is in the text read (`nodeSpan`). */
function noting(state: ParserState) {
  const { next } = state;
  state.next = (read = []) => {
    for (const child of [read].flat()) {
      const content = state.top()?.content;
      const before = content?.length ?? 0;
      next(child);
      const { start, end } = (child as Partial<RootContent>).position ?? {};
      const made = content?.length === before + 1 ? content[before] : undefined;
      if (!made || made.isText || start?.offset === undefined || end?.offset === undefined)
        continue;
      nodes.set(made, { from: start.offset, to: end.offset });
    }
    return state;
  };
}

// Where the line `at` is on starts, if only spaces and tabs are before it
// there, else `at`: a block's place starts after the spaces it's indented
// by, which are part of what it says, as a fence's indent is taken off
// its lines.
function lineStart(markdown: string, at: number): number {
  let from = at;
  while (from > 0 && (markdown[from - 1] === ' ' || markdown[from - 1] === '\t')) from--;
  return from === 0 || markdown[from - 1] === '\n' ? from : at;
}

/**
 * `tree`'s paragraphs and headings with the spaces that end them in
 * `markdown` as text again. Markdown leaves them out, but the writer keeps
 * them as typed (`config.ts`), so a block the editor wrote reads back as it
 * showed. Without them, a block read again in a live session, as one
 * beside someone else's change is, lost the space just typed at its end,
 * and the next letter typed took its place (#691).
 */
function keepEndSpaces(tree: Parent, markdown: string) {
  for (const child of tree.children) {
    if (!('children' in child)) continue;
    if (child.type === 'paragraph' || child.type === 'heading') {
      const last = child.children.at(-1);
      const from = last?.position?.end.offset;
      if (from === undefined) continue;
      const to = spacesEnd(markdown, from);
      const next = markdown[to];
      if (to === from || (next !== undefined && next !== '\n' && next !== '\r')) continue;
      const spaces = markdown.slice(from, to);
      if (last?.type === 'text') last.value += spaces;
      else child.children.push({ type: 'text', value: spaces });
    } else keepEndSpaces(child, markdown);
  }
}

/**
 * Milkdown's reading of Markdown, as the editor's own parser does it, noting
 * where each top-level block came from: a node of the tree read makes most
 * often one block, whose span is its position. One that makes none leaves
 * its text between blocks; one that makes more, or has no position, gives
 * them none.
 */
function reading(schema: Schema, remark: RemarkParser) {
  return (markdown: string): Node => {
    const parsed = remark.parse(markdown) as Root;
    const shown = textIn(parsed, markdown);
    const tree = remark.runSync(parsed, markdown) as Root;
    keepEndSpaces(tree, markdown);
    const state = new ParserState(schema);
    noting(state);
    // As the document's own runner does (`injectRoot`), a child at a time.
    state.openNode(schema.topNodeType);
    const spans: (Span | null)[] = [];
    for (const child of tree.children) {
      const before = state.top()?.content.length ?? 0;
      state.next(child as MarkdownNode);
      const made = (state.top()?.content.length ?? 0) - before;
      const { start, end } = child.position ?? {};
      const span =
        made === 1 && start?.offset !== undefined && end?.offset !== undefined
          ? { from: lineStart(markdown, start.offset), to: end.offset }
          : null;
      for (let i = 0; i < made; i++) spans.push(span);
    }
    const doc = state.toDoc();
    texts.set(doc, shown);
    if (doc.childCount === spans.length && spans.length > 0) read.set(doc, spans);
    return doc;
  };
}

/** The editor's parser, as it reads, noting each document's spans (`spansOf`). */
export const readingSpans: MilkdownPlugin = (ctx) => async () => {
  await ctx.wait(ParserReady);
  ctx.set(parserCtx, reading(ctx.get(schemaCtx), ctx.get(remarkCtx)));
};

/**
 * `spans`, in increasing order, from places in `withLf(text)` to the same
 * places in `text`: each CRLF is one character there, and two here.
 */
export function inText(text: string, spans: readonly (Span | null)[]): (Span | null)[] {
  // Where each CRLF is, as a place in the LF text.
  const pairs: number[] = [];
  for (let at = text.indexOf('\r\n'); at >= 0; at = text.indexOf('\r\n', at + 2))
    pairs.push(at - pairs.length);
  let k = 0;
  const place = (lf: number) => {
    while (k < pairs.length && (pairs[k] ?? Infinity) < lf) k++;
    return lf + k;
  };
  return spans.map((span) => span && { from: place(span.from), to: place(span.to) });
}

/** Where `lf`, a place in `withLf(text)`, is in `text`. */
export function rawPlace(text: string, lf: number): number {
  let at = 0;
  for (let seen = 0; seen < lf && at < text.length; seen++)
    at += text.startsWith('\r\n', at) ? 2 : 1;
  return at;
}
