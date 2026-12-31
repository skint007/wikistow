import { isHistoryTransaction, redoDepth, undoDepth } from '@milkdown/kit/prose/history';
import { Fragment, type Node } from '@milkdown/kit/prose/model';
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from '@milkdown/kit/prose/state';
import { type Mapping, ReplaceStep } from '@milkdown/kit/prose/transform';
import { $prose } from '@milkdown/kit/utils';
import { EXTERNAL } from './plugins';
import { wordEnd, wordEndIn } from './words';

// Undo and redo never take out what the page was given (#1822). A step of
// the person's replaces, undone, all that lies where it was, and text given
// since may have gone over that very place, or into it. Which place is safe
// can't be told as it goes in, as it may have to replace just what they
// changed. So it's looked at as they undo: each change that would take
// given text out is left undone, whole, and what it would bring back that
// isn't there goes in after that block, in blocks of its own. Never part of
// a change, nor letters into words: where those belong in a text rewritten
// since can't be told.

/**
 * What was given, in the document as it is: from `from` to `to`. The
 * person's changes to undo (`undo`), and to redo (`redo`), up to that many,
 * were made before it.
 */
type Given = {
  readonly from: number;
  readonly to: number;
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

/**
 * What was put back where a change was undone or redone in vain, its text
 * and size then, and which change it is to redo, or undo, now: that would
 * put it in again.
 */
type Spent = {
  readonly text: string;
  readonly size: number;
  readonly from: number;
  readonly to: number;
  readonly undo?: number;
  readonly redo?: number;
};

type Kept = {
  readonly given: readonly Given[];
  readonly gone: readonly Gone[];
  readonly spent: readonly Spent[];
  readonly undo: number;
  readonly redo: number;
};

const kept = new PluginKey<Kept>('wikistow-given');

/** Meta of what was put back (`putBack`): what of it was given, where it is then, and where (`Spent`). */
const PUT_BACK = 'wikistow-put-back';
type PutBack = { given: Given[]; spent: Spent[]; readonly redone: boolean };

// Past so many, the oldest are dropped: the history itself goes back 100 changes.
const GIVEN_MAX = 4_096;
const GONE_MAX = 2_048;

const NONE: Kept = { given: [], gone: [], spent: [], undo: 0, redo: 0 };

/** A part of a document replaced: where it was, and where what's in its place is after. */
type Replaced = readonly [from: number, to: number, start: number, end: number];

const partsOf = (map: Mapping['maps'][number]): Replaced[] => {
  const parts: Replaced[] = [];
  map.forEach((from, to, start, end) => void parts.push([from, to, start, end]));
  return parts;
};

/** `ranges` through a step that replaced `parts`, without what it took out or put in. */
function through(
  ranges: readonly Given[],
  map: Mapping['maps'][number],
  parts: readonly Replaced[],
): Given[] {
  const [first, last] = [parts[0], parts.at(-1)];
  if (!first || !last) return [...ranges];
  const by = last[3] - last[1];
  return ranges.flatMap((range) => {
    if (range.to <= first[0]) return [range];
    if (range.from >= last[1]) return [{ ...range, from: range.from + by, to: range.to + by }];
    let from = map.map(range.from, 1);
    const to = map.map(range.to, -1);
    const left: Given[] = [];
    for (const [, , start, end] of parts) {
      if (end === start || start < from || end > to) continue;
      if (start > from) left.push({ ...range, from, to: start });
      from = end;
    }
    if (from < to) left.push({ ...range, from, to });
    return left;
  });
}

/** What of `ranges` is between `from` and `to`, moved by `by`. */
const cut = (ranges: readonly Given[], from: number, to: number, by: number): Given[] =>
  ranges.flatMap((range) => {
    const [start, end] = [Math.max(range.from, from), Math.min(range.to, to)];
    return start < end ? [{ ...range, from: start + by, to: end + by }] : [];
  });

/**
 * `ranges` some change of the person's was made before, those that touch as
 * one: as others type, each letter is one. Never two with other text
 * between, which nobody gave.
 */
function tidied(ranges: readonly Given[]): Given[] {
  const out: Given[] = [];
  for (const range of [...ranges].sort((a, b) => a.from - b.from || a.to - b.to)) {
    if (range.undo <= 0 && range.redo <= 0) continue;
    const last = out.at(-1);
    if (last && range.from <= last.to)
      out[out.length - 1] = {
        from: last.from,
        to: Math.max(last.to, range.to),
        undo: Math.max(last.undo, range.undo),
        redo: Math.max(last.redo, range.redo),
      };
    else out.push(range);
  }
  return out.length > GIVEN_MAX ? out.sort((a, b) => b.undo - a.undo).slice(0, GIVEN_MAX) : out;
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
  if (parts.length === 0) return [];
  const [undo, redo] = [parts.map((part) => part.undo), parts.map((part) => part.redo)];
  return [{ from: start, to: end, undo: Math.max(...undo), redo: Math.max(...redo) }];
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
  const history = isHistoryTransaction(tr);
  const meta = tr.getMeta(PUT_BACK) as PutBack | undefined;
  let [given, gone, spent] = [[...was.given], [...was.gone], [...was.spent]];
  // What this gives, and what it puts back that was given and they took out.
  let [fresh, back]: [Given[], Given[]] = [[], []];
  for (const map of tr.mapping.maps) {
    const [next, put]: [Gone[], Given[]] = [[], []];
    const taken = new Set<Gone>();
    const parts = partsOf(map);
    for (const [from, to, start, end] of parts) {
      if (!own) put.push({ from: start, to: end, undo, redo });
      else {
        if (history && end > start) put.push(...givenBack(gone, [from, to], [start, end], taken));
        if (to > from)
          next.push({ at: start, end: start, size: to - from, given: cut(given, from, to, -from) });
      }
    }
    gone = gone
      .filter((each) => !taken.has(each))
      .map((each) => ({ ...each, at: map.map(each.at, -1), end: map.map(each.end, 1) }));
    gone.push(...next);
    if (gone.length > GONE_MAX * 2) gone = gone.slice(-GONE_MAX);
    spent = spent.map((each) => ({
      ...each,
      from: map.map(each.from, -1),
      to: map.map(each.to, 1),
    }));
    given = through(given, map, parts);
    if (own) back = [...through(back, map, parts), ...put];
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
  // But not once some of it was taken back (`putBack`): the other way, the
  // history puts in, and takes out, what that change did, beside or over what
  // was given since, so all given since then still is.
  const older = (range: Given): Given => {
    const at = now(range);
    if (!meta) return at;
    if (meta.redone) return at.redo >= redo ? { ...at, undo } : at;
    return at.undo >= undo ? { ...at, redo } : at;
  };
  // Still to be done, that change: what's put back stays noted.
  const lasting = spent
    .map((each) => (each.undo === undefined ? each : { ...each, undo: each.undo - dropped }))
    .filter((each) =>
      each.undo === undefined ? (each.redo ?? 0) <= redo : each.undo > 0 && each.undo <= undo,
    );
  return {
    given: tidied([...[...given, ...(meta?.given ?? [])].map(older), ...back.map(newer)]),
    gone: gone.slice(-GONE_MAX).map((each) => ({ ...each, given: each.given.map(now) })),
    spent: [...lasting, ...(meta?.spent ?? [])],
    undo,
    redo,
  };
}

/**
 * One change an undo made in all: what it took out of the document before,
 * from `from` to `to`, and what is there after, from `start` to `end`.
 */
type Change = { from: number; to: number; start: number; end: number };

/** The changes `maps` make in all, in order, none touching another. */
function changesOf(maps: Mapping['maps']): Change[] {
  let changes: Change[] = [];
  for (const map of maps) {
    const parts = partsOf(map);
    const [first, last] = [parts[0], parts.at(-1)];
    if (!first || !last) continue;
    // A step that wraps or lifts has two parts, neither good alone.
    const [a, b, by] = [first[0], last[1], last[3] - last[1]];
    const [before, after]: [Change[], Change[]] = [[], []];
    const over: Change = { from: -1, to: -1, start: a, end: b };
    for (const change of changes) {
      if (change.end < a) before.push(change);
      else if (change.start > b) {
        change.start += by;
        change.end += by;
        after.push(change);
      } else {
        if (over.from < 0) over.from = change.from - Math.max(0, change.start - a);
        over.to = change.to + Math.max(0, b - change.end);
        over.start = Math.min(over.start, change.start);
        over.end = Math.max(over.end, change.end);
      }
    }
    if (over.from < 0) {
      const shift = (before.at(-1)?.end ?? 0) - (before.at(-1)?.to ?? 0);
      [over.from, over.to] = [a - shift, b - shift];
    }
    over.end += by;
    changes = [...before, over, ...after];
  }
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

/**
 * After an undo or redo that took out what was given since the change it
 * undoes, or put text into a block given since that says it: those changes
 * of it taken back, and after the block, in blocks of its own, what they
 * brought back that isn't there. Null if it did neither.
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
  const spent = was.spent.filter((each) =>
    redone ? each.redo === redoDepth(old) : each.undo === undoDepth(old),
  );
  if (older.length === 0 && spent.length === 0) return null;
  const [before, after] = [old.doc, state.doc];
  const changes = changesOf(trs.flatMap((tr) => tr.mapping.maps));
  // Each taken back, with whether what it brought back is to be kept.
  const undone = changes.flatMap((change): { change: Change; keeps: boolean }[] => {
    const text = after.textBetween(change.start, change.end, '\n', leaf);
    const size = change.end - change.start;
    if (
      size > 0 &&
      spent.some(
        (each) =>
          each.text === text &&
          each.size === size &&
          each.from <= change.to &&
          each.to >= change.from,
      )
    )
      return [{ change, keeps: false }];
    if (takesGiven(before, after, change, older)) return [{ change, keeps: true }];
    return saysAgain(before, after, change, older) ? [{ change, keeps: false }] : [];
  });
  if (undone.length === 0) return null;
  const { tr } = state;
  const meta: PutBack = { given: [], spent: [], redone };
  let cursor: number | null = null;
  // What's put back, where it is in `before` and now.
  const put = (from: number, to: number, at: number) => {
    meta.given.push(...cut(was.given, from, to, at - from));
    const { head } = old.selection;
    cursor ??= at + Math.min(Math.max(head, from), to) - from;
    return at + to - from;
  };
  let done = 0;
  const more: { at: number; nodes: Node[] }[] = [];
  for (const { change, keeps } of undone) {
    if (change.from < done) continue;
    const { from, to, start, end } = change;
    const nodes = keeps ? broughtBack(before, after, change) : [];
    const [at, atEnd] = [tr.mapping.map(start, -1), tr.mapping.map(end, 1)];
    let last: number;
    if (tr.maybeStep(new ReplaceStep(at, atEnd, before.slice(from, to))).failed === null) {
      last = put(from, to, at);
      done = to;
    } else {
      // Where it can't be alone, the top-level blocks it's in.
      const blocks = wholeBlocks(before, after, changes, change);
      const whole = tr.mapping.map(blocks.start, -1);
      const { content } = before.slice(blocks.from, blocks.to);
      tr.replaceWith(whole, tr.mapping.map(blocks.end, 1), content);
      last = put(blocks.from, blocks.to, whole);
      done = blocks.to;
    }
    const text = before.textBetween(from, to, '\n', leaf);
    const spot = { text, size: to - from, from: tr.mapping.map(at, -1), to: last };
    // The other way now, it's the last change of those.
    meta.spent.push(
      redone ? { ...spot, undo: undoDepth(state) } : { ...spot, redo: redoDepth(state) },
    );
    if (nodes.length > 0) more.push({ at: last, nodes });
  }
  // Beside it, theirs again but kept: no step of the history made it there.
  const [undo, redo] = [undoDepth(state), redoDepth(state)];
  for (const { at, nodes } of more.toReversed()) {
    const $at = tr.doc.resolve(at);
    const place = $at.depth > 0 ? $at.after(1) : at;
    const size = Fragment.from(nodes).size;
    const past = (each: number, edge: boolean) =>
      each > place || (each === place && edge) ? each + size : each;
    const shifted = <T extends { from: number; to: number }>(range: T): T => ({
      ...range,
      from: past(range.from, true),
      to: past(range.to, false),
    });
    tr.insert(place, nodes);
    meta.given = [...meta.given.map(shifted), { from: place, to: place + size, undo, redo }];
    meta.spent = meta.spent.map(shifted);
    if (cursor !== null) cursor = past(cursor, false);
  }
  if (cursor !== null) tr.setSelection(TextSelection.near(tr.doc.resolve(cursor)));
  return tr.setMeta(PUT_BACK, meta).setMeta('addToHistory', false).setMeta(EXTERNAL, true);
}

/** Whether `change` took out some of `given`, or left half of a word or block of it. */
function takesGiven(before: Node, after: Node, change: Change, given: readonly Given[]): boolean {
  const { from, to, start, end } = change;
  const halves = [from, to].some(
    (at) => midWord(before, at) && given.some((range) => range.from <= at && at <= range.to),
  );
  if (halves) return true;
  if (blockGiven(before, from, given) && !after.resolve(start).sameParent(after.resolve(end)))
    return true;
  return given.some(
    (range) =>
      range.from < to &&
      range.to > from &&
      unitsIn(before, Math.max(range.from, from), Math.min(range.to, to)).length > 0,
  );
}

/** Whether the textblock `at` is in was given, not only text in it. */
function blockGiven(doc: Node, at: number, given: readonly Given[]): boolean {
  const $at = doc.resolve(at);
  if (!$at.parent.isTextblock) return false;
  const opened = $at.before();
  return given.some((range) => range.from <= opened && opened < range.to);
}

/**
 * Whether `change` only put text in a block given since, which that, or a
 * block given beside it, says: as `one` into the paragraph after
 * `Start one given`.
 */
function saysAgain(before: Node, after: Node, change: Change, given: readonly Given[]): boolean {
  const { from, to, start, end } = change;
  if (from !== to || !blockGiven(before, from, given)) return false;
  const text = after.textBetween(start, end, '\n', leaf).trim();
  if (text === '') return false;
  const $at = before.resolve(from);
  const [open, close] = [$at.before(), $at.after()];
  const beside = unitsIn(before, Math.max(0, open - 2), Math.min(before.content.size, close + 2));
  return beside.some(
    ({ node, at }) =>
      given.some((range) => range.from < at + node.nodeSize && range.to > at) &&
      says(sayOf(node), text),
  );
}

/**
 * What `change` put in, in whole words, each block of text apart, but for
 * what the blocks it changed said before.
 */
function broughtBack(before: Node, after: Node, { from, to, start, end }: Change): Node[] {
  const said = unitsIn(before, Math.max(0, from - 1), to + 1).map(({ node }) => sayOf(node));
  return unitsIn(after, start, end).flatMap(({ node, at }) => {
    if (!node.isTextblock) return said.includes(sayOf(node)) ? [] : [node];
    let [a, b] = [Math.max(start, at + 1), Math.min(end, at + 1 + node.content.size)];
    while (midWord(after, a)) a--;
    while (midWord(after, b)) b++;
    const part = node.copy(node.content.cut(a - at - 1, b - at - 1));
    const text = sayOf(part).trim();
    return text === '' || said.some((one) => says(one, text)) ? [] : [part];
  });
}

/** The top-level blocks of `before` that `change` is in, with any other that crosses their ends, and where they are in `after`. */
function wholeBlocks(
  before: Node,
  after: Node,
  changes: readonly Change[],
  { from, to }: Change,
): Change {
  const startOf = (at: number) => {
    const $at = before.resolve(at);
    return $at.depth > 0 ? $at.before(1) : at;
  };
  const endOf = (at: number) => {
    const $at = before.resolve(at);
    return $at.depth > 0 ? $at.after(1) : at;
  };
  // Where a place outside every change is after.
  const now = (at: number, before: (change: Change) => boolean) => {
    const last = changes.findLast(before);
    return last ? at + last.end - last.to : at;
  };
  let [first, last] = [startOf(from), endOf(to)];
  for (;;) {
    const [wasFirst, wasLast] = [first, last];
    for (const change of changes)
      if (change.from < last && change.to > first) {
        first = Math.min(first, startOf(change.from));
        last = Math.max(last, endOf(change.to));
      }
    const start = now(first, (change) => change.to <= first && change.from < first);
    const end = now(last, (change) => change.from <= last && change.to <= last);
    // Joined with the block beside them, that one too.
    if (after.resolve(start).depth > 0 && first > 0) first = startOf(first - 1);
    if (after.resolve(end).depth > 0 && last < before.content.size) last = endOf(last + 1);
    if (first === wasFirst && last === wasLast) return { from: first, to: last, start, end };
  }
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
