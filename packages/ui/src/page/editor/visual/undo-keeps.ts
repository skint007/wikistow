import { isHistoryTransaction, redoDepth, undoDepth } from '@milkdown/kit/prose/history';
import type { Node } from '@milkdown/kit/prose/model';
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from '@milkdown/kit/prose/state';
import { Mapping } from '@milkdown/kit/prose/transform';
import { $prose } from '@milkdown/kit/utils';
import { wordEnd, wordEndIn } from './words';

// Undo and redo never take out what the page was given (#1822). A step of
// the person's replaces, undone, all that lies where it was, and text given
// since may have gone over that very place, or into it. Which place is safe
// can't be told as it goes in, as it may have to replace just what they
// changed. So it's looked at as they undo: the top-level blocks it would
// take given text out of stay as they were, and what it would bring back
// that they don't have goes in after them, in blocks of its own. Whole
// blocks, never letters: where part of a word belongs in a text rewritten
// since can't be told.

/**
 * What was given, in the document as it is: from `from` to `to`, by the
 * change numbered `by`. The person's changes to undo (`undo`), and to redo
 * (`redo`), up to that many, were made before it.
 */
type Given = {
  readonly from: number;
  readonly to: number;
  readonly by: number;
  readonly undo: number;
  readonly redo: number;
};

/**
 * Where the person took out `size` of the document in one step, and what of
 * it was given, by its places in that: at `at`, or, with what was put in
 * there since, up to `end`, as undo puts it back after that.
 */
type Gone = {
  readonly at: number;
  readonly end: number;
  readonly size: number;
  readonly given: readonly Given[];
};

type Kept = {
  readonly given: readonly Given[];
  readonly gone: readonly Gone[];
  readonly undo: number;
  readonly redo: number;
  readonly count: number;
};

const kept = new PluginKey<Kept>('wikistow-given');

/** Meta of what was put back (`putBack`): what of it was given, where it is then. */
const PUT_BACK = 'wikistow-put-back';

// Past so many, those side by side are joined, or the oldest dropped: the
// history itself goes back 100 changes.
const GIVEN_MAX = 4_096;
const GONE_MAX = 2_048;

const NONE: Kept = { given: [], gone: [], undo: 0, redo: 0, count: 0 };

/** `ranges` through `map`, without what it took out or put in. */
function through(ranges: readonly Given[], map: Mapping['maps'][number]): Given[] {
  const put: [number, number][] = [];
  map.forEach((_from, _to, start, end) => {
    if (end > start) put.push([start, end]);
  });
  return ranges.flatMap((range) => {
    let from = map.map(range.from, 1);
    const to = map.map(range.to, -1);
    const parts: Given[] = [];
    for (const [start, end] of put) {
      if (start < from || end > to) continue;
      if (start > from) parts.push({ ...range, from, to: start });
      from = end;
    }
    if (from < to) parts.push({ ...range, from, to });
    return parts;
  });
}

/** What of `ranges` is between `from` and `to`, moved by `by`. */
const cut = (ranges: readonly Given[], from: number, to: number, by: number): Given[] =>
  ranges.flatMap((range) => {
    const [start, end] = [Math.max(range.from, from), Math.min(range.to, to)];
    return start < end ? [{ ...range, from: start + by, to: end + by }] : [];
  });

function fewer(ranges: Given[]): Given[] {
  let out = ranges;
  while (out.length > GIVEN_MAX) {
    out = out
      .sort((a, b) => a.from - b.from)
      .flatMap((range, i) => {
        const next = out[i + 1];
        if (i % 2 === 1) return [];
        return next
          ? [
              {
                ...range,
                to: Math.max(range.to, next.to),
                undo: Math.max(range.undo, next.undo),
                redo: Math.max(range.redo, next.redo),
              },
            ]
          : [range];
      });
  }
  return out;
}

/**
 * What was given of what undo or redo put in at `start` to `end`, where
 * `from` to `to` was: what the person took out there, the last first, as
 * the history puts back; `taken` are those it was.
 */
