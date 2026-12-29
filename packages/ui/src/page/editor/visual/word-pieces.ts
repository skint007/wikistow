import { diffArrays } from 'diff';

/** A run of characters two texts, `held` and `body`, both have, or only one of them. */
export type WordPiece = { readonly kind: 'same' | 'held' | 'body'; readonly length: number };

// As long as the comparison of the lines that differ may take; past that,
// all of them count as rewritten.
const DIFF_MS = 50;
// Rewritten lines are paired only while there are few enough to compare each with each.
const MOST_PAIRS = 10_000;

/**
 * How `held` became `body`, by lines and words, never by letters that match
 * by chance: a line rewritten is another line, and a word rewritten another
 * word, so what's taken out of one takes nothing out of the other (#1602).
 * A line that still has half the words of one, in order, is that line. A
 * list item's number and a task's tick are their line's, whatever they are now.
 * `exact`, for the person's own edits: what's the same is the same letters,
 * and a word typed on, or a letter taken out of one, is that word still.
 */
export function wordPieces(held: string, body: string, exact = false): WordPiece[] {
  const run = singleRun(held, body, exact);
  if (run) return run;
  const [was, now] = [linesOf(held), linesOf(body)];
  let head = 0;
  while (head < was.length && head < now.length && was[head] === now[head]) head++;
  let tail = 0;
  while (
    tail < was.length - head &&
    tail < now.length - head &&
    was[was.length - 1 - tail] === now[now.length - 1 - tail]
  )
    tail++;
  const [old, next] = [was.slice(head, was.length - tail), now.slice(head, now.length - tail)];
  const pieces: WordPiece[] = [{ kind: 'same', length: sizeOf(was.slice(0, head)) }];
  let [removed, added]: [string[], string[]] = [[], []];
  const flush = () => {
    pieces.push(...rewritten(removed, added, exact));
    [removed, added] = [[], []];
  };
  const parts = diffArrays(old, next, { timeout: DIFF_MS });
  if (!parts) [removed, added] = [old, next];
  for (const part of parts ?? []) {
    if (part.removed) removed.push(...part.value);
    else if (part.added) added.push(...part.value);
    else {
      flush();
      pieces.push({ kind: 'same', length: sizeOf(part.value) });
    }
  }
  flush();
  pieces.push({ kind: 'same', length: sizeOf(was.slice(was.length - tail)) });
  return pieces;
}

/** What differs if that's one run put in or taken out, as a key typed: just that, but part of a word only if `exact`. */
function singleRun(held: string, body: string, exact: boolean): WordPiece[] | null {
  const shortest = Math.min(held.length, body.length);
  let head = 0;
  while (head < shortest && held[head] === body[head]) head++;
  let tail = 0;
  while (tail < shortest - head && held[held.length - 1 - tail] === body[body.length - 1 - tail])
    tail++;
  const longer = held.length > body.length ? held : body;
  if (head + tail < shortest) return null;
  tail = shortest - head;
  // Whole lines, where it could as well be those, as an item of a list.
  const { length } = longer;
  for (let back = 0; longer.slice(head, length - tail).includes('\n') && head - back >= 0; back++) {
    if (head === back || longer[head - back - 1] === '\n') {
      [head, tail] = [head - back, tail + back];
      break;
    }
    if (longer[head - back - 1] !== longer[length - tail - back - 1]) break;
  }
  const cuts = (at: number) => splits(longer, at) || (!exact && glued(longer, at));
  if (cuts(head) || cuts(length - tail)) return null;
  return [
    { kind: 'same', length: head },
    { kind: longer === held ? 'held' : 'body', length: longer.length - shortest },
    { kind: 'same', length: tail },
  ];
}

/** Whether `at` is between the two halves of a character, as of an emoji. */
const splits = (text: string, at: number) =>
  /[\ud800-\udbff]/.test(text.charAt(at - 1)) && /[\udc00-\udfff]/.test(text.charAt(at));

