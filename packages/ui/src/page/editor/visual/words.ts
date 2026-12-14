import type { Node, ResolvedPos } from '@milkdown/kit/prose/model';

// Where words end in a textblock, for text from outside (#1067): another's
// change is split around text both versions have only in whole words, and
// a selection keeps to its text only where its ends stay at word ends.
// Where two links meet is a word end too (#1108): two side by side are
// two words, whatever text they hold, though read without their ids
// they're one.

// A word character: a letter, a mark on one (a Devanagari vowel sign), a
// decimal digit, or `_`, so an identifier is one word. Not other numbers,
// as `Ⅲ` or `½`, which stand beside a word as a sign does.
const WORD = /^[\p{L}\p{M}\p{Nd}_]$/u;

/** One character a place, as `block`'s inline content has them: a leaf, as an image, is U+FFFC, no word character. */
function placesText(block: Node): string {
  let text = '';
  block.forEach((child) => {
    text += child.isText ? (child.text ?? '') : '\uFFFC'.repeat(child.nodeSize);
  });
  return text;
}

const high = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const low = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/** Whether the character `text` has at `at`, a code unit, either half of a pair, is a word character. */
export function wordAt(text: string, at: number): boolean {
  if (at < 0 || at >= text.length) return false;
  const start = low(text.charCodeAt(at)) && at > 0 && high(text.charCodeAt(at - 1)) ? at - 1 : at;
  const point = text.codePointAt(start);
  return point !== undefined && WORD.test(String.fromCodePoint(point));
}

/**
 * Whether `at`, a place in `text`, is a word end: the characters either
 * side not both word characters, and not between the halves of a pair.
 * Its start and end are.
 */
export function wordEnd(text: string, at: number): boolean {
  if (at <= 0 || at >= text.length) return true;
  if (high(text.charCodeAt(at - 1)) && low(text.charCodeAt(at))) return false;
  return !(wordAt(text, at - 1) && wordAt(text, at));
}

const linkOf = (node: Node) => node.marks.find((mark) => mark.type.name === 'link');

// Whether two links meet between `before` and `after`, side by side, told
// apart by their ids. Not a link and plain text: `[API](u)s` is one word,
// as it reads, and another's copy of it is no copy of `API` (`copyCounts`).
function linkEdge(before: Node, after: Node): boolean {
  const [a, b] = [linkOf(before), linkOf(after)];
  return !!a && !!b && !a.eq(b);
}

/**
 * Whether each place in `block`'s inline content is a word end: as
 * `wordEnd` says of its text, or where two links meet (`linkEdge`).
 * Of a block whose links have their ids, so two side by side are two.
 */
export function wordEnds(block: Node): (at: number) => boolean {
  const text = placesText(block);
  const edges = new Set<number>();
  let before: Node | null = null;
  block.forEach((child, offset) => {
    if (before && linkEdge(before, child)) edges.add(offset);
    before = child;
  });
  return (at) => edges.has(at) || wordEnd(text, at);
}

/** Whether `$at`, in a document, is a word end (`wordEnds`): anywhere but in a textblock, it is. */
export function wordEndIn($at: ResolvedPos): boolean {
  if (!$at.parent.inlineContent) return true;
  const [before, after] = [$at.nodeBefore, $at.nodeAfter];
  if (before && after && linkEdge(before, after)) return true;
  // Two characters each side, so a pair is whole.
  const left = before?.isText ? (before.text ?? '').slice(-2) : before ? '\uFFFC' : '';
  const right = after?.isText ? (after.text ?? '').slice(0, 2) : after ? '\uFFFC' : '';
  return wordEnd(left + right, left.length);
}
