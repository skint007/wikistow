import { akin, kindOf, matched, wordsOf } from './versions';

/**
 * `now`, the version given of the block `was`, with the words the person
 * changed in it, which is `mine` as they have it; null unless each line they
 * changed is there still, side by side, in the same item, quote, footnote or
 * table, and they put in and took out no line, and changed only words.
 */
export function withWords(was: string, mine: string, now: string): string | null {
  const [old, next, given] = [was, mine, now].map(linesOf) as [string[], string[], string[]];
  if (old.length !== next.length || kindOf(was) !== kindOf(now)) return null;
  // One put in and one taken out leave as many, but move those between,
  // whichever numbers they have then.
  const [were, are] = [old, next].map((lines) =>
    lines.map((line) => line.replace(/^([ \t>]*)\d+(?=[.)])/, '$1')),
  ) as [string[], string[]];
  const [before, after] = [new Set(were), new Set(are)];
  if (were.some((line, i) => line !== are[i] && (after.has(line) || before.has(are[i] ?? ''))))
    return null;
  const there = linesIn(old, given);
  const changed = old.flatMap((line, i) => (line === next[i] ? [] : [i]));
  const [first, last] = [changed[0] ?? 0, changed.at(-1) ?? 0];
  for (let i = first; i <= last; i++)
    if ((there[i] ?? -1) < 0 || there[i] !== (there[first] ?? 0) + i - first) return null;
  const [inOld, inGiven] = [startsOf(old), startsOf(given)];
  // What's given in one of the lines, by where that starts.
  const from = new Set(there);
  const more = new Set(given.flatMap((_, k) => (from.has(k) ? [] : (inGiven[k] ?? []))));
  // No words run on in others in code, math or HTML.
  const code = /^</.test(was) ? 0 : old.findIndex((line) => CODE.test(line));
  const all = now.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  for (const i of changed) {
    const at = there[i] ?? -1;
    const [one, own, now] = [old[i] ?? '', next[i] ?? '', given[at] ?? ''];
    // A row only written wider or narrower, as its table's are with one that
    // was: it's as given, or as they have it, if that's as it was.
    if (cellsOf(one) !== null && cellsOf(one) === cellsOf(own)) {
      if (now === one) all[at] = own + lineEnd(all[at] ?? '');
      continue;
    }
    if (shapeOf(one) !== shapeOf(own) || !wordsOf(one) || !wordsOf(own)) return null;
    if ((inOld[i] ?? []).some((start, k) => (there[start] ?? -1) !== (inGiven[at]?.[k] ?? -1)))
      return null;
    // Another item, not that one in other words, isn't what's given in it is in.
    if (more.has(at) && !akin(wordsOf(one), wordsOf(own))) return null;
    const alone = (code >= 0 && i >= code) || /^[ \t>]*[|<]/.test(one);
    const line = now === one ? own : alone ? null : wordsIn(one, own, now);
    if (line === null) return null;
    all[at] = line + lineEnd(all[at] ?? '');
  }
  return all.join('');
}

/** Where the place `at` in `text` is in `now`, a version of it, if its line is there still. */
export function placed(text: string, now: string, at: number): number | null {
  if (text === now) return at;
  const before = text.slice(0, at).split('\n');
  const [i, column] = [before.length - 1, before.at(-1)?.length ?? 0];
  const [old, given] = [linesOf(text), linesOf(now)];
  const [line, is] = [old[i] ?? '', linesIn(old, given)[i] ?? -1];
  const there = given[is];
  if (there === undefined) return null;
  const start = now.split('\n').slice(0, is).join('\n').length + (is > 0 ? 1 : 0);
  if (there.startsWith(line.slice(0, column))) return start + column;
  const rest = line.slice(column);
  return there.endsWith(rest) ? start + there.length - rest.length : null;
}

const lineEnd = (line: string) => /\r?\n$/.exec(line)?.[0] ?? '';

/** What a table's row says, however wide it's written; null if it's no row. */
const cellsOf = (line: string) =>
  /^[ \t>]*\|/.test(line) ? line.replace(/\s+/g, ' ').replace(/-+/g, '-') : null;

