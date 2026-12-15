// The page's own text as the app's reader shows it (protocol section 5.9,
// ADR 0014 decision 5), read from the DOM: where a selection is in it, the
// range of a passage, and passages underlined. Apart from the panel's
// words, so the phone reader's own script (`apps/mobile-editor`) reads a
// page's text by the same rules, with nothing else of the app.
import { findQuote, type QuoteText } from '@wikistow/client/passages';

/**
 * A part of the page as read that the app or a plugin draws from outside
 * the version, marked with its source (`ownSource`), which the page's own
 * text takes in its place: a wikilink, math, a property reference, a
 * claimed span, a query table, a diagram or a plugin block.
 */
export const QUOTE_SOURCE = 'data-quote-source';
/** Marks such a part that stands as a block of its own. */
export const QUOTE_BLOCK = 'data-quote-block';
/** Marks the app's own reading of the body, where a passage can be chosen. */
export const QUOTE_ROOT = 'data-quote-root';

// What a page as read shows that isn't its words: controls, what only a
// screen reader hears, and the labels the app draws over code and alerts;
// and what another reader marks as not the page's own (`data-quote-skip`),
// as the phone's names a linked file beside its link's text.
const SKIPPED =
  'button, script, style, textarea, input, select, [aria-hidden="true"], .sr-only, .code-language, .markdown-alert-title, [data-quote-skip]';

const inline = (display: string) => display.startsWith('inline') || display === 'contents';

// Whether `node`, beside a run of spaces, starts or ends a line there, so
// the spaces show as nothing: none, a block, or a line break.
const endsLine = (node: Node | null) =>
  !node ||
  (node instanceof Element && (node.localName === 'br' || !inline(getComputedStyle(node).display)));

const hidden = (element: Element) =>
  element.checkVisibility?.({ visibilityProperty: true }) === false &&
  getComputedStyle(element).display !== 'contents';

const skipped = (node: Node | null) =>
  node instanceof Element && (node.matches(SKIPPED) || hidden(node));

/** A text node of the body, or a part taken as its source, at its offset in the text. */
type Piece = { node: Node; at: number; length: number; atom: boolean };

export type OwnText = { text: string; pieces: Piece[] };

/**
 * The page's own text as the reader shows it in `root` (section 5.9):
 * its words, a line break between blocks, and each part marked
 * `QUOTE_SOURCE` as its source. Line breaks and tabs within a paragraph
 * read as the spaces they show as; code keeps its own.
 */
export function readOwnText(root: Element): OwnText {
  let text = '';
  const pieces: Piece[] = [];
  const separate = () => {
    if (text !== '' && !text.endsWith('\n')) text += '\n';
  };
  const visit = (node: Node, keepsSpace: boolean) => {
    if (node instanceof Text) {
      // Space between blocks, or at a line's start or end, as the HTML has
      // it, which shows as nothing. Between words and inline parts it shows.
      // So does the space after a task's box.
      if (
        !keepsSpace &&
        /^\s*$/.test(node.data) &&
        (endsLine(node.previousSibling) ||
          endsLine(node.nextSibling) ||
          skipped(node.previousSibling))
      )
        return;
      const data = keepsSpace ? node.data : node.data.replace(/[\n\r\t]/g, ' ');
      pieces.push({ node, at: text.length, length: data.length, atom: false });
      text += data;
      return;
    }
    if (!(node instanceof Element) || skipped(node)) return;
    if (node.localName === 'br') {
      text += '\n';
      return;
    }
    const source = node.getAttribute(QUOTE_SOURCE);
    if (source !== null) {
      const block = node.hasAttribute(QUOTE_BLOCK);
      if (block) separate();
      pieces.push({ node, at: text.length, length: source.length, atom: true });
      text += source;
      if (block) separate();
      return;
    }
    const style = getComputedStyle(node);
    const block = !inline(style.display);
    const keeps = keepsSpace || /^(pre|break-spaces)/.test(style.whiteSpace);
    if (block) separate();
    for (const child of node.childNodes) visit(child, keeps);
    if (block) separate();
  };
  visit(root, false);
  return { text, pieces };
}

/** Where `range` is in `own`'s text: a part taken as its source counts whole. */
export function offsetsOf({ pieces }: OwnText, range: Range): { from: number; to: number } | null {
  let from: number | null = null;
  let to = 0;
  for (const piece of pieces) {
    if (!range.intersectsNode(piece.node)) continue;
    const start =
      !piece.atom && range.startContainer === piece.node ? piece.at + range.startOffset : piece.at;
    const end =
      !piece.atom && range.endContainer === piece.node
        ? piece.at + range.endOffset
        : piece.at + piece.length;
    from ??= start;
    to = end;
  }
  return from === null ? null : { from, to };
}

/** The DOM range of `from` to `to` in `own`'s text, a part taken as its source whole. */
export function rangeOf({ pieces }: OwnText, from: number, to: number): Range | null {
  const first = pieces.find((p) => p.at + p.length > from);
  const last = pieces.findLast((p) => p.at < to);
  if (!first || !last) return null;
  const range = document.createRange();
  if (first.atom) range.setStartBefore(first.node);
  else range.setStart(first.node, Math.max(0, from - first.at));
  if (last.atom) range.setEndAfter(last.node);
  else range.setEnd(last.node, Math.min(last.length, to - last.at));
  return range;
}

/** The selection's range, when it is inside `root` and selects something. */
export function selectedIn(root: Element): Range | null {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  return root.contains(range.commonAncestorContainer) ? range : null;
}

const highlights = () =>
  typeof CSS !== 'undefined' && 'highlights' in CSS ? CSS.highlights : null;

/** Where the passages are underlined (`::highlight(comment-passage)` in app.css). */
const UNDERLINE = 'comment-passage';

/**
 * Underline each passage of `quotes` found in `root` with the CSS Custom
 * Highlight API, leaving the page as drawn as it is. Returns each one's
 * range, for clicks, by its key.
 */
export function underline<K>(
  root: Element,
  quotes: readonly { key: K; quote: QuoteText }[],
): { key: K; range: Range }[] {
  const own = readOwnText(root);
  const shown = quotes.flatMap(({ key, quote }) => {
    const match = findQuote(own.text, quote);
    const range = match && rangeOf(own, match.from, match.to);
    return range ? [{ key, range }] : [];
  });
  highlights()?.set(UNDERLINE, new Highlight(...shown.map((s) => s.range)));
  return shown;
}

export const clearUnderlines = () => highlights()?.delete(UNDERLINE);

/** The text position under a point, where the browser can tell. */
export function pointAt(x: number, y: number): { node: Node; offset: number } | null {
  if (document.caretPositionFromPoint) {
    const at = document.caretPositionFromPoint(x, y);
    return at && { node: at.offsetNode, offset: at.offset };
  }
  const range = document.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}