function givenBack(
  gone: readonly Gone[],
  [from, to]: readonly [number, number],
  [start, end]: readonly [number, number],
  taken: Set<Gone>,
): Given[] {
  const there = gone
    .filter((each) => !taken.has(each) && each.end >= from && each.at <= to)
    .toReversed();
  const exact = there.find(({ size }) => size === end - start);
  if (exact) {
    taken.add(exact);
    return cut(exact.given, 0, exact.size, start);
  }
  // Several at once, as letters taken out one by one: which of it was given
  // isn't told, so all of it may be.
  const several: Gone[] = [];
  let size = 0;
  for (const each of there) {
    if (size >= end - start) break;
    several.push(each);
    size += each.size;
  }
  const all = size === end - start ? several : there;
  if (all === several) for (const each of several) taken.add(each);
  const parts = all.flatMap((each) => each.given);
  const [one] = parts;
  if (!one) return [];
  const [undo, redo] = [parts.map((part) => part.undo), parts.map((part) => part.redo)];
  return [{ from: start, to: end, by: one.by, undo: Math.max(...undo), redo: Math.max(...redo) }];
}

/**
 * `range` of `doc`, out to the ends of the words it starts and ends in: of a
 * word given with letters that were there already, all of it was given.
 */
function wholeWords(doc: Node, range: Given): Given[] {
  let { from, to } = range;
  while (midWord(doc, from)) from--;
  while (midWord(doc, to)) to++;
  return from < to ? [{ ...range, from, to }] : [];
}

// Written without spaces between words, so a run of letters is no one word.
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** Whether `at` is inside a word of `doc`. */
function midWord(doc: Node, at: number): boolean {
  const $at = doc.resolve(at);
  if (wordEndIn($at)) return false;
  const [before, after] = [$at.nodeBefore?.text ?? '', $at.nodeAfter?.text ?? ''];
  return !UNSPACED.test(before.slice(-1)) && !UNSPACED.test(after.slice(0, 1));
}

function apply(tr: Transaction, was: Kept, state: EditorState): Kept {
  if (!tr.docChanged) return was;
  // As the history tells a change of the person's from one it only maps through.
  const root = (tr.getMeta('appendedTransaction') as Transaction | undefined) ?? tr;
  const own = tr.getMeta('addToHistory') !== false && root.getMeta('addToHistory') !== false;
  const [undo, redo] = [undoDepth(state), redoDepth(state)];
  const [history, count] = [isHistoryTransaction(tr), was.count + 1];
  const meta = tr.getMeta(PUT_BACK) as { given: Given[]; redone: boolean } | undefined;
  let [given, gone] = [[...was.given], [...was.gone]];
  // What this gives, and what it puts back that was given and they took out.
  let [fresh, back]: [Given[], Given[]] = [[], []];
  for (const map of tr.mapping.maps) {
    const [next, put]: [Gone[], Given[]] = [[], []];
    const taken = new Set<Gone>();
    map.forEach((from, to, start, end) => {
      if (!own) return void put.push({ from: start, to: end, by: count, undo, redo });
      if (history && end > start) put.push(...givenBack(gone, [from, to], [start, end], taken));
      if (to > from)
        next.push({ at: start, end: start, size: to - from, given: cut(given, from, to, -from) });
    });
    gone = gone
      .filter((each) => !taken.has(each))
      .map((each) => ({ ...each, at: map.map(each.at, -1), end: map.map(each.end, 1) }));
    gone.push(...next);
    given = through(given, map);
    if (own) back = [...through(back, map), ...put];
    else
      fresh = [
        ...fresh.map((each) => ({
          ...each,
          from: map.map(each.from, -1),
          to: map.map(each.to, 1),
        })),
        ...put,
      ];
  }
  // What's put back says itself what of it was given.
  if (meta) fresh = [];
  given.push(...fresh.flatMap((range) => wholeWords(tr.doc, range)));
  // Past its limit, the history drops its oldest changes: the others are numbered from there.
  const dropped = own && !history && undo < was.undo ? was.undo + 1 - undo : 0;
  const now = (range: Given): Given => ({
    ...range,
    undo: Math.min(range.undo - dropped, undo),
    redo: Math.min(range.redo, redo),
  });
  // Undone or redone, a change can be done the other way again: that takes
  // out what it just put back, as the person asked.
  const redone = redo < was.redo;
  const newer = (range: Given): Given => {
    const at = now(range);
    return redone
      ? { ...at, undo: Math.min(at.undo, undo - 1) }
      : { ...at, redo: Math.min(at.redo, redo - 1) };
  };
  // But not what was kept from it: the other way, the history takes that out
  // too, and puts back only what it was then.
  const older = (range: Given): Given =>
    meta?.redone ? { ...now(range), undo } : { ...now(range), redo };
  return {
    given: fewer([...given.map(now), ...back.map(newer), ...(meta?.given ?? []).map(older)]),
    gone: gone.slice(-GONE_MAX).map((each) => ({ ...each, given: each.given.map(now) })),
    undo,
    redo,
    count,
  };
}

