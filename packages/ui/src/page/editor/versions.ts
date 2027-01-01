// Which part of a text is which in another version of it: line by line, or
// block by block, by what they say.

/** How many lines `a` and `b` start with alike, and end with. */
function shared(a: readonly string[], b: readonly string[]): { head: number; tail: number } {
  const shorter = Math.min(a.length, b.length);
  let head = 0;
  while (head < shorter && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < shorter - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { head, tail };
}

export type Matched = {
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
export function matched(old: readonly string[], next: readonly string[]): Matched {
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

/** The words of a block that reads `text`, without what makes it an item, a footnote, a row or code. */
export const wordsOf = (text: string) =>
  text
    .replace(
      /^[ \t>]*(?:(?:[-*+]|\d+[.)])(?:[ \t]+(?:\[[ xX]\](?=\s))?|(?=\r?\n|$))|\[\^[^\]\n]*\]:)/,
      '',
    )
    .replace(/[-|:`~$#>\s]+/g, ' ')
    .trim();

// The words of a text, kept while it's compared with others.
let split = new Map<string, readonly string[]>();
function splitOf(text: string): readonly string[] {
  if (split.size > 2_000) split = new Map();
  const words = split.get(text) ?? text.split(' ');
  split.set(text, words);
  return words;
}

/** How alike `two`, the words of a block, is to `one`, what it may have been, up to 1. */
export function likeness(one: string, two: string): number {
  if (one === two) return 1;
  const [longer, shorter] = one.length > two.length ? [one, two] : [two, one];
  if (shorter === '') return 0;
  // The words in both, of all there are.
  const [all, some] = [splitOf(longer), splitOf(shorter)];
  const left = new Map<string, number>();
  for (const word of all) left.set(word, (left.get(word) ?? 0) + 1);
  let both = 0;
  for (const word of some) {
    const more = left.get(word) ?? 0;
    if (more > 0) both++;
    left.set(word, more - 1);
  }
  // Or the letters both start and end with, as where one is put right.
  let head = 0;
  while (head < shorter.length && one[head] === two[head]) head++;
  let tail = 0;
  while (tail < shorter.length - head && one.at(-1 - tail) === two.at(-1 - tail)) tail++;
  const words = (2 * both) / (all.length + some.length);
  // All of `one`, with more put before or after it, is more alike than most of it.
  const whole = ` ${longer} `.includes(` ${shorter} `);
  if (whole && shorter === one) return 0.9 + words / 10;
  // Or the other way, or typed on in its first or last word.
  const on = whole || longer.startsWith(shorter) || longer.endsWith(shorter);
  return Math.max(words, (head + tail) / longer.length, on ? AKIN : 0);
}

const AKIN = 0.75;

/**
 * Whether the words of two blocks say much the same. Else one was put in for
 * the other, and what was in that isn't in this. An item emptied is the same.
 */
export const akin = (one: string, two: string) =>
  one === '' || two === '' || likeness(one, two) >= AKIN;

const LIST = /^(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;

/** What a block that reads `text` is, near enough to say which it may have been. */
export const kindOf = (text: string) =>
  LIST.test(text) ? 'list' : (/^(?:[>|#$<]|```|~~~)/.exec(text)?.[0] ?? '');

/**
 * Which of `was`, a page's blocks, each of `now` is, a later version's: just
 * so, or changed; -1 for one put in.
 */
export function versions(was: readonly string[], now: readonly string[]): number[] {
  const from = now.map(() => -1);
  const same = matched(was, now);
  let [gone, put]: [number[], number] = [[], 0];
  for (let i = 0; i <= was.length; i++) {
    const at = i < was.length ? same.at(i) : now.length;
    if (at < 0) {
      gone.push(i);
      continue;
    }
    const between = Array.from({ length: at - put }, (_, k) => put + k);
    const found = paired(
      gone.map((k) => was[k] ?? ''),
      between.map((k) => now[k] ?? ''),
    );
    for (const [k, one] of found.entries()) if (one !== undefined) from[put + k] = gone[one] ?? -1;
    if (at < now.length) from[at] = i;
    [gone, put] = [[], at + 1];
  }
  return from;
}

/**
 * `from`, as `versions` has it, but blocks that read the same told apart by
 * the headings they're under, where those say which is which (#1830): two
 * lists alike, their sections moved, are each still under their own.
 */
export function byHeading(
  was: readonly string[],
  now: readonly string[],
  from: readonly number[],
): number[] {
  // A heading this can't see, its section not told from the one before: further
  // in, it may be in the block before it; underlined, have text right under it.
  const unseen = /^ {1,3}#{1,6}(?=\s|$)|[^\n]\n {0,3}(?:=+|-+)[ \t]*\n/m;
  if ([...was, ...now].some((text) => unseen.test(text))) return [...from];
  const [olds, news] = [placesOf(was), placesOf(now)];
  const found = [...from];
  const taken = new Map(from.map((old, i) => [old, i]));
  for (const [text, under] of news) {
    const before = olds.get(text);
    // One of each: nothing else it could be.
    if (!before || (countOf(before) < 2 && countOf(under) < 2)) continue;
    for (const [path, at] of under) {
      const old = before.get(path) ?? [];
      if (old.length !== at.length) continue;
      // As many there as before: those taken for another's are the ones left, in order.
      const own = new Set(old);
      const kept = new Set(at.map((i) => from[i] ?? -1).filter((one) => own.has(one)));
      const left = old.filter((one) => !kept.has(one));
      for (const one of left) {
        const other = taken.get(one);
        if (other !== undefined && found[other] === one) found[other] = -1;
      }
      for (const i of at) if (!own.has(from[i] ?? -1)) found[i] = left.shift() ?? -1;
    }
  }
  return found;
}

/**
 * Whether `now`, whose blocks were those `from` says of `was`, has each of
 * them still, its headings as they were, and no part of one in a block of its
 * own, as a list made two: words were changed in them, and others put in.
 */
export function onlyAdded(
  was: readonly string[],
  now: readonly string[],
  from: readonly number[],
): boolean {
  const added = now.filter((_, i) => (from[i] ?? -1) < 0);
  if (now.length - added.length !== was.length) return false;
  for (const [i, text] of now.entries()) {
    const old = was[from[i] ?? -1];
    if (text !== old && (levelOf(text) > 0 || levelOf(old ?? '') > 0)) return false;
  }
  if (added.length === 0) return true;
  const lines = new Set(was.flatMap((text) => text.split('\n')));
  return !added.some((text) =>
    text.split('\n').some((line) => line.trim() !== '' && lines.has(line)),
  );
}

const countOf = (places: ReadonlyMap<string, readonly number[]>) =>
  [...places.values()].reduce((sum, at) => sum + at.length, 0);

/** Where each text in `blocks` is, by the headings it's under. */
function placesOf(blocks: readonly string[]): Map<string, Map<string, number[]>> {
  const places = new Map<string, Map<string, number[]>>();
  const path: { level: number; text: string }[] = [];
  for (const [i, text] of blocks.entries()) {
    const level = levelOf(text);
    while (level > 0 && (path.at(-1)?.level ?? 0) >= level) path.pop();
    const under = path.map((heading) => heading.text).join('\n\n');
    const all = places.get(text) ?? new Map<string, number[]>();
    const at = all.get(under) ?? [];
    at.push(i);
    places.set(text, all.set(under, at));
    if (level > 0) path.push({ level, text });
  }
  return places;
}

/** The level of the heading a block that reads `text` is, or 0. */
function levelOf(text: string): number {
  const marks = /^#{1,6}(?=\s|$)/.exec(text)?.[0];
  if (marks) return marks.length;
  // Or a paragraph underlined.
  const line = kindOf(text) === '' ? /\n {0,3}(=+|-+)[ \t]*$/.exec(text)?.[1] : undefined;
  return line ? (line.startsWith('=') ? 1 : 2) : 0;
}

// How far from where it was a block changed among many is looked for.
const NEARBY = 30;
const MANY = 10_000;
// How much of a long block is compared.
const READ = 500;

/**
 * Which of `gone`, blocks taken out, each of `put`, in their place, is, in
 * order: so that all together are the most alike they can be. One of its kind
 * goes before another, as a paragraph made a heading, and any before none.
 */
function paired(gone: readonly string[], put: readonly string[]): (number | undefined)[] {
  const many = gone.length * put.length > MANY;
  const [olds, news] = [gone, put].map((all) =>
    all.map((text) => ({ kind: kindOf(text), words: wordsOf(text.slice(0, READ)) })),
  ) as [{ kind: string; words: string }[], { kind: string; words: string }[]];
  const score = (i: number, j: number) => {
    const [one, two] = [olds[i], news[j]];
    if (!one || !two) return 0;
    if (many && Math.abs((i * put.length) / gone.length - j) > NEARBY) return 0;
    const much = likeness(one.words, two.words);
    const same = one.kind === two.kind;
    if (one.words !== '' && two.words !== '' && much >= AKIN) return (same ? 10 : 5) * (1 + much);
    return same ? 1 + much : 0.5;
  };
  // The best from each on, back from the last, so that of two as good the first is.
  const [rows, width] = [gone.length, put.length + 1];
  const scores = new Float64Array(rows * width);
  const best = new Float64Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i--)
    for (let j = width - 2; j >= 0; j--) {
      const both = (scores[i * width + j] = score(i, j));
      best[i * width + j] = Math.max(
        best[(i + 1) * width + j] ?? 0,
        best[i * width + j + 1] ?? 0,
        both > 0 ? both + (best[(i + 1) * width + j + 1] ?? 0) : 0,
      );
    }
  const was: (number | undefined)[] = put.map(() => undefined);
  for (let [i, j] = [0, 0]; i < rows && j < width - 1;) {
    const [here, both] = [best[i * width + j] ?? 0, scores[i * width + j] ?? 0];
    if (both > 0 && here === both + (best[(i + 1) * width + j + 1] ?? 0)) was[j++] = i++;
    else if (here === best[(i + 1) * width + j]) i++;
    else j++;
  }
  return was;
}
