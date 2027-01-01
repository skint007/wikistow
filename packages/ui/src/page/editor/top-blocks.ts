import type { TextEdit } from '../link-renames';

/** A top-level block of a page's text: a whole list, quote, table, footnote, paragraph or fence. */
export type TopBlock = {
  readonly text: string;
  /** The blank lines after it. */
  readonly gap: string;
};

export type TopBlocks = {
  /** The blank lines before the first. */
  readonly lead: string;
  readonly blocks: readonly TopBlock[];
  /** Whether the last is code, math or HTML that nothing closes, so what's put after it is in it. */
  readonly open: boolean;
};

const BLANK = /^\s*$/;
// A heading is a block, with blank lines around it or not.
const HEADING = /^#{1,6}(?=\s|$)/;
export const isHeading = (text: string) => HEADING.test(text);
// An item of a list that's in nothing, and its marker: a new one is a new list.
const ITEM = /^(?!([-*])(?:[ \t]*\1){2,}\s*$)(?:([-*+])|\d{1,9}([.)]))(?=\s|$)/;
// What goes on over blank lines, and what closes each.
const HTML: [RegExp, RegExp][] = [
  [/^ {0,3}<(?:pre|script|style|textarea)(?:[\s>]|$)/i, /<\/(?:pre|script|style|textarea)>/i],
  [/^ {0,3}<!--/, /-->/],
  [/^ {0,3}<\?/, /\?>/],
  [/^ {0,3}<!\[CDATA\[/, /\]\]>/],
  [/^ {0,3}<![a-z]/i, />/],
];

/** What closes the code, math or HTML `line` starts, if it does and isn't closed on it. */
function opens(line: string): RegExp | null {
  const fence = /^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/.exec(line.trimEnd());
  const marks = fence?.[1] ?? fence?.[2];
  if (marks) return new RegExp(`^ {0,3}[${marks[0]}]{${marks.length},}\\s*$`);
  const math = /^ {0,3}(\${2,})$/.exec(line.trimEnd())?.[1];
  if (math) return new RegExp(`\\\${${math.length}}\\s*$`);
  const html = HTML.find(([start]) => start.test(line));
  return html && !html[1].test(line) ? html[1] : null;
}

/** An item line's marker, if `line` is one. */
const markerIn = (line: string) => {
  const item = ITEM.exec(line);
  return item?.[2] ?? item?.[3] ?? null;
};

/**
 * `text` as its top-level blocks, by its lines alone, as it's cut again with
 * every key. Two with no blank line between, but for a heading, or whose
 * second may be in the first, are one: never is one block two.
 */
export function topBlocks(text: string): TopBlocks {
  const blocks: { text: string; gap: string }[] = [];
  let lead = '';
  let now: { text: string; gap: string } | null = null;
  // The markers of the lists in `now` that aren't in others' items, as far as that's known.
  let lists = '';
  // How far in what's in its last item is; 0 if it may be over.
  let within: number | null = null;
  // Whether it may be HTML up to a blank line, where nothing else starts.
  let html = false;
  // Whether the line before was a heading, whose end it is.
  let titled = false;
  // What closes the code, math or HTML it's in, or null, each way it may be read.
  let closes: (RegExp | null)[] = [null];
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const inside = closes.some((each) => each !== null);
    if (BLANK.test(line)) {
      html = false;
      if (now && inside) [now.text, now.gap] = [now.text + now.gap + line, ''];
      else if (now) now.gap += line;
      else lead += line;
      continue;
    }
    const marker = markerIn(line);
    const on =
      now?.gap === '' || /^[ \t]/.test(line) || (marker !== null && lists.includes(marker));
    const heading = !inside && !html && HEADING.test(line);
    if (now && !heading && !titled && (inside || on)) {
      now.text += now.gap + line;
      now.gap = '';
    } else {
      now = { text: line, gap: '' };
      blocks.push(now);
      [lists, within, html] = ['', null, false];
    }
    titled = heading;
    if (!closes.includes(null)) {
      closes = closes.map((each) => (each?.test(line) ? null : each));
      continue;
    }
    const depth = /^ */.exec(line)?.[0].length ?? 0;
    const start = opens(line);
    // At the page's edge it's its own; further in it may be an item's, and closed with it.
    const ways = !start
      ? [null]
      : !html && (depth === 0 || within === null || (within > 0 && depth < within))
        ? [start]
        : !html && within !== null && within > 0
          ? [null]
          : [null, start];
    const next = closes.flatMap((each) =>
      each === null ? ways : each.test(line) ? [null] : [each],
    );
    closes = next.filter((each, i) => next.findIndex((one) => String(one) === String(each)) === i);
    if (marker !== null) {
      // Right under text or HTML, it may be more of that.
      const sure = !inside && !html && (now.text === line || lists !== '');
      lists += marker;
      const spaces = /^\S+( {1,4})\S/.exec(line)?.[1];
      within = spaces && sure ? /^\S+/.exec(line)![0].length + spaces.length : 0;
    } else if (depth < Math.max(within ?? 0, 4)) {
      const other = markerIn(line.trimStart());
      if (other !== null && (!within || depth < within)) lists += other;
      if (within === null ? other !== null : depth < within) within = 0;
    }
    html ||= /^ {0,3}<[a-z/]/i.test(line);
  }
  return { lead, blocks, open: closes.some((each) => each !== null) };
}

