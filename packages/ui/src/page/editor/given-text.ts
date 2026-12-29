import { pageMerge } from '@wikistow/client';

/**
 * Text the visual editor is to be given, which its check still holds back,
 * and what the person writes in the editor meanwhile, merged into it by
 * block (`mergeBlocks`), as a change made outside a live session is folded
 * into one: a block only they changed is as they have it, and one both did
 * is there both ways, unless what they wrote plainly goes in the one given
 * (`within`). So nothing they wrote is lost, and nothing newer than what
 * the editor showed goes, or is cut (#1602).
 */
export class GivenText {
  readonly #given: string;
  /** The editor's text as this was given, whose edits it has; null until the editor is there. */
  #base: string | null;
  /** The editor's text as last told. */
  #written: string | null;
  #merged: string;
  /** Which line of the text given each line of `#base` is, once it's been worked out. */
  #lines: Matched | null = null;
  readonly #lineBreak: string;

  /** `text`, for an editor that shows `shown`, or null while it's being made. */
  constructor(text: string, shown: string | null) {
    this.#given = text;
    this.#merged = text;
    this.#lineBreak = text.includes('\r\n') ? '\r\n' : '\n';
    this.#base = this.#written = shown === null ? null : this.#broken(shown);
  }

  /** The editor's text, with the line breaks of the text given. */
  #broken(text: string): string {
    return text.replace(/\r?\n/g, this.#lineBreak);
  }

  /** What the page holds: the text given, with what was written meanwhile. */
  get text(): string {
    return this.#merged;
  }