// Scripts written without spaces between words.
const UNSPACED = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}`;
const IN_WORD = new RegExp(String.raw`^(?![${UNSPACED}])[\p{L}\p{N}\p{M}_]$`, 'u');

/** Whether `at` is inside a word of `text`. */
const glued = (text: string, at: number) =>
  IN_WORD.test(text.charAt(at - 1)) && IN_WORD.test(text.charAt(at));

const linesOf = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const sizeOf = (parts: readonly string[]) => parts.reduce((sum, part) => sum + part.length, 0);

// What a list item or a task starts with: its number, and its tick.
const MARKER = /^([ \t>]*)(?:(\d{1,9})([.)][ \t]+)|([-*+][ \t]+))?(?:\[([ xX])\](?=[ \t]))?/;

// Words, each character of a script written without spaces, spaces, and anything else one by one.
const TOKENS = new RegExp(
  String.raw`[${UNSPACED}]\p{M}*|(?:(?![${UNSPACED}])[\p{L}\p{N}\p{M}_])+|[ \t]+|\r?\n|.`,
  'gsu',
);
const tokensOf = (text: string) => text.match(TOKENS) ?? [];
const isWord = (token: string) => /[\p{L}\p{N}]/u.test(token);
const wordsOf = (line: string) => tokensOf(line.replace(MARKER, '')).filter(isWord);

/** How much of the shorter of two lines, by its words, the other has too, from 0 to 1. */
function alike(a: readonly string[], b: readonly string[]): number {
  const shorter = Math.min(sizeOf(a), sizeOf(b));
  if (shorter === 0) return 0;
  const left = new Map<string, number>();
  for (const word of a) left.set(word, (left.get(word) ?? 0) + 1);
  let both = 0;
  for (const word of b) {
    const more = left.get(word) ?? 0;
    if (more > 0) both += word.length;
    left.set(word, more - 1);
  }
  return both / shorter;
}

/** Lines `old` that became `next`: each with the one it is now, in order, and by words within it. */
function rewritten(old: readonly string[], next: readonly string[], exact: boolean): WordPiece[] {
  const pieces: WordPiece[] = [];
  let [i, j] = [0, 0];
  const gone = (to: number, put: number) => {
    pieces.push({ kind: 'held', length: sizeOf(old.slice(i, to)) });
    pieces.push({ kind: 'body', length: sizeOf(next.slice(j, put)) });
    [i, j] = [to + 1, put + 1];
  };
  for (const [from, to] of pairs(old, next)) {
    gone(from, to);
    pieces.push(...inLine(old[from] ?? '', next[to] ?? '', exact));
  }
  gone(old.length, next.length);
  return pieces;
}

/** Which of `old` is which of `next`, in order, with the most words the same. */
function pairs(old: readonly string[], next: readonly string[]): [number, number][] {
  if (old.length * next.length > MOST_PAIRS) return [];
  const [was, now] = [old.map(wordsOf), next.map(wordsOf)];
  const score = was.map((a, i) =>
    now.map((b, j) => {
      const share = grown(old[i] ?? '', next[j] ?? '') ? 1 : alike(a, b);
      return share < 0.5 ? 0 : share * Math.min(sizeOf(a), sizeOf(b)) + share;
    }),
  );
  // The best from each pair of places on.
  const best = Array.from({ length: old.length + 1 }, () => new Float64Array(next.length + 1));
  const at = (i: number, j: number) => best[i]?.[j] ?? 0;
  for (let i = old.length - 1; i >= 0; i--)
    for (let j = next.length - 1; j >= 0; j--) {
      const paired = score[i]?.[j] ?? 0;
      const row = best[i];
      if (row)
        row[j] = Math.max(at(i + 1, j), at(i, j + 1), paired > 0 ? paired + at(i + 1, j + 1) : 0);
    }
  const found: [number, number][] = [];
  for (let [i, j] = [0, 0]; i < old.length && j < next.length;) {
    const paired = score[i]?.[j] ?? 0;
    if (paired > 0 && at(i, j) === paired + at(i + 1, j + 1)) found.push([i++, j++]);
    else if (at(i, j) === at(i + 1, j)) i++;
    else j++;
  }
  return found;
}

/** Whether one line's words are the other's with one run put in, as a word typed on. */
function grown(a: string, b: string): boolean {
  const [was, now] = [wordsOf(a).join(' '), wordsOf(b).join(' ')];
  return was !== '' && now !== '' && singleRun(was, now, true) !== null;
}

/** How one line became the other. */
function inLine(was: string, now: string, exact: boolean): WordPiece[] {
  const [a, b] = [MARKER.exec(was), MARKER.exec(now)];
  const pieces: WordPiece[] = [];
  let [from, to] = [0, 0];
  const add = (kind: WordPiece['kind'], length: number) => pieces.push({ kind, length });
  // Both numbered, or both tasks: each part of the one's marker is the other's.
  const parts = (found: RegExpExecArray | null) =>
    [found?.[1], found?.[2], found?.[3] ?? found?.[4]].map((part) => part ?? '');
  const tasks = a?.[5] !== undefined && b?.[5] !== undefined;
  const numbered = a?.[2] !== undefined && b?.[2] !== undefined;
  if (!exact && (tasks || numbered)) {
    const theirs = parts(b);
    for (const [k, part] of parts(a).entries()) {
      const other = theirs[k] ?? '';
      const both = Math.min(part.length, other.length);
      add('same', both);
      add('held', part.length - both);
      add('body', other.length - both);
      from += part.length;
      to += other.length;
    }
    if (tasks) {
      add('same', 3);
      from += 3;
      to += 3;
    }
  }
  let [removed, added] = ['', ''];
  const flush = () => {
    pieces.push(
      ...((exact && singleRun(removed, added, true)) || [
        { kind: 'held' as const, length: removed.length },
        { kind: 'body' as const, length: added.length },
      ]),
    );
    [removed, added] = ['', ''];
  };
  const [old, next] = [was.slice(from), now.slice(to)];
  const words = diffArrays(tokensOf(old), tokensOf(next), { timeout: DIFF_MS });
  if (!words) [removed, added] = [old, next];
  for (const part of words ?? []) {
    const text = part.value.join('');
    if (part.removed) removed += text;
    else if (part.added) added += text;
    else {
      flush();
      add('same', text.length);
    }
  }
  flush();
  return pieces;
}