/** One change: what it took out of the document before, and what it put in the one after. */
type Change = { readonly from: number; readonly to: number; start: number; end: number };

function changesOf(maps: Mapping['maps']): Change[] {
  const changes: Change[] = [];
  maps.forEach((map, i) => {
    const [before, after] = [
      new Mapping(maps.slice(0, i)).invert(),
      new Mapping(maps.slice(i + 1)),
    ];
    map.forEach((from, to, start, end) =>
      changes.push({
        from: before.map(from, -1),
        to: before.map(to, 1),
        start: after.map(start, 1),
        end: Math.max(after.map(start, 1), after.map(end, -1)),
      }),
    );
  });
  return changes;
}

/** A block with text, or one drawn whole, as a rule. */
const isUnit = (node: Node) => node.isTextblock || (node.isBlock && node.isAtom);

const leaf = (node: Node) => ` ${JSON.stringify(node.toJSON())} `;

/** What `node` says, its pictures and the like too. */
const sayOf = (node: Node) =>
  node.isTextblock ? node.textBetween(0, node.content.size, null, leaf) : leaf(node);

/** The blocks with text of `doc` that `from` to `to` has something of. */
function unitsIn(doc: Node, from: number, to: number): { node: Node; at: number }[] {
  const units: { node: Node; at: number }[] = [];
  doc.nodesBetween(from, Math.min(Math.max(to, from), doc.content.size), (node, at) => {
    if (!isUnit(node)) return true;
    const [start, end] = node.isTextblock
      ? [at + 1, at + node.nodeSize - 1]
      : [at, at + node.nodeSize];
    if (from < end && to > start) units.push({ node, at });
    return false;
  });
  return units;
}

/** Whether `text` has `part`, in whole words. */
function says(text: string, part: string): boolean {
  for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + 1))
    if (wordEnd(text, at) && wordEnd(text, at + part.length)) return true;
  return false;
}

/** Whole top-level blocks an undo changed, where they were and where they are now, and what it put in them. */
type Region = {
  from: number;
  to: number;
  start: number;
  end: number;
  /** Whether something given may have gone from it. */
  lost: boolean;
  /** Whether it put text again in a block given since. */
  put: boolean;
};

/**
 * After an undo or redo that took out what was given since the change it
 * undoes, or put text into a block given since: those top-level blocks as
 * they were, and after them, in blocks of their own, what it brought back
 * that they don't have. Null if it did neither.
 */
function putBack(
  trs: readonly Transaction[],
  old: EditorState,
  state: EditorState,
): Transaction | null {
  const was = kept.getState(old);
  if (!was || !trs.some(isHistoryTransaction)) return null;
  const redone = redoDepth(state) < redoDepth(old);
  // Only over a change made before it was given: one made since is all the person's.
  const older = was.given.filter((range) =>
    redone ? redoDepth(old) <= range.redo : undoDepth(old) <= range.undo,
  );
  if (older.length === 0) return null;
  const [before, after] = [old.doc, state.doc];
  const mapping = new Mapping(trs.flatMap((tr) => tr.mapping.maps));
  const changes = changesOf(mapping.maps);
  const regions: Region[] = [];
  for (const change of changes) {
    const { from, to, start, end } = change;
    const $from = before.resolve(from);
    const opened = $from.parent.isTextblock ? $from.before() : -1;
    const over = older.find((range) => range.from <= opened && opened < range.to);
    const text = after.textBetween(start, end, '\n', leaf);
    // Blocks put in one given split it, and an edge inside a word some of which was given leaves
    // half of that: as if it took some of it out.
    const splits = over && !after.resolve(start).sameParent(after.resolve(end));
    const halves = [from, to].some(
      (at) => midWord(before, at) && older.some((range) => range.from <= at && at <= range.to),
    );
    const lost =
      splits ||
      halves ||
      older.some(
        (range) =>
          range.from < to &&
          range.to > from &&
          unitsIn(before, Math.max(range.from, from), Math.min(range.to, to)).length > 0,
      );
    // Text put in a block given since: where that already says it, as `one` in `Start one given`.
    const put =
      !!over &&
      !lost &&
      text.trim() !== '' &&
      older
        .filter((range) => range.by === over.by)
        .flatMap((range) => unitsIn(before, range.from, range.to))
        .some(({ node }) => says(sayOf(node), text.trim()));
    if (!lost && !put) continue;
    regions.push({
      ...wholeBlocks(before, after, mapping, changes, from, to),
      lost,
      put,
    });
  }
  if (regions.length === 0) return null;
  const { tr } = state;
  const given: Given[] = [];
  const { head } = old.selection;
  let cursor: number | null = null;
  for (const region of joined(regions)) {
    const units = unitsIn(before, region.from, region.to);
    const now = unitsIn(after, region.start, region.end);
    // All that was given there is there still, as where redo puts it back.
    const held = units.filter(({ node, at }) =>
      older.some((range) => range.from < at + node.nodeSize && range.to > at),
    );
    const same = held.every(({ node }) => now.some((unit) => sayOf(unit.node) === sayOf(node)));
    if (!region.put && same) continue;
    const texts = units.map(({ node }) => sayOf(node));
    const more: Node[] = [];
    if (region.lost)
      for (const { node, at } of now) {
        const say = sayOf(node).trim();
        const changed = changes.some(({ start, end }) => start < at + node.nodeSize && end > at);
        if (changed && say !== '' && !texts.some((text) => says(text, say))) more.push(node);
      }
    const start = tr.mapping.map(region.start, -1);
    const blocks = before.slice(region.from, region.to).content;
    tr.replaceWith(start, tr.mapping.map(region.end, 1), [...blocks.content, ...more]);
    given.push(...cut(was.given, region.from, region.to, start - region.from));
    if (head >= region.from && head <= region.to) cursor = start + head - region.from;
  }
  if (!tr.docChanged) return null;
  if (cursor !== null) tr.setSelection(TextSelection.near(tr.doc.resolve(cursor)));
  return tr.setMeta(PUT_BACK, { given, redone }).setMeta('addToHistory', false);
}