  /** `text`, given in its place before the editor had this one, by someone who saw what was written so far. */
  replaced(text: string): GivenText {
    return new GivenText(text, this.#written);
  }

  /** The editor shows `written`, whose edits, if it has any, the text given has. */
  shows(written: string): void {
    this.#base = this.#written = this.#broken(written);
    this.#lines = null;
  }

  /** Whether anything was written there since this was given. */
  get edited(): boolean {
    return this.#written !== this.#base;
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
    // The lines written in, with one either side, are just so there: written there too.
    let same = head > 0 && tail > 0;
    for (let i = head; same && i <= end; i++) same = lines.together(i);
    if (same) {
      const start = lines.at(head - 1) + 1;
      const put = part(next, head, next.length - tail);
      return part(given, 0, start) + put + part(given, start + end - head, given.length);
    }
    // Else whole blocks, one unchanged either side among them.
    const cuts = cutsIn(old).filter((at) => lines.together(at));
    const from = cuts.findLast((at) => at < head) ?? 0;
    const to = cuts.find((at) => at > end) ?? old.length;
    const [first, last] = [
      from === 0 ? 0 : lines.at(from),
      to === old.length ? given.length : lines.at(to),
    ];
    const [was, theirs] = [part(old, from, to), part(given, first, last)];
    const yours = part(next, from, next.length - (old.length - to));
    const merged = was === theirs ? yours : mergeIn(was, yours, theirs);
    return part(given, 0, first) + merged + part(given, last, given.length);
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

/**
 * The lines of `lines` that surely start a block no other goes on into,
 * outside a code or math block: a paragraph or heading after a blank line,
 * or a list's item, not in another. What's either side of one reads the
 * same without the other, but for which list an item is in.
 */
function cutsIn(lines: readonly string[]): number[] {
  const cuts: number[] = [];
  let fence: string | null = null;
  for (const [i, line] of lines.entries()) {
    const [, mark = ''] = /^[ \t>]*(`{3,}|~{3,}|\${2,})/.exec(line) ?? [];
    if (fence !== null) {
      if (mark.startsWith(fence) && line.trim() === mark) fence = null;
    } else if (mark) fence = mark;
    else if (i === 0) continue;
    else if (/^(?:[-*+]|\d{1,9}[.)]) +\S/.test(line)) cuts.push(i);
    else if (/^\s*$/.test(lines[i - 1] ?? '') && /^(?:[\p{L}(“"]|#{1,6} )/u.test(line))
      cuts.push(i);
  }
  return cuts;
}

/** `yours` and `theirs`, both changed from `base`, as one, each block reading as it did. */
function mergeIn(base: string, yours: string, theirs: string): string {
  const found = pageMerge.mergeBlocks(base, yours, theirs);
  // What both put in at one place starts with what was written, at the
  // cursor; into an empty page, that goes on after what was given.
  const segments = base.trim() === '' ? found.segments : found.segments.map(ownFirst);
  const merge = { ...found, segments };
  type Pick = { choice: pageMerge.Choice; fit: boolean };
  const picks = new Map<number, Pick>();
  for (const [i, segment] of merge.segments.entries())
    if (segment.from === 'overlap') picks.set(i, { choice: choose(segment), fit: true });
  for (;;) {
    const { body, unfit } = pageMerge.writeBody(merge, picks);
    // Each read as it is there, once: then none is checked again.
    const left = unfit.filter((i) => picks.get(i)?.fit !== false);
    if (left.length === 0) return body;
    for (const i of left) {
      const from = merge.segments[i]?.from;
      const choice =
        picks.get(i)?.choice ??
        (from === 'yours' || from === 'theirs' ? from : from === 'union' ? 'both' : 'theirs');
      picks.set(i, { choice, fit: false });
    }
  }
}

const TIGHT = new Set<pageMerge.BlockKind>(['item', 'row']);

/** `segment`, where both put blocks in, with those written before those given, unless some are the same. */
function ownFirst(segment: pageMerge.Segment): pageMerge.Segment {
  const { from, yours, theirs, taken } = segment;
  if (from !== 'union' || !taken || taken.length < yours.length + theirs.length) return segment;
  const [last, first] = [yours.at(-1), theirs[0]];
  const apart =
    last?.kind !== 'blank' &&
    first?.kind !== 'blank' &&
    !(last && last.kind === first?.kind && TIGHT.has(last.kind));
  const blank = apart ? pageMerge.blocksOf(last?.text.endsWith('\r\n') ? '\r\n' : '\n') : [];
  return { ...segment, taken: [...yours, ...blank, ...theirs] };
}

/** What to take where both changed the same blocks. */
function choose({ base, yours, theirs }: pageMerge.Segment): pageMerge.Choice {
  const solid = (blocks: readonly pageMerge.Block[]) =>
    blocks.filter(({ kind }) => kind !== 'blank');
  const [old, own, given] = [solid(base), solid(yours), solid(theirs)];
  const known = new Set(old.map(({ key }) => key));
  // Only taken out: what's newer there stays.
  if (own.every(({ key }) => known.has(key))) return 'theirs';
  const [was, mine] = [old[0], own[0]];
  if (was && mine && old.length === 1 && own.length === 1) {
    // The one of those given that it is now, others put in beside it or not.
    const found = given.flatMap((now) => {
      const text = within(was, mine, now);
      return text === null ? [] : [{ now, text }];
    });
    const [one] = found;
    if (one && found.length === 1) {
      if (one.text === one.now.text) return 'theirs';
      const from = theirs.findIndex(({ kind }) => kind !== 'blank');
      const to = theirs.findLastIndex(({ kind }) => kind !== 'blank') + 1;
      const blocks = theirs
        .slice(from, to)
        .map((block) => (block === one.now ? one.text : block.text));
      return { edit: blocks.join('') };
    }
  }
  return 'both';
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
function within(was: pageMerge.Block, mine: pageMerge.Block, now: pageMerge.Block): string | null {
  if (was.kind !== now.kind || was.kind !== mine.kind || was.kind === 'table') return null;
  const [old, next, given] = [was.text, mine.text, now.text];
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
  const put = (at: number) => given.slice(0, at) + words + given.slice(at);
  const [before, after] = [old.slice(0, head), old.slice(head)];
  // Beside the same words as it was, or none: never in another, or run on with it.
  const fits = (at: number) =>
    wordBefore(given, at) === wordBefore(old, head) &&
    wordAfter(given, at) === wordAfter(old, head);
  const start = isParagraph(was) && isParagraph(now);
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
