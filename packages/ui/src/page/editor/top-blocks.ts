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
 * every key. Two with no blank line between, or whose second may be in the
 * first, are one: never is one block two.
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
    if (now && (inside || on)) {
      now.text += now.gap + line;
      now.gap = '';
    } else {
      now = { text: line, gap: '' };
      blocks.push(now);
      [lists, within, html] = ['', null, false];
    }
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

/** The marker of the list a block that reads `text` starts with, or ends with if `last`; null if none. */
function markerOf(text: string, last = false): string | null {
  const line = last ? /(?:^|\n)(?=\S)([^\n]*)(?:\r?\n(?:[ \t][^\n]*)?)*$/.exec(text)?.[1] : text;
  return markerIn(line ?? '');
}

/** `text`, its items with the marker `marker`, or `.` or `)` after their numbers, if it's a list. */
export function markedAs(text: string, marker: string): string {
  const was = markerOf(text);
  if (was === null || was === marker) return text;
  const ordered = '.)'.includes(was);
  const now = ordered && !'.)'.includes(marker) ? '.' : marker;
  // Not lines of code in it, which are as far in as it is.
  return ordered
    ? text.replace(/^(\d{1,9})[.)](?=\s|$)/gm, `$1${now}`)
    : text.replace(/^[-*+](?=\s|$)/gm, now);
}

/**
 * `text`, with another marker if it's a list that'd read as one with that
 * right before or after it, as two of the same marker do however many blank
 * lines are between; null if there's no other.
 */
export function apartFrom(text: string, before: string, after: string): string | null {
  const marker = markerOf(text);
  if (marker === null) return text;
  const beside = [markerOf(before, true), markerOf(after)];
  if (!beside.includes(marker)) return text;
  const all = '.)'.includes(marker) ? ['.', ')'] : ['-', '*', '+'];
  const other = all.find((each) => !beside.includes(each));
  return other ? markedAs(text, other) : null;
}
