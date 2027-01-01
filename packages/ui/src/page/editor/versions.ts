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
 * `from`, as `versions` has it, but of blocks that read the same, the only one
 * under its headings, before and now, is that one still (#1830): two lists
 * alike, their sections moved, are each under their own. Unless either is
 * another there, as a list changed with a new one like it put in.
 */
export function byHeading(
  was: readonly string[],
  now: readonly string[],
  from: readonly number[],
): number[] {
  if ([...was, ...now].some(hidesHeading)) return [...from];
  const [olds, news] = [placesOf(was), placesOf(now)];
  const found = [...from];
  const taken = new Map(from.map((old, i) => [old, i]));
  for (const [text, under] of news.texts) {
    const before = olds.texts.get(text);
    // One of each: nothing else it could be.
    if (!before || (before.size < 2 && under.size < 2)) continue;
    for (const [path, at] of under) {
      const old = before.get(path);
      if (path === '' || old?.length !== 1 || at.length !== 1) continue;
      const [one = -1, i = -1] = [old[0], at[0]];
      const other = taken.get(one);
      // Either is another's under the same headings already.
      if (other !== undefined && news.paths[other] === path) continue;
      if (olds.paths[from[i] ?? -1] === path) continue;
      if (other !== undefined && found[other] === one) found[other] = -1;
      found[i] = one;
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

/** The headings each of `blocks` is under, and where each text is, by those. */
function placesOf(blocks: readonly string[]) {
  const texts = new Map<string, Map<string, number[]>>();
  const paths: string[] = [];
  const above: { level: number; text: string }[] = [];
  for (const [i, text] of blocks.entries()) {
    const level = levelOf(text);
    while (level > 0 && (above.at(-1)?.level ?? 0) >= level) above.pop();
    const path = above.map((heading) => heading.text).join('\n\n');
    paths.push(path);
    const all = texts.get(text) ?? new Map<string, number[]>();
    const at = all.get(path) ?? [];
    at.push(i);
    texts.set(text, all.set(path, at));
    if (level > 0) above.push({ level, text });
  }
  return { texts, paths };
}

const UNDERLINED = /[^\n]\n {0,3}(=+|-+)[ \t]*$/;

/**
 * Whether a block that reads `text` may hold a heading `levelOf` doesn't see,
 * its section not told from the one before: one further in, or underlined
 * with text right under it or a mark of another block before it.
 */
const hidesHeading = (text: string) =>
  /^ {1,3}#{1,6}(?=\s|$)|[^\n]\n {0,3}(?:=+|-+)[ \t]*\n/m.test(text) ||
  (levelOf(text) === 0 && UNDERLINED.test(text));

/** The level of the heading a block that reads `text` is, or 0. */
function levelOf(text: string): number {
  const marks = /^#{1,6}(?=\s|$)/.exec(text)?.[0];
  if (marks) return marks.length;
  // Or a paragraph underlined.
  const line = kindOf(text) === '' ? UNDERLINED.exec(text)?.[1] : undefined;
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