/**
 * Where `markdown` goes in `text`, LF text, as a block of its own, and with
 * what blank lines around it: at `at` if that's between two blocks, else
 * after the one it's in, or before if nothing closes that.
 */
export function asBlock(text: string, at: number, markdown: string): TextEdit {
  const { lead, blocks, open } = topBlocks(text);
  let place = at;
  let start = lead.length;
  for (const [i, block] of blocks.entries()) {
    const end = start + block.text.length;
    if (at <= start) break;
    place = open && i === blocks.length - 1 ? start : Math.max(at, end);
    if (at <= end) break;
    start = end + block.gap.length;
  }
  const [before, after] = [text.slice(0, place), text.slice(place)];
  const first = before.trim() === '';
  const over = /^[ \t]*\n[ \t]*(?:\n|$)/.test(after);
  const breaks = after.trim() !== '' ? (over ? 0 : /^[ \t]*\n/.test(after) ? 1 : 2) : 0;
  const ends = after === '' && before.endsWith('\n') ? 1 : breaks;
  const begins = first || /\n[ \t]*\n[ \t]*$/.test(before) ? 0 : /\n[ \t]*$/.test(before) ? 1 : 2;
  return { from: place, to: place, insert: '\n'.repeat(begins) + markdown + '\n'.repeat(ends) };
}

/** Each item line of `text` that's in no other item, and not in code, by where it starts, and its marker. */
function itemsOf(text: string): { at: number; line: string; marker: string }[] {
  const found: { at: number; line: string; marker: string }[] = [];
  let closes: { end: RegExp; within: boolean } | null = null;
  // How far in an item's own is, at least.
  let own = 4;
  let at = 0;
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const start = at;
    at += line.length;
    // An item's is closed with it.
    if (closes?.within && /^\S/.test(line)) closes = null;
    if (closes) {
      if (closes.end.test(closes.within ? line.trimStart() : line)) closes = null;
      continue;
    }
    const inner = line.trimStart();
    const [depth, marker] = [line.length - inner.length, markerIn(inner)];
    if (marker !== null && depth < own) {
      if (found.length === 0) own = depth + (/^\d/.test(inner) ? 3 : 2);
      found.push({ at: start, line, marker });
    }
    const text = inner.replace(/^(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+/, '');
    const end = opens(text);
    if (end) closes = { end, within: depth > 0 || text !== inner };
  }
  return found;
}

/** `text`, its items with the marker `marker`, or `.` or `)` after their numbers, if it's a list. */
export function markedAs(text: string, marker: string): string {
  if (markerIn(text.replace(/^ {1,3}/, '')) === null) return text;
  let marked = '';
  let from = 0;
  for (const { at, line, marker: was } of itemsOf(text)) {
    const ordered = '.)'.includes(was);
    const now = ordered === '.)'.includes(marker) ? marker : ordered ? '.' : '-';
    marked += text.slice(from, at) + line.replace(/^( *\d*)[-*+.)]/, `$1${now}`);
    from = at + line.length;
  }
  return marked + text.slice(from);
}

/**
 * `text`, with another marker if it's a list that'd read as one with that
 * right before or after it, as two of the same marker do however many blank
 * lines are between; null if there's no other.
 */
export function apartFrom(text: string, before: string, after: string): string | null {
  const marker = markerIn(text.replace(/^ {1,3}/, ''));
  if (marker === null) return text;
  // Text may go on at the page's edge after its last item: it's in the list still.
  const beside = [itemsOf(before).at(-1)?.marker, markerIn(after.replace(/^ {1,3}/, ''))];
  if (!beside.includes(marker)) return text;
  const all = '.)'.includes(marker) ? ['.', ')'] : ['-', '*', '+'];
  // Nor one that makes a rule of an item, as `* ***` is.
  const items = itemsOf(text).length;
  const other = all
    .filter((each) => !beside.includes(each))
    .map((each) => markedAs(text, each))
    .find((each) => itemsOf(each).length === items);
  return other ?? null;
}
