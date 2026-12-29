import type { Nodes, Parents as ParentNodes, Root } from 'mdast';
import { pageMerge } from '@wikistow/client';
import { parseMarkdown } from '@wikistow/client/markdown';

type Block = pageMerge.Block;

/** One list, item, quote, footnote or table of a text, which its blocks are in. */
export type Holder = {
  readonly kind: 'list' | 'item' | 'quote' | 'footnote' | 'table';
  /** What a footnote is known by. */
  readonly label?: string;
  /** The one it's the same as in another version of the text, if any. */
  as: Holder | null;
};

/** What a block is in, outermost first. */
export type Place = {
  readonly in: readonly Holder[];
  /** How many of those, the innermost, it's the first block of. */
  readonly starts: number;
};

/** What can be in two, or without the block it starts with, and what's in it be in the same still. */
export const SPLIT = new Set<Holder['kind']>(['list', 'quote']);

const NOWHERE: Place = { in: [], starts: 0 };

/** The one that stands for all those `holder` is the same as. */
export function sameAs(holder: Holder): Holder {
  let at = holder;
  while (at.as) at = at.as;
  return at;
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
  const left = [...all];
  let both = 0;
  for (const word of some) {
    const at = left.indexOf(word);
    if (at < 0) continue;
    left[at] = '';
    both++;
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

// The texts last read: as someone types, only one of the versions changes.
const read = new Map<string, Root>();
function treeOf(text: string): Root {
  const tree = read.get(text) ?? parseMarkdown(text);
  read.delete(text);
  read.set(text, tree);
  for (const [old] of read) {
    if (read.size <= 4) break;
    read.delete(old);
  }
  return tree;
}

/** What each of `blocks`, a whole text's, is in. */
function placesOf(blocks: readonly Block[]): Map<Block, Place> {
  const text = blocks.map((block) => block.text).join('');
  // By where the line each starts on does, as blocks are cut there.
  const lines = new Map<number, Place>();
  const begun = new Set<Holder>();
  const add = (node: Nodes, around: readonly Holder[]) => {
    const starts = around.filter((holder) => !begun.has(holder)).length;
    for (const holder of around) begun.add(holder);
    const at = text.lastIndexOf('\n', (node.position?.start.offset ?? 0) - 1) + 1;
    if (!lines.has(at)) lines.set(at, { in: around, starts });
  };
  const visit = (parent: ParentNodes, around: readonly Holder[]) => {
    for (const child of parent.children as Nodes[]) {
      const within = (kind: Holder['kind']) => [...around, { kind, as: null }];
      if (child.type === 'list') visit(child, within('list'));
      else if (child.type === 'listItem' && child.children.length === 0) add(child, within('item'));
      else if (child.type === 'listItem') visit(child, within('item'));
      else if (child.type === 'blockquote') visit(child, within('quote'));
      else if (child.type === 'footnoteDefinition')
        visit(child, [...around, { kind: 'footnote', label: child.identifier, as: null }]);
      else if (child.type === 'table') {
        const table = within('table');
        for (const row of child.children) add(row, table);
      } else add(child, around);
    }
  };
  visit(treeOf(text), []);
  const places = new Map<Block, Place>();
  let at = 0;
  for (const block of blocks) {
    if (block.kind !== 'blank') places.set(block, lines.get(at) ?? NOWHERE);
    at += block.text.length;
  }
  return places;
}

/**
 * What each block is in, in every version of a text, and which of those
 * items, quotes, footnotes and tables are the same one: so a merge can keep
 * each block in what it was in, which how it reads doesn't say (#1602).
 */
export class Parents {
  readonly #places: Map<Block, Place>;
  /** The places of the blocks that read as each key says, in the versions merged. */
  readonly #byKey = new Map<string, Place[]>();
  /** Those of blocks with words of both. */
  readonly #byText = new Map<string, Place[]>();

  /** Of `base`, and the two versions made from it. */
  constructor(base: readonly Block[], yours: readonly Block[], theirs: readonly Block[]) {
    // Those that stay as they are last, so they're the ones kept (`treeOf`).
    this.#places = new Map([...placesOf(yours), ...placesOf(base), ...placesOf(theirs)]);
    // A footnote is the one its label says, whatever it reads.
    const labels = new Map<string, Holder>();
    for (const place of this.#places.values())
      for (const holder of place.in) {
        if (holder.label === undefined || holder.as) continue;
        const one = labels.get(holder.label);
        if (!one) labels.set(holder.label, holder);
        else if (one !== holder) holder.as = one;
      }
    for (const block of [...yours, ...theirs]) {
      if (block.kind === 'blank') continue;
      const alike = this.#byKey.get(block.key);
      if (alike) alike.push(this.of(block));
      else this.#byKey.set(block.key, [this.of(block)]);
    }
  }

  of(block: Block): Place {
    return this.#places.get(block) ?? NOWHERE;
  }

  /**
   * `block`, of `base`, is `now` in a version of it: so is what they start, and
   * the list or quote they're in, if it says much the same; or the table, if
   * it's a row there still.
   */
  link(block: Block, now: Block): void {
    const [a, b] = [this.of(block), this.of(now)];
    if (a.in.length !== b.in.length) return;
    for (const [i, holder] of a.in.entries()) {
      const other = b.in[i];
      if (!other || other.kind !== holder.kind) return;
      const first = i >= a.in.length - a.starts && i >= b.in.length - b.starts;
      const [one, two] = [sameAs(holder), sameAs(other)];
      const same =
        ((first || SPLIT.has(holder.kind)) && akin(wordsOf(block.text), wordsOf(now.text))) ||
        // Which list an item is in is only for where it goes.
        holder.kind === 'list' ||
        (holder.kind === 'footnote' && holder.label === other.label) ||
        (holder.kind === 'table' && block.key === now.key);
      if (same && one !== two) two.as = one;
    }
  }

  /** `block`, which reads as none of the versions' do, is in a merge for `now`. */
  reads(block: Block, now: Block): void {
    this.#byText.set(block.text.trimEnd(), [this.of(now)]);
  }

  /** Whether what `a` starts, if anything, is the same as what `b` does. */
  linked(a: Block, b: Block): boolean {
    const [one, two] = [this.of(a), this.of(b)];
    return (
      one.in.length === two.in.length &&
      one.in.every((holder, i) => {
        const other = two.in[i];
        return i < one.in.length - one.starts || (!!other && sameAs(holder) === sameAs(other));
      })
    );
  }

  /** Whether `a` and `b` are in the same, but for what each starts itself, and lists. */
  together(a: Block, b: Block): boolean {
    const [one, two] = [a, b].map((block) => {
      const place = this.of(block);
      const within = place.in.slice(0, place.in.length - place.starts);
      return within.findLast(({ kind }) => kind !== 'list');
    });
    return one && two ? sameAs(one) === sameAs(two) : one === two;
  }

  /**
   * Whether each of `blocks`, a merge of the versions, is in what it is in a
   * version that has it: all that's in one item, quote, footnote or table was
   * in the same. One that reads as none in them did isn't looked at.
   */
  kept(blocks: readonly Block[]): boolean {
    const begun = new Set<Holder>();
    const could = new Map<Holder, Set<Holder>>();
    // Which list an item is in doesn't matter, only what that list is in.
    const holders = (place: Place) => place.in.filter(({ kind }) => kind !== 'list');
    for (const [block, place] of placesOf(blocks)) {
      const were = this.#byKey.get(block.key) ?? this.#byText.get(block.text.trimEnd());
      if (!were) continue;
      const now = holders(place);
      const alike = were
        .map(holders)
        .filter((was) => was.map(({ kind }) => kind).join() === now.map(({ kind }) => kind).join());
      if (alike.length === 0) return false;
      // What it starts, and what that's in: if that was moved, what's in it goes along.
      const outer = now.findLastIndex((holder) => begun.has(holder));
      for (const [i, holder] of now.entries()) {
        begun.add(holder);
        if (i < outer) continue;
        const were = new Set(alike.flatMap((was) => (was[i] ? [sameAs(was[i])] : [])));
        const before = could.get(holder);
        const left = before ? new Set([...before].filter((each) => were.has(each))) : were;
        if (left.size === 0) return false;
        could.set(holder, left);
      }
    }
    return true;
  }
}