/** The top-level blocks of `before` that `from` to `to` is in, and any change that crosses their ends, and where they are in `after`. */
function wholeBlocks(
  before: Node,
  after: Node,
  mapping: Mapping,
  changes: readonly Change[],
  from: number,
  to: number,
): Pick<Region, 'from' | 'to' | 'start' | 'end'> {
  const startOf = (at: number) => {
    const $at = before.resolve(at);
    return $at.depth > 0 ? $at.before(1) : at;
  };
  const endOf = (at: number) => {
    const $at = before.resolve(at);
    return $at.depth > 0 ? $at.after(1) : at;
  };
  let [first, last] = [startOf(from), endOf(to)];
  for (;;) {
    const crossing = changes.filter(
      (change) =>
        change.from < last && change.to > first && (change.from < first || change.to > last),
    );
    for (const change of crossing) {
      first = Math.min(first, startOf(change.from));
      last = Math.max(last, endOf(change.to));
    }
    const [start, end] = [mapping.map(first, -1), mapping.map(last, 1)];
    // Joined with the block beside them, that one too.
    const [open, close] = [after.resolve(start).depth > 0, after.resolve(end).depth > 0];
    if (crossing.length === 0 && !(open && first > 0) && !(close && last < before.content.size))
      return { from: first, to: last, start, end };
    if (open && first > 0) first = startOf(first - 1);
    if (close && last < before.content.size) last = endOf(last + 1);
  }
}

/** `regions` in order, those that overlap as one. */
function joined(regions: Region[]): Region[] {
  const out: Region[] = [];
  for (const region of regions.sort((a, b) => a.from - b.from || a.to - b.to)) {
    const last = out.at(-1);
    const overlap = last && (region.from < last.to || region.start < last.end);
    if (!last || !(overlap || (region.from === last.from && region.to === last.to))) {
      out.push(region);
      continue;
    }
    last.to = Math.max(last.to, region.to);
    last.end = Math.max(last.end, region.end);
    last.lost ||= region.lost;
    last.put ||= region.put;
  }
  return out;
}

/** Notes what the page was given, for `applyKeeping`. After the history. */
export const givenPlugin = () =>
  new Plugin<Kept>({
    key: kept,
    state: { init: () => NONE, apply: (tr, was, _old, state) => apply(tr, was, state) },
  });

/** `givenPlugin`, in the editor. */
export const givenNoted = $prose(givenPlugin);

/**
 * `state` with `tr`, and, where that's an undo or redo, what it took out of
 * what was given since put back (`putBack`). As a change of its own, not one
 * added to the undo (`appendTransaction`): the history maps the changes
 * before it only through the undo, not through what's added to one, and
 * would undo those in the wrong place next.
 */
export function applyKeeping(state: EditorState, tr: Transaction): EditorState {
  const { state: next, transactions } = state.applyTransaction(tr);
  const back = putBack(transactions, state, next);
  return back ? next.apply(back) : next;
}
