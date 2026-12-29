import { pageMerge } from '@wikistow/client';
import { parseMarkdown } from '@wikistow/client/markdown';
import { diffArrays } from 'diff';
import {
  akin,
  has,
  Parents,
  sameAs,
  SPLIT,
  wordsOf,
  type Holder,
  type Place,
} from './block-parents.ts';

/**
 * Text the visual editor is to be given, which its check still holds back,
 * and what the person writes in the editor meanwhile, merged into it by
 * block (`mergeBlocks`), as a change made outside a live session is folded
 * into one: a block only they changed is as they have it, and one both did
 * is there both ways, side by side (`combined`), unless what they wrote
 * plainly goes in the one given (`within`). So nothing they wrote is lost,
 * and nothing newer than what the editor showed goes, or is cut (#1602).
 */
export class GivenText {
  /** Where each of the top-level blocks of `#base` starts, as the editor has them. */
  #starts: readonly number[];
  readonly #given: string;
  /** The editor's text as this was given, whose edits it has; null until the editor is there. */
  #base: string | null;
  /** The editor's text as last told. */
  #written: string | null;
  #merged: string;
  /** Which line of the text given each line of `#base` is, once it's been worked out. */
  #lines: Matched | null = null;
  readonly #lineBreak: string;

  /**
   * `text`, for an editor that shows `shown`, or null while it's being made,
   * its top-level blocks starting at `starts`: without those, more is merged
   * at once.
   */
  constructor(text: string, shown: string | null, starts: readonly number[] = []) {
    this.#given = text;
    this.#merged = text;
    this.#lineBreak = text.includes('\r\n') ? '\r\n' : '\n';
    this.#base = this.#written = shown === null ? null : this.#broken(shown);
    this.#starts = this.#placed(shown ?? '', starts);
  }

