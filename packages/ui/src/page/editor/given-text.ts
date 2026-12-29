import { pageMerge } from '@wikistow/client';
import { parseMarkdown } from '@wikistow/client/markdown';
import { diffArrays } from 'diff';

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
    let start = head;
    if (head === end) {
      while (start > 0 && old[start - 1]?.trim() === '') start--;
      start--;
    }
    let same = lines.at(start) >= 0 && (head < end || tail > 0);
    for (let i = start + 1; same && i < Math.max(end, head + 1); i++) same = lines.together(i);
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
    // Much given beside a little written in: only its start is merged with,
    // so what was written stays there, not after all of it.
    const short =
      Math.max(was.length, yours.length) <= MOST_MERGED && part(old, from, head).length < NEAR / 2;
    const whole = theirs.length <= MOST_MERGED;
    const near = whole ? theirs : short ? startOf(theirs) : null;
    const rest = theirs.slice(near?.length ?? theirs.length);
    const both =
      (near !== null && Math.max(was.length, yours.length) <= MOST_MERGED
        ? mergeIn(was, yours, near, this.#lineBreak)
        : null) ??
      this.#beside(old, next, near ?? theirs, head, tail, rest !== '' || last < given.length);
    // Apart from the rest, as its start was.
    const apart = rest === '' || /(?:^|\n)\r?\n$/.test(both) ? '' : this.#lineBreak;
    const merged = both + (both === '' ? '' : apart) + rest;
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
    const starts = startLines(old, this.#starts);
    const from = starts.findLast((at) => at <= head) ?? 0;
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

/**
 * `yours` and `theirs`, both changed from `base`, as one; null if a block
 * would read otherwise there than it did, as a row apart from its table.
 */
function mergeIn(base: string, yours: string, theirs: string, lineBreak: string): string | null {
  const found = pageMerge.mergeBlocks(base, yours, theirs);
  // What both put in at one place starts with what was written, at the
  // cursor; into an empty page, that goes on after what was given.
  const segments = base.trim() === '' ? found.segments : beside(found.segments.map(ownFirst));
  const picks = new Map<number, { choice: pageMerge.Choice; fit: boolean }>();
  // How many blocks have the words of both in them.
  let mixed = 0;
  for (const [i, segment] of segments.entries()) {
    if (segment.from !== 'overlap') continue;
    const both = combined(segment, lineBreak);
    mixed += both.mixed;
    picks.set(i, { choice: { edit: both.text }, fit: true });
  }
  const { body, unfit } = pageMerge.writeBody({ ...found, segments }, picks);
  if (unfit.length > 0) return null;
  const known = new Set(
    [...pageMerge.blocksOf(base), ...found.sides.yours, ...found.sides.theirs].map(
      ({ key }) => key,
    ),
  );
  const others = pageMerge.blocksOf(body).filter(({ key }) => !known.has(key));
  return others.length > mixed ? null : body;
}

const TIGHT = new Set<pageMerge.BlockKind>(['item', 'row']);

/** A blank line to go between `last` and `first`, if they need one to stay two blocks. */
function blankBetween(last?: pageMerge.Block, first?: pageMerge.Block): pageMerge.Block[] {
  if (!last || !first || last.kind === 'blank' || first.kind === 'blank') return [];
  if (last.kind === first.kind && TIGHT.has(last.kind)) return [];
  return pageMerge.blocksOf(last.text.endsWith('\r\n') ? '\r\n' : '\n');
}

/** `segment`, where both put blocks in, with those written before those given, unless some are the same. */
function ownFirst(segment: pageMerge.Segment): pageMerge.Segment {
  const { from, yours, theirs, taken } = segment;
  if (from !== 'union' || !taken || taken.length < yours.length + theirs.length) return segment;
  return { ...segment, taken: [...yours, ...blankBetween(yours.at(-1), theirs[0]), ...theirs] };
}

/**
 * `segments`, with blocks written after one the text given changed, and put
 * more after, right after that one, not after all that was put there. Only
 * where that's certain: a paragraph or heading of the page's own, which has
 * its words still and more, and more such blocks after it, so nothing given
 * is parted from what it's in.
 */
function beside(segments: readonly pageMerge.Segment[]): pageMerge.Segment[] {
  const out: pageMerge.Segment[] = [];
  const solid = (blocks: readonly pageMerge.Block[]) =>
    blocks.filter(({ kind }) => kind !== 'blank');
  for (let i = 0; i < segments.length; i++) {
    const given = segments[i];
    if (!given) continue;
    // Side by side, or with a blank line neither changed between.
    const next = segments[i + 1];
    const blank = next?.from === 'none' && !solid(next.theirs).length ? next : null;
    const own = blank ? segments[i + 2] : next;
    const [was, more] = solid(given.base);
    const at =
      given.from === 'theirs' && own?.from === 'yours' && was && !more && !solid(own.base).length
        ? given.theirs.findIndex((block) => grown(was, block))
        : -1;
    const rest = given.theirs.slice(at + 1);
    const [after] = solid(rest);
    const apart = !!after && ownBlock(after) && !!own && solid(own.yours).every(ownBlock);
    if (!own || at < 0 || !apart || !solid(own.yours).length) {
      out.push(given);
      continue;
    }
    const first = given.theirs.slice(0, at + 1);
    const wrote = own.yours.slice(
      own.yours.findIndex(({ kind }) => kind !== 'blank'),
      own.yours.findLastIndex(({ kind }) => kind !== 'blank') + 1,
    );
    const taken = [
      ...blankBetween(first.at(-1), wrote[0]),
      ...wrote,
      ...blankBetween(wrote.at(-1), rest[0]),
    ];
    out.push(
      { ...given, theirs: first, taken: first },
      { ...own, taken },
      { base: [], yours: [], theirs: rest, taken: rest, from: 'theirs' },
    );
    if (blank) {
      out.push(blank);
      i++;
    }
    i++;
  }
  return out;
}

/** Whether `block` is one of the page's own, in no list, quote or table. */
const ownBlock = ({ kind, place }: pageMerge.Block) =>
  place.length === 0 && kind !== 'item' && kind !== 'row';

/** Whether `now` is the paragraph or heading `was` with more words before or after its own. */
function grown(was: pageMerge.Block, now: pageMerge.Block): boolean {
  const heading = was.kind === 'heading' && now.kind === 'heading';
  if (!ownBlock(was) || !ownBlock(now) || !(heading || (isParagraph(was) && isParagraph(now))))
    return false;
  const [old, given] = [was.text.trimEnd(), now.text.trimEnd()];
  const first = given.startsWith(old) && wordAfter(given, old.length) === '';
  const start = given.length - old.length;
  return first || (given.endsWith(old) && wordBefore(given, start) === '');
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
      for (const block of side.slice(j, j + count)) {
        const at = gone.findIndex((k) => alike(base[k], block));
        found.push({ block, was: at < 0 ? null : (gone[at] ?? null), same: false });
        if (at >= 0) gone = gone.slice(at + 1);
      }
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
  a?.kind === b.kind && JSON.stringify(a.place) === JSON.stringify(b.place);

/**
 * A stretch both changed: the blocks given, and each block written that the
 * editor hadn't, in place of the one it was if that's still just so, else
 * in it (`within`), or right after it, or after what's before it there. One
 * only taken out goes if it's still just so; anything newer stays.
 */
function combined(
  { base, yours, theirs }: pageMerge.Segment,
  lineBreak: string,
): { text: string; mixed: number } {
  let mixed = 0;
  const solid = (blocks: readonly pageMerge.Block[]) =>
    blocks.filter(({ kind }) => kind !== 'blank');
  const old = solid(base);
  const own = counterparts(old, solid(yours));
  const now = new Map<number, { block: pageMerge.Block; same: boolean }>();
  for (const { block, was, same } of counterparts(old, solid(theirs)))
    if (was !== null) now.set(was, { block, same });
  type Put = { kind: pageMerge.BlockKind; text: string; place: pageMerge.Block['place'] };
  const from = theirs.findIndex(({ kind }) => kind !== 'blank');
  const to = theirs.findLastIndex(({ kind }) => kind !== 'blank') + 1;
  const out: Put[] = from < 0 ? [] : theirs.slice(from, to);
  const lead = (text: string) => /^(?:[ \t]*>[ \t]?)*/.exec(text)?.[0].match(/>/g)?.length ?? 0;
  const apart = (a: Put | undefined, b: Put | undefined): Put[] => {
    if (!a || !b || a.kind === 'blank' || b.kind === 'blank') return [];
    if (b.kind === 'row' && (a.kind === 'row' || a.kind === 'table')) return [];
    if (a.kind === 'item' && b.kind === 'item') return [];
    const quote = Array.from({ length: Math.min(lead(a.text), lead(b.text)) }, () => '>').join(' ');
    return [{ kind: 'blank', text: quote + lineBreak, place: [] }];
  };
  // The header of the table the block at hand is in, as the editor has it.
  let header: Put | null = null;
  const putAfter = (at: number, block: Put) => {
    const before = out[at];
    // A row of a table that's gone, under its header again.
    const alone = block.kind === 'row' && before?.kind !== 'row' && before?.kind !== 'table';
    const all = alone && header ? [{ ...header }, block] : [block];
    out.splice(at + 1, 0, ...apart(before, all[0]), ...all, ...apart(block, out[at + 1]));
  };
  // The block last written or passed, which the next goes after.
  let last: Put | null = null;
  for (const { block, was, same } of own) {
    if (block.kind === 'table') header = block;
    const there = was === null ? undefined : now.get(was);
    if (same) {
      if (there) last = there.block;
      continue;
    }
    if (there?.same) out[out.indexOf(there.block)] = block;
    else {
      const text = there && was !== null ? within(old[was], block, there.block) : null;
      if (there && text !== null) {
        const words = { ...there.block, text };
        out[out.indexOf(there.block)] = words;
        last = words;
        mixed++;
        continue;
      }
      putAfter(out.indexOf((there?.block ?? last) as Put), block);
    }
    last = block;
  }
  const kept = new Set(own.flatMap(({ was }) => (was === null ? [] : [was])));
  // From the last, so a table's header goes only once all its rows have.
  for (const [was, { block, same }] of [...now].toReversed()) {
    const at = out.indexOf(block);
    if (!same || kept.has(was) || at < 0) continue;
    if (block.kind === 'table' && out[at + 1]?.kind === 'row') continue;
    out.splice(at, 1);
    // The blank lines either side of it are one now, or none at an end.
    const [before, after] = [out[at - 1], out[at]];
    if (after?.kind === 'blank' && (!before || before.kind === 'blank')) out.splice(at, 1);
    else if (before?.kind === 'blank' && !after) out.splice(at - 1, 1);
  }
  const text = out.map((each) => each.text.replace(/\n?$/, (end) => end || lineBreak)).join('');
  return { text, mixed };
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
  if (old.length !== head + tail) return null;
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