/** The lines of a block, without what ends each. */
const linesOf = (text: string) => text.replace(/\r?\n$/, '').split(/\r?\n/);

/**
 * Which line of `now` each of `was` is, or -1: just so, or one by one where
 * as many are between two that are, if each says much the same.
 */
function linesIn(was: readonly string[], now: readonly string[]): number[] {
  const same = matched(was, now);
  const there = was.map((_, i) => same.at(i));
  for (let i = 0; i < was.length; i++) {
    if ((there[i] ?? 0) >= 0) continue;
    let end = i;
    while (end < was.length && (there[end] ?? 0) < 0) end++;
    const from = (there[i - 1] ?? -1) + 1;
    const to = end < was.length ? (there[end] ?? 0) : now.length;
    for (let k = 0; to - from === end - i && k < end - i; k++) {
      const [one, other] = [was[i + k] ?? '', now[from + k] ?? ''];
      if (shapeOf(one) === shapeOf(other) && akin(wordsOf(one), wordsOf(other)))
        there[i + k] = from + k;
    }
    i = end;
  }
  return there;
}

const START = /^[ \t>]*/;
const depthOf = (line: string) => START.exec(line)?.[0].length ?? 0;
const isBlank = (line: string) => depthOf(line) === line.length;

/** What a line is, whatever its words are: how far in, of an item, heading, row or fence, and how many cells. */
const shapeOf = (line: string) =>
  `${/^(?:[ \t]*(?:>|[-*+](?=\s|$)|\d+[.)](?=\s|$)|#+(?=\s)|\||`{3}|~{3}|\$\$|\[\^[^\]]*\]:))*[ \t]*/.exec(line)?.[0]}${
    /^[ \t>]*\|/.test(line) ? (line.match(/(?<!\\)\|/g)?.length ?? 0) : ''
  }`;

/**
 * For each line, the ones that start what it's in, or -1: the last before it
 * less far in, as its item's, and the first of its table and its quote.
 */
function startsOf(lines: readonly string[]): number[][] {
  const open: number[] = [];
  const found: number[][] = [];
  for (const [i, line] of lines.entries()) {
    if (!isBlank(line))
      while (open.length > 0 && depthOf(lines[open.at(-1) ?? 0] ?? '') >= depthOf(line)) open.pop();
    const runs = [/^[ \t>]*\|/, /^[ \t]*>/].map((kind, k) => {
      if (!kind.test(line) || !kind.test(lines[i - 1] ?? '')) return -1;
      const before = found[i - 1]?.[k + 1] ?? -1;
      return before < 0 ? i - 1 : before;
    });
    found.push([open.at(-1) ?? -1, ...runs]);
    if (!isBlank(line)) open.push(i);
  }
  return found;
}

// A line that starts code or math, in an item or quote or not.
const CODE = /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)*(?:`{3}[^`]*|~{3}.*|\${2,}[ \t]*)$/;

const TICK = /^(\s*(?:[-*+]|\d+[.)])\s+\[)[ xX](?=\]\s)/;

/**
 * What was put in the line `old`, which is `next` now, in the one given: a
 * tick, or words put in after or before all the same ones; or nothing, if
 * words were only taken out. Null if it can't be told where.
 */
function wordsIn(old: string, next: string, given: string): string | null {
  const tick = TICK.exec(next)?.[0].at(-1);
  if (tick && TICK.test(old) && old.replace(TICK, `$1${tick}`) === next)
    return TICK.test(given) ? given.replace(TICK, `$1${tick}`) : null;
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
  // Beside the same as it was, or a space: never in a word, link or number, or run on with it.
  const fits = (at: number) =>
    wordBefore(given, at) === wordBefore(old, head) &&
    wordAfter(given, at) === wordAfter(old, head);
  if (given.startsWith(before) && fits(head)) return put(head);
  // Or all of it, where it only had more put before it.
  const end = given.length - after.length;
  return given.endsWith(after) && fits(end) ? put(end) : null;
}

const wordBefore = (text: string, at: number) =>
  /\S*$/.exec(text.slice(Math.max(0, at - 100), at))?.[0];
const wordAfter = (text: string, at: number) => /^\S*/.exec(text.slice(at, at + 100))?.[0];