  /** `starts`, places in `shown`, once it has the line breaks of the text given. */
  #placed(shown: string, starts: readonly number[]): readonly number[] {
    if (this.#base === shown) return starts;
    return starts.map((at) => this.#broken(shown.slice(0, at)).length);
  }

  /** The editor's text, with the line breaks of the text given. */
  #broken(text: string): string {
    return text.replace(/\r?\n/g, this.#lineBreak);
  }

  /** What the page holds: the text given, with what was written meanwhile. */
  get text(): string {
    return this.#merged;
  }

  /**
   * `text`, given in its place before the editor had this one, by someone who
   * saw what was written so far; `starts`, as the editor's blocks start now.
   */
  replaced(text: string, starts: readonly number[] = []): GivenText {
    return new GivenText(text, this.#written, starts);
  }

  /** The editor shows `written`, whose edits, if it has any, the text given has. */
  shows(written: string, starts: readonly number[] = []): void {
    this.#base = this.#written = this.#broken(written);
    this.#starts = this.#placed(written, starts);
    this.#lines = null;
  }

  /** The editor's text as last told, as far as it's known. */
  get written(): string | null {
    return this.#written;
  }

  /** Whether the editor is still being made, so what's written in it can't be told. */
  get unshown(): boolean {
    return this.#base === null;
  }

  /** The editor's text is now `written`: what's new in it goes into `text`. Whether that changed. */
  write(written: string): boolean {
    const now = this.#broken(written);
    if (this.#base === null || now === this.#written) return false;
    this.#written = now;
    const was = this.#merged;
    this.#merged = this.#merge(this.#base, now);
    return this.#merged !== was;
  }

  // What was written, merged into the text given: only in the stretch of
  // whole blocks around it, as reading a long page takes a second.
  #merge(base: string, now: string): string {
    if (now === base) return this.#given;
    const [old, next, given] = [linesOf(base), linesOf(now), linesOf(this.#given)];
    const lines = (this.#lines ??= matched(old, given));
    const { head, tail } = shared(old, next);
    const end = old.length - tail;
    const part = (all: readonly string[], start: number, end: number) =>
      all.slice(start, end).join('');
    // The lines written over are there still, side by side; or if some were
    // only put in, those either side, from the last with text before them on.
    // Unless only words of a line were changed, so are those around them: else
    // what's given just after may be in what's before, not in what was written.
    const words =
      head < end && sameShape(old.slice(head, end), next.slice(head, next.length - tail));
    let [start, stop] = [head, Math.max(end, head + 1)];
    if (!words) {
      while (start > 0 && old[start - 1]?.trim() === '') start--;
      start = Math.max(start - 1, 0);
      // And all that's over what was written, as the item it's in.
      while (start > 0 && UNDER.test(old[start] ?? '')) start--;
      stop = end;
      while (stop < old.length && old[stop]?.trim() === '') stop++;
      stop = Math.min(stop + 1, old.length);
      // And all that's under what was written now, as in an item begun there.
      while (stop < old.length && UNDER.test(old[stop - 1] ?? '')) stop++;
    }
    let same = lines.at(start) >= 0 && (head < end || tail > 0);
    for (let i = start + 1; same && i < stop; i++) same = lines.together(i);
    if (same && !words) {
      same = start > 0 || lines.at(0) === 0;
      if (stop === old.length) same &&= lines.at(stop - 1) === given.length - 1;
    }
    if (same) {
      const at = lines.at(head);
      const put = part(next, head, next.length - tail);
      return part(given, 0, at) + put + part(given, at + end - head, given.length);
    }
    const flat = this.#byLine(old, next, given, lines, head, tail);
    if (flat !== null) return flat;
    // Else whole blocks, one unchanged either side among them.
    const cuts = cutsIn(old, this.#starts).filter((at) => lines.together(at));
    const from = cuts.findLast((at) => at < head) ?? 0;
    const to = cuts.find((at) => at > end) ?? old.length;
    const [first, last] = [
      from === 0 ? 0 : lines.at(from),
      to === old.length ? given.length : lines.at(to),
    ];
    const [was, theirs] = [part(old, from, to), part(given, first, last)];
    const yours = part(next, from, next.length - (old.length - to));
    // How many lines differ, which reading takes the square of.
    const own = next.length - tail - head;
    let differ = to - from + (last - first) + own;
    for (let i = from; i < to; i++) if (lines.at(i) >= 0) differ -= 2;
    const whole = theirs.length <= MOST_MERGED && differ <= MOST_CHANGED;
    // Much given beside a little written in: only its start is merged with,
    // so what was written stays there, not after all of it.
    const short =
      Math.max(was.length, yours.length) <= MOST_MERGED &&
      to - from + own <= MOST_CHANGED &&
      part(old, from, head).length < NEAR / 2;
    const near = whole ? theirs : short ? startOf(theirs) : null;
    const rest = theirs.slice(near?.length ?? theirs.length);
    const both =
      (near !== null && Math.max(was.length, yours.length) <= MOST_MERGED
        ? mergeIn(was, yours, near, this.#lineBreak)
        : null) ??
      this.#beside(old, next, near ?? theirs, head, tail, rest !== '' || last < given.length);
    // Apart from the rest, as its start was.
    const apart = rest === '' || /(?:^|\n)\r?\n$/.test(both) ? '' : this.#lineBreak;
    const merged = parted(both + (both === '' ? '' : apart) + rest, theirs, given[last]);
    return part(given, 0, first) + merged + part(given, last, given.length);
  }

  // One row of a table, or one-line item of a list, changed among others in
  // both texts, or some put in at one place in both, without reading the
  // rest of it. Null if it isn't that.
  #byLine(
    old: readonly string[],
    next: readonly string[],
    given: readonly string[],
    lines: Matched,
    head: number,
    tail: number,
  ): string | null {
    const [before, after] = [head - 1, old.length - tail];
    const [first, last] = [lines.at(before) + 1, lines.at(after)];
    if (head === 0 || tail === 0 || first === 0 || last < first || after - head > 1) return null;
    const own = next.slice(head, next.length - tail);
    const theirs = given.slice(first, last);
    const all = [...old.slice(before, after + 1), ...own, ...theirs];
    if (!FLAT.some((kind) => all.every((line) => kind.test(line)))) return null;
    // All at one depth, with what's after them under none of them; or one in
    // the place of one.
    const depths = [...old.slice(head, after), ...own, ...theirs].map(depth);
    const one = own.length === 1 && theirs.length === 1 && head < after;
    const deepest = one ? Infinity : (depths[0] ?? 0);
    if (new Set(depths).size > 1 || depth(old[after] ?? '') > deepest) return null;
    const put = (put: readonly string[]) =>
      [...given.slice(0, first), ...put, ...given.slice(last)].join('');
    const was = old.slice(head, after)[0];
    if (was === undefined) return put([...own, ...theirs]);
    // Only one side changed it: that side's, among what the other put in.
    const [ownIs, theirsIs] = [own.indexOf(was), theirs.indexOf(was)];
    if (theirsIs >= 0)
      return put([...theirs.slice(0, theirsIs), ...own, ...theirs.slice(theirsIs + 1)]);
    if (ownIs >= 0) return put([...own.slice(0, ownIs), ...theirs, ...own.slice(ownIs + 1)]);
    const [mine, now] = [own[0], theirs[0]];
    if (own.length === 1 && theirs.length === 1 && mine && now && !was.startsWith('|')) {
      const text = wordsIn(was, mine, now);
      if (text !== null) return put([text]);
    }
    return put([...theirs, ...own]);
  }

  // For a stretch too long to read as someone types, or whose blocks don't
  // go together: `theirs`, then the blocks written in, whole, if anything
  // was, apart from what comes after them if the page `goesOn`.
  #beside(
    old: readonly string[],
    next: readonly string[],
    theirs: string,
    head: number,
    tail: number,
    goesOn: boolean,
  ): string {
    const starts = [0, ...cutsIn(old, this.#starts)];
    // From the block written in: the one before, if it was put in at its end.
    const put = next.slice(head, next.length - tail).find((line) => line.trim() !== '') ?? '';
    const under = /^[ \t>]/.test(put);
    const from = starts.findLast((at) => (under ? at < head : at <= head)) ?? 0;
    const end = old.length - tail;
    // Only put in before a block, that isn't written in.
    const to = starts.find((at) => at >= end && (at > from || end === head)) ?? old.length;
    const own = next.slice(from, next.length - (old.length - to));
    const left = old.slice(from, to);
    const wrote = own.some((line) => {
      const at = left.indexOf(line);
      if (at >= 0) left.splice(at, 1);
      return at < 0 && line.trim() !== '';
    });
    if (!wrote) return theirs;
    const ending = (text: string, breaks: number) =>
      text.replace(/[\r\n]*$/, '') + this.#lineBreak.repeat(breaks);
    // At the page's end, as the text given ends.
    const breaks = goesOn ? 2 : /\n$/.test(this.#given) ? 1 : 0;
    return (theirs.trim() === '' ? '' : ending(theirs, 2)) + ending(own.join(''), breaks);
  }

  /**
   * Whether the lines the editor's text, `written`, has from `from` to `to`
   * are in `text` just so, with nothing put in between them.
   */
  keeps(written: string, from: number, to: number): boolean {
    const now = this.#broken(written);
    if (now !== this.#written) return false;
    const count = (at: number) => written.slice(0, at).split('\n').length - 1;
    const [first, last] = [count(from), Math.max(count(from), count(to))];
    const lines = matched(linesOf(now), linesOf(this.#merged));
    if (lines.at(first) < 0) return false;
    for (let i = first + 1; i <= last; i++) if (!lines.together(i)) return false;
    return true;
  }
}

// The most of a page, in characters, read again as someone types in it.
const MOST_MERGED = 20_000;
// And the most of its lines that may differ, as it takes longer the more do.
const MOST_CHANGED = 800;

/**
 * `merged`, put in for `given`, with a blank line before `next`, the line after
 * it, if it'd read on into that: not if it ends as that did, or both are items'.
 */
function parted(merged: string, given: string, next = ''): string {
  const last = linesOf(merged).at(-1) ?? '';
  if (last.trim() === '' || next.trim() === '' || last === linesOf(given).at(-1)) return merged;
  if (/^(?:[ \t]|[-*+][ \t]|\d+[.)][ \t])/.test(last) && /^(?:[-*+]|\d+[.)])\s/.test(next))
    return merged;
  return merged + (last.endsWith('\r\n') ? '\r\n' : '\n');
}

// How much of a long text is read to find where its first blocks end.
const NEAR = 4_000;

/**
 * The first top-level blocks of `text`, whole, with the blank lines after
 * them; null if its start is all one. Read from its start, a block is known
 * to have ended once another begins, so all but the last read are.
 */
function startOf(text: string): string | null {
  const last = parseMarkdown(text.slice(0, text.lastIndexOf('\n', NEAR) + 1)).children.at(-1);
  const end = last?.position?.start.offset ?? 0;
  // Where its line starts, as an indented one's does.
  return text.slice(0, text.lastIndexOf('\n', end - 1) + 1) || null;
}

// Lines each a block of their own among others like them: a table's rows, not
// the one under its header, and a list's items.
const FLAT = [
  /^\|(?![ \t]*:?-+:?[ \t]*\|).*\|[ \t]*\r?\n?$/,
  /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?!```|~~~|\$\$|[-*+>#|]|\d+[.)])\S.*\r?\n?$/,
];

// A line that may be in what one above it starts.
const UNDER = /^(?:[ \t]|>|\r?\n)/;

/** How far in a line starts. */
const depth = (line: string) => /^[ \t]*/.exec(line)?.[0].length ?? 0;

/** Whether `next` has other words than `old` only, line by line, so what's around them reads as it did. */
function sameShape(old: readonly string[], next: readonly string[]): boolean {
  const shape = (line: string) =>
    /^(?:[ \t]*(?:>|[-*+](?=\s)|\d+[.)](?=\s)|#+(?=\s)|\||`{3}|~{3}|\$\$))*[ \t]*/.exec(line)?.[0];
  return (
    old.length === next.length &&
    old.every((line, i) => {
      const now = next[i] ?? '';
      const [was, is] = [wordsOf(line), wordsOf(now)];
      return was !== '' && is !== '' && shape(line) === shape(now) && akin(was, is);
    })
  );
}

const linesOf = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** How many lines `a` and `b` start with alike, and end with. */
function shared(a: readonly string[], b: readonly string[]): { head: number; tail: number } {
  const shorter = Math.min(a.length, b.length);
  let head = 0;
  while (head < shorter && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < shorter - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { head, tail };
}

type Matched = {
  /** Which line of the other text the line `at` is, or -1. */
  at(at: number): number;
  /** Whether the line `at` and the one before it are side by side there too. */
  together(at: number): boolean;
};

/**
 * Which line of `next` each of `old` is: those both start and end with,
 * those there is one of in both, in the same order, and those alike beside
 * them. Quick however much differs; a line not found only makes the stretch
 * merged longer.
 */
function matched(old: readonly string[], next: readonly string[]): Matched {
  const { head, tail } = shared(old, next);
  const [oldEnd, nextEnd] = [old.length - tail, next.length - tail];
  const found = old.map((_, i) => (i < head ? i : i >= oldEnd ? i + next.length - old.length : -1));
  const only = (lines: readonly string[], from: number, to: number) => {
    const where = new Map<string, number>();
    for (let i = from; i < to; i++) where.set(lines[i] ?? '', where.has(lines[i] ?? '') ? -1 : i);
    return where;
  };
  const [inOld, inNext] = [only(old, head, oldEnd), only(next, head, nextEnd)];
  const pairs = [...inOld].flatMap(([line, i]) => {
    const j = inNext.get(line) ?? -1;
    return i >= 0 && j >= 0 ? [{ i, j }] : [];
  });
  let [i, j] = [head, head];
  const pair = () => (found[i++] = j++);
  for (const anchor of [...inOrder(pairs), { i: oldEnd, j: nextEnd }]) {
    // On from the last, then back from this one.
    while (i < anchor.i && j < anchor.j && old[i] === next[j]) pair();
    for (
      let [a, b] = [anchor.i - 1, anchor.j - 1];
      a >= i && b >= j && old[a] === next[b];
      [a, b] = [a - 1, b - 1]
    )
      found[a] = b;
    [i, j] = [anchor.i, anchor.j];
    if (i < oldEnd) pair();
  }
  const at = (line: number) => found[line] ?? -1;
  return { at, together: (line) => at(line) > 0 && at(line - 1) === at(line) - 1 };
}

/** The most of `pairs`, in order of `i`, whose `j` are in order too. */
function inOrder<T extends { j: number }>(pairs: readonly T[]): T[] {
  type Link = { pair: T; before: Link | undefined };
  // The run of each length that ends at the lowest `j`.
  const runs: Link[] = [];
  for (const pair of pairs) {
    let [low, high] = [0, runs.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((runs[middle]?.pair.j ?? 0) < pair.j) low = middle + 1;
      else high = middle;
    }
    runs[low] = { pair, before: runs[low - 1] };
  }
  const out: T[] = [];
  for (let link = runs.at(-1); link; link = link.before) out.push(link.pair);
  return out.toReversed();
}

/** The lines of `lines` that places in their text, `starts`, are the start of. */
function startLines(lines: readonly string[], starts: readonly number[]): number[] {
  const wanted = new Set(starts);
  let at = 0;
  return lines.flatMap((line, i) => {
    const here = wanted.has(at);
    at += line.length;
    return here ? [i] : [];
  });
}

/**
 * The lines of `lines` a stretch may start or end at: a top-level block's
 * start, and in a list, each of its own items'. What's either side reads the
 * same without the other, but for which list an item is in.
 */
function cutsIn(lines: readonly string[], starts: readonly number[]): number[] {
  const ITEM = /^(?:[-*+]|\d{1,9}[.)])[ \t]+\S/;
  const tops = new Set(startLines(lines, starts));
  let list = false;
  return lines.flatMap((line, i) => {
    const top = tops.has(i);
    const item = ITEM.test(line);
    if (top) list = item;
    return i > 0 && (top || (list && item)) ? [i] : [];
  });
}

const solid = (blocks: readonly pageMerge.Block[]) => blocks.filter(({ kind }) => kind !== 'blank');

/**
 * `yours` and `theirs`, both changed from `base`, as one; null if a block
 * would read otherwise there than it did, as a row apart from its table, or
 * be in another item, quote, footnote or table than it was.
 */
function mergeIn(base: string, yours: string, theirs: string, lineBreak: string): string | null {
  const found = pageMerge.mergeBlocks(base, yours, theirs);
  const { sides, segments } = found;
  const old = segments.flatMap((segment) => segment.base);
  const parents = new Parents(old, sides.yours, sides.theirs);
  const was = solid(old);
  for (const side of [sides.yours, sides.theirs])
    for (const { block, was: at } of counterparts(was, solid(side))) {
      const from = at === null ? undefined : was[at];
      if (from) parents.link(from, block);
    }
  const known = new Set([...old, ...sides.yours, ...sides.theirs].map(({ key }) => key));
  const whole: pageMerge.Segment = {
    base: old,
    yours: sides.yours,
    theirs: sides.theirs,
    taken: null,
    from: 'overlap',
  };
  // Into an empty page, what was written goes on after what was given.
  const parts = base.trim() === '' ? segments : folded(segments);
  // Each stretch both changed on its own, in the style of the lists it's in,
  // or as it is; else all as one.
  const ways = [
    { segments: parts, fit: true },
    { segments: parts, fit: false },
    { segments: [whole], fit: false },
  ];
  for (const way of ways) {
    const picks = new Map<number, { choice: pageMerge.Choice; fit: boolean }>();
    // How many blocks have the words of both in them.
    let mixed = 0;
    let before: pageMerge.Block | undefined;
    const taken = way.segments.map((segment, i): pageMerge.Segment => {
      const last = before;
      before = solid(segment.theirs).at(-1) ?? before;
      if (segment.from !== 'overlap') return segment;
      const both = combined(segment, last, parents, lineBreak);
      mixed += both.mixed;
      if (way.fit && both.mixed === 0) return { ...segment, taken: both.blocks, from: 'union' };
      const edit = both.blocks
        .map((each) => each.text.replace(/\n?$/, (end) => end || lineBreak))
        .join('');
      picks.set(i, { choice: { edit }, fit: true });
      // It has the blank lines around it.
      return { ...segment, yours: [], theirs: [] };
    });
    const { body, unfit } = pageMerge.writeBody({ ...found, segments: taken }, picks);
    if (unfit.length > 0) continue;
    const blocks = pageMerge.blocksOf(body);
    const others = blocks.filter(({ key, kind }) => kind !== 'blank' && !known.has(key));
    if (others.length <= mixed && parents.kept(blocks)) return body;
  }
  return null;
}

/**
 * `segments`, with those both sides changed to be combined: where both put
 * blocks in, unless some are the same, and where one put more in after what
 * it changed, and the other's change is next, as which goes first is for
 * what they're in, or were written after, to say.
 */
function folded(segments: readonly pageMerge.Segment[]): pageMerge.Segment[] {
  const out: pageMerge.Segment[] = [];
  const one = (from?: pageMerge.Segment['from']) => from === 'yours' || from === 'theirs';
  for (const segment of segments) {
    const { from, yours, theirs, taken } = segment;
    if (from === 'union' && taken && taken.length >= yours.length + theirs.length) {
      out.push({ ...segment, taken: null, from: 'overlap' });
      continue;
    }
    // Side by side, or with a blank line neither changed between.
    const last = out.at(-1);
    const blank = last?.from === 'none' && !solid(last.theirs).length;
    const before = blank ? out.at(-2) : last;
    const adds =
      !!before &&
      Math.max(solid(before.yours).length, solid(before.theirs).length) > solid(before.base).length;
    const both = before?.from === 'overlap' || (one(before?.from) && before?.from !== from);
    if (!before || !one(from) || !adds || !both) {
      out.push(segment);
      continue;
    }
    const all = [...out.splice(blank ? -2 : -1), segment];
    out.push({
      base: all.flatMap((each) => each.base),
      yours: all.flatMap((each) => each.yours),
      theirs: all.flatMap((each) => each.theirs),
      taken: null,
      from: 'overlap',
    });
  }
  return out;
}

/** Which of `base`'s blocks each of `side`'s is, just so or changed, if any. */
function counterparts(base: readonly pageMerge.Block[], side: readonly pageMerge.Block[]) {
  type Found = { block: pageMerge.Block; was: number | null; same: boolean };
  const found: Found[] = [];
  const parts = diffArrays([...base], [...side], { comparator: (a, b) => a.key === b.key });
  let [i, j] = [0, 0];
  // Blocks taken out, that those put in for them may be.
  let gone: number[] = [];
  for (const { removed, added, count } of parts) {
    if (removed) {
      gone = Array.from({ length: count }, (_, k) => i + k);
      i += count;
    } else if (added) {
      const put = side.slice(j, j + count);
      const [olds, news] = [gone.map((k) => base[k]), put].map((blocks) =>
        blocks.map((block) => wordsOf(block?.text ?? '')),
      ) as [string[], string[]];
      // Those that have all its words still, then most of them, then any of
      // its kind, each between those found before.
      const was: (number | undefined)[] = put.map(() => undefined);
      for (const fits of [has, akin, () => true]) {
        const ends: number[] = [];
        for (let at = put.length - 1, to = gone.length; at >= 0; at--) {
          ends[at] = to;
          to = was[at] ?? to;
        }
        let from = 0;
        for (const [at, block] of put.entries()) {
          for (let n = from; was[at] === undefined && n < (ends[at] ?? 0); n++)
            if (alike(base[gone[n] ?? -1], block) && fits(news[at] ?? '', olds[n] ?? ''))
              was[at] = n;
          from = (was[at] ?? from - 1) + 1;
        }
      }
      for (const [at, block] of put.entries())
        found.push({ block, was: gone[was[at] ?? -1] ?? null, same: false });
      j += count;
      gone = [];
    } else {
      for (let k = 0; k < count; k++)
        found.push({ block: side[j + k] as pageMerge.Block, was: i + k, same: true });
      [i, j, gone] = [i + count, j + count, []];
    }
  }
  return found;
}

/** Whether `a` and `b` are blocks of a kind, in the same lists and quotes. */
const alike = (a: pageMerge.Block | undefined, b: pageMerge.Block) =>
  a?.kind === b.kind &&
  a.place.length === b.place.length &&
  (a.place.length === 0 || JSON.stringify(a.place) === JSON.stringify(b.place));

/**
 * A stretch both changed, after the block `before`: the blocks given, and
 * each block written that the editor hadn't, in place of the one it was if
 * that's still just so, else in it (`within`), or right after it, or after
 * what's before it there. One only taken out goes if it's still just so and
 * nothing is left in it; anything newer stays. Then each block goes with the
 * rest of the item, quote, footnote or table it's in.
 */
function combined(
  { base, yours, theirs }: pageMerge.Segment,
  before: pageMerge.Block | undefined,
  parents: Parents,
  lineBreak: string,
): { blocks: pageMerge.Block[]; mixed: number } {
  type Block = pageMerge.Block;
  let mixed = 0;
  const [old, given, written] = [solid(base), solid(theirs), solid(yours)];
  const own = counterparts(old, written);
  const now = new Map<number, { block: Block; same: boolean }>();
  for (const { block, was, same } of counterparts(old, given))
    if (was !== null) now.set(was, { block, same });
  const out = [...given];
  // What each block of `out` is in, and is in either version, if it's there.
  const places = new Map<Block, Place>(given.map((block) => [block, parents.of(block)]));
  const inGiven = new Map<Block, Block>(given.map((block) => [block, block]));
  const inYours = new Map<Block, Block>();
  // As the side that moved it has it, if one did.
  const both = (block: Block, mine: Block, theirs: Block, was: Block | undefined) => {
    const moved = !!was && !parents.together(was, mine);
    places.set(block, parents.of(moved ? mine : theirs));
    inGiven.set(block, theirs);
    inYours.set(block, mine);
  };
  const starts = (place: Place) => place.in.slice(place.in.length - place.starts);
  const heads = new Map<Holder, Block>();
  for (const block of written)
    for (const holder of starts(parents.of(block)))
      if (!SPLIT.has(holder.kind)) heads.set(holder, block);
  // Those whose start is in `out`: that of an item is its first line.
  const headed = new Set(given.flatMap((block) => starts(parents.of(block)).map(sameAs)));
  const putAfter = (at: number, block: Block) => {
    const all = [block];
    const place = parents.of(block);
    // With the start of what it's in, if that's gone.
    const back = new Set<Holder>();
    for (const holder of place.in.toReversed()) {
      const head = heads.get(holder);
      if (back.has(sameAs(holder)) || head === block) continue;
      if (headed.has(sameAs(holder))) break;
      if (!head) continue;
      const again = { ...head };
      places.set(again, parents.of(head));
      inYours.set(again, head);
      all.unshift(again);
      for (const each of starts(parents.of(head))) back.add(sameAs(each));
    }
    for (const each of back) headed.add(each);
    for (const each of starts(place)) headed.add(sameAs(each));
    places.set(block, place);
    inYours.set(block, block);
    out.splice(at + 1, 0, ...all);
  };
  // Whether the text given has more in what `block` starts.
  const many = new Map<Holder, number>();
  for (const block of given)
    for (const holder of parents.of(block).in) many.set(holder, (many.get(holder) ?? 0) + 1);
  const holds = (block: Block) =>
    starts(parents.of(block)).some(
      (holder) => !SPLIT.has(holder.kind) && (many.get(holder) ?? 0) > 1,
    );
  const replaced = new Set<number>();
  // The block last written or passed, which the next goes after.
  let last: Block | null = null;
  for (const { block, was, same } of own) {
    const there = was === null ? undefined : now.get(was);
    const from = was === null ? undefined : old[was];
    if (same) {
      if (!there) continue;
      both(there.block, block, there.block, from);
      last = there.block;
    } else if (there?.same && (parents.linked(there.block, block) || !holds(there.block))) {
      replaced.add(was as number);
      out[out.indexOf(there.block)] = block;
      both(block, block, there.block, from);
      for (const each of starts(parents.of(block))) headed.add(sameAs(each));
      last = block;
    } else {
      const text = there ? within(from, block, there.block) : null;
      if (there && text !== null) {
        replaced.add(was as number);
        if (text === there.block.text) {
          both(there.block, block, there.block, from);
          last = there.block;
          continue;
        }
        const words = { ...there.block, text };
        out[out.indexOf(there.block)] = words;
        both(words, block, there.block, from);
        parents.reads(words, there.block);
        last = words;
        mixed++;
        continue;
      }
      putAfter(out.indexOf((there?.block ?? last) as Block), block);
      last = block;
    }
  }
  // What each is in, of those there now: the very one, or the one it's the same as.
  const here = new Set<Holder>();
  const one = new Map<Holder, Holder>();
  for (const block of out)
    for (const holder of starts(places.get(block) as Place)) {
      here.add(holder);
      if (!one.has(sameAs(holder))) one.set(sameAs(holder), holder);
    }
  const around = (place: Place) =>
    place.in.map((holder) => {
      const all = sameAs(holder);
      return here.has(holder) && !SPLIT.has(holder.kind) ? holder : (one.get(all) ?? all);
    });
  const held = new Map<Holder, number>();
  const count = (block: Block, by: number) => {
    for (const holder of around(places.get(block) as Place))
      held.set(holder, (held.get(holder) ?? 0) + by);
  };
  for (const block of out) count(block, 1);
  const kept = new Set([
    ...own.flatMap(({ was, same }) => (was !== null && same ? [was] : [])),
    ...replaced,
  ]);
  // From the last, so what starts an item or table goes only once the rest has.
  for (const [was, { block, same }] of [...now].toReversed()) {
    if (!same || kept.has(was) || !out.includes(block)) continue;
    const needed = starts(places.get(block) as Place).some(
      (holder) => !SPLIT.has(holder.kind) && (held.get(holder) ?? 0) > 1,
    );
    if (needed) continue;
    count(block, -1);
    out.splice(out.indexOf(block), 1);
  }
  // Each after the last of what it's in, if something else is between: of the
  // same list or quote in the item it's in, else of that item.
  type Put = { block: Block | null; in: readonly Holder[] };
  const put: Put[] = [{ block: null, in: before ? around(parents.of(before)) : [] }];
  for (const block of out) {
    const place = places.get(block) as Place;
    const within = around(place);
    const needs = within.slice(0, within.length - place.starts);
    const firm = Math.max(
      needs.findLastIndex(({ kind }) => !SPLIT.has(kind)),
      0,
    );
    let at = put.length - 1;
    let depth = needs.length;
    const goes = (after?: Put) =>
      needs.slice(firm, depth).every((holder, i) => after?.in[firm + i] === holder);
    if (!goes(put[at])) {
      do at = put.findLastIndex(goes);
      while (at < 0 && --depth > firm);
      if (at < 0) [at, depth] = [put.length - 1, 0];
    }
    // In what that is now, if it was moved.
    const outer = put[at]?.in.slice(0, depth) ?? [];
    put.splice(at + 1, 0, { block, in: [...outer, ...within.slice(depth)] });
  }
  // The blank lines between two side by side in a version are as there.
  const gaps = [theirs, yours].map((side) => {
    const after = new Map<Block | null, { next: Block | null; blank: Block[] }>();
    let [from, blank]: [Block | null, Block[]] = [null, []];
    for (const block of [...side, null]) {
      if (block?.kind === 'blank') blank.push(block);
      else {
        after.set(from, { next: block, blank });
        [from, blank] = [block, []];
      }
    }
    return after;
  });
  const between = (a: Put | undefined, b: Put | undefined): Block[] => {
    const [first, next] = [a?.block ?? null, b?.block ?? null];
    for (const [i, side] of [inGiven, inYours].entries()) {
      const [one, two] = [first && side.get(first), next && side.get(next)];
      const gap = one === undefined || two === undefined ? undefined : gaps[i]?.get(one);
      if (gap && gap.next === two) return gap.blank;
    }
    if (!first || !next) {
      // At an end, as a version that ends with it does; else as either does.
      const end = (first ?? next) as Block;
      const isSolid = ({ kind }: Block) => kind !== 'blank';
      const ends = [theirs, yours].map((side) =>
        first
          ? side.slice(side.findLastIndex(isSolid) + 1)
          : side.slice(0, Math.max(side.findIndex(isSolid), 0)),
      );
      const own = [given, written].findIndex((side, i) => {
        const there = [inGiven, inYours][i]?.get(end);
        return !!there && there === side.at(first ? -1 : 0);
      });
      return ends[own] ?? ends.toSorted((x, y) => y.length - x.length)[0] ?? [];
    }
    if (next.kind === 'row' && (first.kind === 'row' || first.kind === 'table')) return [];
    // An item after another, or what's in one, of the list it's in; or the
    // first under one's line, but for a number that would read on from it.
    const lists = (block: Block) => block.place.filter(({ kind }) => kind === 'list').length;
    const quotes = a?.in.filter(({ kind }, i) => kind === 'quote' && b?.in[i] === a.in[i]) ?? [];
    const inQuotes = [a, b].map((each) => each?.in.filter(({ kind }) => kind === 'quote').length);
    const alone = inQuotes.some((many) => many !== quotes.length);
    const under = first.kind === 'item' && /^[ \t>]*(?:[-*+]|1[.)])/.test(next.text);
    if (next.kind === 'item' && !alone && (under || lists(first) >= lists(next))) return [];
    // In the quotes both are in, as far in as the next is.
    const quoted = new RegExp(`^(?:[ \\t]*>){${quotes.length}}`).exec(next.text)?.[0];
    return pageMerge.blocksOf((quoted ?? quotes.map(() => '>').join(' ')) + lineBreak);
  };
  const blocks = put.flatMap((each, i) => [
    ...(each.block ? [each.block] : []),
    ...between(each, put[i + 1]),
  ]);
  return { blocks, mixed };
}

const isParagraph = ({ key }: pageMerge.Block) =>
  (JSON.parse(key.startsWith('{') ? key : '{}') as { content?: { type: string }[] }).content?.[0]
    ?.type === 'paragraph';

const TICK = /^(\s*(?:[-*+]|\d+[.)])\s+\[)[ xX](?=\]\s)/;

/**
 * What was written in the block `was`, which is `mine` now, in the one
 * given, `now`: a tick, or words put in after or before all the same ones;
 * or nothing, if words were only taken out. Null if it can't be told where.
 */
function within(
  was: pageMerge.Block | undefined,
  mine: pageMerge.Block,
  now: pageMerge.Block,
): string | null {
  if (!was || !alike(was, mine) || !alike(was, now)) return null;
  const paragraphs = [was, mine, now].every(isParagraph);
  // Not in code, a table or a rule, where one text run on in another is neither.
  if (was.kind !== 'item' && was.kind !== 'heading' && !paragraphs) return null;
  return wordsIn(was.text, mine.text, now.text, paragraphs);
}

/** `within`, of the blocks' text. */
function wordsIn(old: string, next: string, given: string, start = false): string | null {
  const tick = TICK.exec(next)?.[0].at(-1);
  if (tick && TICK.test(old) && old.replace(TICK, `$1${tick}`) === next && TICK.test(given))
    return given.replace(TICK, `$1${tick}`);
  const shorter = Math.min(old.length, next.length);
  let head = 0;
  while (head < shorter && old[head] === next[head]) head++;
  let tail = 0;
  while (tail < shorter - head && old[old.length - 1 - tail] === next[next.length - 1 - tail])
    tail++;
  if (next.length === head + tail) return given;
  if (old.length !== head + tail || !akin(wordsOf(old), wordsOf(given))) return null;
  const words = next.slice(head, next.length - tail);
  // But not where they'd make something of what's after them, as `!` an image of a link.
  const joins = (at: number) => /[!\\\]]$/.test(words) && /^[[(]/.test(given.slice(at));
  const put = (at: number) => given.slice(0, at) + words + given.slice(at);
  const [before, after] = [old.slice(0, head), old.slice(head)];
  // Beside the same words as it was, or none: never in another, or run on with it.
  const fits = (at: number) =>
    !joins(at) &&
    wordBefore(given, at) === wordBefore(old, head) &&
    wordAfter(given, at) === wordAfter(old, head);
  if ((before.trim() !== '' || start) && given.startsWith(before) && fits(head)) return put(head);
  // Or all of it, where it only had more put before it.
  const end = given.length - after.length;
  if ((after.trim() !== '' || given.endsWith(old)) && given.endsWith(after) && fits(end))
    return put(end);
  return null;
}

const wordBefore = (text: string, at: number) =>
  /[\p{L}\p{N}\p{M}_]*$/u.exec(text.slice(Math.max(0, at - 100), at))?.[0];
const wordAfter = (text: string, at: number) =>
  /^[\p{L}\p{N}\p{M}_]*/u.exec(text.slice(at, at + 100))?.[0];
