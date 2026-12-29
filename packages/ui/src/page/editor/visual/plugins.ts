import { inTableCell, parseWikilink, type WikilinkNode } from '@wikistow/client';
import { parserCtx, schemaCtx, serializerCtx } from '@milkdown/kit/core';
import type { Ctx } from '@milkdown/kit/ctx';
import { newlineInCode } from '@milkdown/kit/prose/commands';
import { GapCursor, gapCursor } from '@milkdown/kit/prose/gapcursor';
import { closeHistory, isHistoryTransaction } from '@milkdown/kit/prose/history';
import { keymap } from '@milkdown/kit/prose/keymap';
import {
  type Attrs,
  DOMSerializer,
  Fragment,
  type DOMOutputSpec,
  Mark,
  Slice,
  type MarkType,
  type Node,
  type ResolvedPos,
  type Schema,
} from '@milkdown/kit/prose/model';
import {
  AllSelection,
  type EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  type SelectionBookmark,
  TextSelection,
  type Transaction,
} from '@milkdown/kit/prose/state';
import { splitListItem } from '@milkdown/kit/prose/schema-list';
import {
  AddMarkStep,
  canSplit,
  dropPoint,
  type Mappable,
  type Mapping,
  RemoveMarkStep,
  type StepMap,
} from '@milkdown/kit/prose/transform';
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view';
import { languageShown, said } from '../said';
import { fixTables, fixTablesKey } from '@milkdown/kit/prose/tables';
import { $prose } from '@milkdown/kit/utils';
import { normalizeIdentifier } from 'micromark-util-normalize-identifier';
import { pastedFiles } from '../pasted-files';
import type { Hold } from '../hold';
import { whenUploaded, type EditorSurfaceProps } from '../surface';
import { fromAnotherTab, MARKDOWN_MARK, markOf } from './copy-marks';
import { BLOCK_TIMED, checkFidelity, fidelityOf, withLf } from './fidelity';
import type { VisualHost } from './host';
import { addressOf, ATOM, literalLinks } from './literals';
import { unstyled } from './pasted-html';
import { wordEndIn, wordEnds } from './words';
import { inlineHtml } from './read-alone';
import { COPIED, copiedLinkId, linkId } from './schema';
import { ambiguity } from './wikilink-node';
import type { Writer } from './writer';

/** Meta on a change the session made (`replace`), which isn't reported as an edit. */
export const EXTERNAL = 'wikistow-external';

/**
 * Meta of a change from outside (`replaceIn`): the places in the document
 * before it, mapped as if each edit had gone in in its parts, either side
 * of text both versions have, while the transaction has `steps` steps.
 */
export const PLACES = 'wikistow-places';
export type Places = {
  mapping: Mapping;
  steps: number;
  /**
   * The edits that went in in parts (`replaceIn`), in the document after
   * the first `step` maps: in their textblocks, a selection keeps to its
   * text only where that is found once before and after, just where it is (`onlyAt`).
   */
  split: readonly (readonly [number, number])[];
  step: number;
};

/** How places map through `tr`: as `PLACES` says, if it still holds, else by its steps. */
export function placesThrough(tr: Transaction): Mapping {
  return placesOf(tr)?.mapping ?? tr.mapping;
}

/** `tr`'s `PLACES`, if they still hold. */
function placesOf(tr: Transaction): Places | null {
  const places = tr.getMeta(PLACES) as Places | undefined;
  return places && places.steps === tr.steps.length ? places : null;
}

/**
 * What undoing or redoing the person's own changes would replace, in the
 * document as it is now, as ranges in order (`Undoable`):
 * - `inside`: what each step of theirs put in, undo's and redo's too, each
 *   mapped as ProseMirror's history maps the step that undoes it, its start
 *   after what's put in there and its end before; what's put in strictly
 *   inside one goes with it.
 * - `around`: where each step of theirs took something out, ends and all,
 *   each end mapped outward. Undoing it puts back what went, and the
 *   history then maps the steps before it as if it never went, so a range
 *   that step cut short is whole again, and what another put in at the cut
 *   is inside it: a rule pasted and taken out, then `Meeting` put in where
 *   it was, went with undoing the paste.
 * Kept for as long as the editor is, so they hold at least what the
 * history does, which keeps only its last events.
 */
type Undoable = { inside: readonly HeldRange[]; around: readonly HeldRange[] };

const undoable = new PluginKey<Undoable>('wikistow-undoable');

/** Keeps `undoable`, from each change as prosemirror-history records it. */
export const undoablePlugin = () =>
  new Plugin<Undoable>({
    key: undoable,
    state: {
      init: () => ({ inside: [], around: [] }),
      apply: (tr, ranges) => (tr.docChanged ? throughOwn(ranges, tr) : ranges),
    },
  });

/** `undoablePlugin`, in the editor. */
export const ownSteps = $prose(undoablePlugin);

/**
 * How many ranges `undoable` keeps of each kind: past that, those side by
 * side are joined, which only makes it hold more, so a session's many
 * edits, or one change of many steps, as text put in each item of a long
 * list, cost no more to map with each change.
 */
const UNDOABLE_MAX = 256;

function throughOwn({ inside, around }: Undoable, tr: Transaction): Undoable {
  // As the history tells a change of the person's from one it only maps through.
  const appended = tr.getMeta('appendedTransaction') as Transaction | undefined;
  const own = tr.getMeta('addToHistory') !== false && appended?.getMeta('addToHistory') !== false;
  let [open, closed] = [[...inside], [...around]];
  for (const map of tr.mapping.maps) {
    open = open
      .map(({ from, to }) => ({ from: map.map(from, 1), to: map.map(to, -1) }))
      .filter(({ from, to }) => from < to);
    closed = closed.map(({ from, to }) => ({ from: map.map(from, -1), to: map.map(to, 1) }));
    if (own)
      map.forEach((from, to, start, end) => {
        if (to > from) closed.push({ from: start, to: end });
        else if (end > start) open.push({ from: start, to: end });
      });
    if (open.length > UNDOABLE_MAX * 2) open = fewer(joined(open));
    if (closed.length > UNDOABLE_MAX * 2) closed = fewer(joined(closed));
  }
  return { inside: fewer(joined(open)), around: fewer(joined(closed)) };
}

/** `ranges` in order, those that touch or overlap joined. */
function joined(ranges: readonly HeldRange[]): HeldRange[] {
  const sorted = [...ranges].sort((a, b) => a.from - b.from);
  const out: HeldRange[] = [];
  for (const range of sorted) {
    const last = out.at(-1);
    if (last && range.from <= last.to)
      out[out.length - 1] = { ...last, to: Math.max(last.to, range.to) };
    else out.push(range);
  }
  return out;
}

/** `ranges`, in order and apart, at most `UNDOABLE_MAX`: each two side by side joined while there are more. */
function fewer(ranges: HeldRange[]): HeldRange[] {
  let out = ranges;
  while (out.length > UNDOABLE_MAX) {
    const pairs: HeldRange[] = [];
    for (let i = 0; i < out.length; i += 2) {
      const [a, b] = [out[i], out[i + 1]];
      if (a) pairs.push(b ? { from: a.from, to: b.to } : a);
    }
    out = pairs;
  }
  return out;
}

/**
 * Whether something put in at a place in `state`'s document could go with
 * undoing or redoing one of the person's own changes (`undoable`): strictly
 * inside what one put in, or anywhere one took something out, its ends too.
 */
export function undoesOver(state: EditorState): (at: number) => boolean {
  const { inside, around } = undoable.getState(state) ?? { inside: [], around: [] };
  // The last of `ranges` starting before `at`, or at it if `edges`.
  const before = (ranges: readonly HeldRange[], at: number, edges: boolean) => {
    let [lo, hi] = [0, ranges.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const from = ranges[mid]?.from ?? 0;
      if (edges ? from <= at : from < at) lo = mid + 1;
      else hi = mid;
    }
    return ranges[lo - 1];
  };
  return (at) => {
    const open = before(inside, at, false);
    const closed = before(around, at, true);
    return (!!open && open.to > at) || (!!closed && closed.to >= at);
  };
}

/** How many edits the person made, and where the last of them end, each with its number. */
type Edits = { count: number; ends: readonly { at: number; edit: number }[] };

const edits = new PluginKey<Edits>('wikistow-edits');

// The edits reported together are few: typing is reported within moments.
const ENDS_KEPT = 32;

/** Where each edit after the first `since` ends in `state`'s document, and how many there are. */
export function editsSince(state: EditorState, since: number): { count: number; ends: number[] } {
  const { count, ends } = edits.getState(state) ?? { count: 0, ends: [] };
  return { count, ends: ends.filter(({ edit }) => edit > since).map(({ at }) => at) };
}

/** How many changes the person made in `state`, not the session. */
export const editsIn = (state: EditorState) => edits.getState(state)?.count ?? 0;

/** `edited` runs after each change the person made, not the session. */
export const reportEdits = (edited: () => void) =>
  $prose(() => {
    let seen = 0;
    return new Plugin<Edits>({
      key: edits,
      state: {
        init: () => ({ count: 0, ends: [] }),
        // Changes plugins add to one the session made aren't the person's either.
        apply: (tr, { count, ends }) => {
          if (!tr.docChanged) return { count, ends };
          const made: Transaction = tr.getMeta('appendedTransaction') ?? tr;
          const kept = ends.map(({ at, edit }) => ({ at: tr.mapping.map(at, -1), edit }));
          if (made.getMeta(EXTERNAL)) return { count, ends: kept };
          const edit = count + 1;
          const own = changedRanges([tr]).map(({ to }) => ({ at: to, edit }));
          return { count: edit, ends: [...kept, ...own].slice(-ENDS_KEPT) };
        },
      },
      view: () => ({
        update(view) {
          const count = edits.getState(view.state)?.count ?? 0;
          if (count === seen) return;
          seen = count;
          edited();
        },
      }),
    });
  });

/**
 * `markdown` as the editor's content, open at both ends so a paragraph's
 * text joins the one it lands in. With `whole`, anything but a single
 * paragraph is closed instead: its blocks go in whole, splitting the text
 * they land in.
 */
export function sliceOf(ctx: Ctx, markdown: string, whole = false): Slice | null {
  try {
    const doc = ctx.get(parserCtx)(withLf(markdown));
    const paragraph = doc.childCount === 1 && doc.firstChild?.type.name === 'paragraph';
    return whole && !paragraph ? new Slice(doc.content, 0, 0) : Slice.maxOpen(doc.content);
  } catch {
    return null;
  }
}

// `spec`, as a node's `toDOM` gives it, marked as this tab's (`COPIED`) if
// written with attributes: pasted HTML keeps its data attributes only so
// marked (`unstyled`).
function copied(spec: DOMOutputSpec): DOMOutputSpec {
  if (!Array.isArray(spec)) return spec;
  const [tag, attrs, ...rest] = spec;
  const written = typeof attrs === 'object' && attrs !== null && !Array.isArray(attrs);
  return written && !(attrs instanceof globalThis.Node)
    ? [tag, { ...attrs, ...COPIED }, ...rest]
    : spec;
}

// HTML copied, each node marked as this tab's (`copied`), each link's
// title as `title` for other apps, and each link with its `id`
// (`data-link`), not shown otherwise: ProseMirror writes a
// link that a mark starts or ends inside as an `<a>` each side of the
// mark's edge, which are then pasted as one (`pastedLinks`). The id carries
// this tab's own token, so HTML from anywhere else, or another tab, can't
// claim one.
function copying(schema: Schema): DOMSerializer {
  const { nodes, marks } = DOMSerializer.fromSchema(schema);
  const marked = Object.fromEntries(
    Object.entries(nodes).map(([name, toDOM]) => [name, (node: Node) => copied(toDOM(node))]),
  );
  const { link } = marks;
  if (!link) return new DOMSerializer(marked, marks);
  return new DOMSerializer(marked, {
    ...marks,
    link: (mark, inline) => {
      const [tag, attrs] = link(mark, inline) as [string, Record<string, unknown>];
      const { id, title } = mark.attrs;
      const titled = { ...attrs, 'data-title': undefined, title };
      return [tag, id === null ? titled : { ...titled, 'data-link': copiedLinkId(id) }];
    },
  });
}

// Whether a drop copies what's dragged in the page rather than moving it:
// with Ctrl held, or Alt on a Mac. ProseMirror decides so too, as it's
// given this (`dragCopies`).
const MAC = typeof navigator !== 'undefined' && /Mac|iP(hone|[ao]d)/.test(navigator.platform);
const copies = (event: DragEvent) => (MAC ? event.altKey : event.ctrlKey);

/**
 * Each of `kept`, a place in the document kept for each version of it,
 * moved by `map` into the one `tr` makes from the one before. A change
 * only tried out (`markdownPaste`) makes a version of its own, never
 * shown, so it moves nothing in the one that is.
 */
function mapKept<T>(kept: Set<WeakMap<Node, T>>, tr: Transaction, map: (place: T) => T) {
  for (const versions of kept) {
    const place = versions.get(tr.before);
    if (place !== undefined) versions.set(tr.doc, tr.docChanged ? map(place) : place);
  }
}

// `slice` dropped near `at`, where ProseMirror would drop it (`dropPoint`),
// and selected, as ProseMirror's own drop does.
function dropIn(tr: Transaction, at: number, slice: Slice): Transaction {
  const from = dropPoint(tr.doc, at, slice) ?? at;
  tr.replaceRange(from, from, slice);
  return tr.setSelection(
    TextSelection.between(tr.doc.resolve(from), tr.doc.resolve(tr.mapping.map(from))),
  );
}

/** Whether `$at` is in code, where text pasted is only its text, never Markdown. */
const inCode = ($at: ResolvedPos) => !!$at.parent.type.spec.code;

/** `text` as ProseMirror pastes or drops it in code. */
const codeSlice = (doc: Node, text: string) =>
  new Slice(Fragment.from(doc.type.schema.text(text.replace(/\r\n?/g, '\n'))), 0, 0);

type HeldRange = { from: number; to: number };

/**
 * Where files upload to: in place of `ranges`, what a selection covered,
 * one for each table cell selected; or, with nothing selected, at the one
 * empty range's start. Text typed at either end of a range stays outside
 * it, and text typed at an empty one goes after the files. From outside
 * (`EXTERNAL`), a range of text and an empty one map as the person's
 * selection does (`mapHeld`), so the files go where the cursor is. Any change
 * inside one, even to the same text, leaves them `touched`. The
 * selection is kept too, twice: as the editor maps it (`mine`), which
 * says whether the person has left it, and, for a selection other than of
 * text (`text`), a node or table cells, as it was made (`bookmark`), which
 * says what it was.
 */
type Held = {
  ranges: readonly HeldRange[];
  touched: boolean;
  mine?: Selection | undefined;
  bookmark?: SelectionBookmark | undefined;
  text: boolean;
};

function mapSpan({ from, to }: HeldRange, map: StepMap): HeldRange {
  if (from === to) {
    const at = map.map(from, -1);
    return { from: at, to: at };
  }
  const [start, end] = [map.map(from, 1), map.map(to, -1)];
  // Replaced over both ends at once, it's where the replacement starts.
  return start <= end ? { from: start, to: end } : { from: end, to: end };
}

// Whether `map` changes anything inside `span`: text put in at its ends doesn't.
function changesIn({ from, to }: HeldRange, map: StepMap): boolean {
  let changed = false;
  map.forEach((start, end) => {
    if (start < to && end > from) changed = true;
  });
  return changed;
}

/**
 * The range `from` to `to` through `map`, a step of a change from outside,
 * keeping to the text it covered. Text put in, or put in place of some,
 * inside it, which the person's next keystroke would replace, leaves a
 * place at its start instead: which text is whose can't be told for
 * certain there, as `ia and Alic` put in `Alice` when `Alice now` became
 * `Alicia and Alice now`. Text put in at either end stays outside it, and
 * that end is `touched`: `keptText` keeps it only at a word end, so `a`
 * after `Ann`, when it became `Anna`, leaves a place too. Text only taken
 * out leaves the rest. Once a place, it maps as the person's cursor does.
 */
function inward(from: number, to: number, map: StepMap): Inward {
  if (from >= to) {
    const at = map.map(from, 1);
    return { from: at, to: at, touched: [false, false] };
  }
  let [start, end]: (number | null)[] = [null, null];
  let [inside, atStart, atEnd] = [false, false, false];
  map.forEach((oldStart, oldEnd, newStart, newEnd) => {
    if (start === null && oldStart <= from && from <= oldEnd) start = newEnd;
    if (end === null && oldStart <= to && to <= oldEnd) end = newStart;
    if (newEnd === newStart) return;
    inside ||= oldStart < to && oldEnd > from;
    atStart ||= oldEnd === from;
    atEnd ||= oldStart === to;
  });
  const [mapped, mappedEnd] = [start ?? map.map(from, 1), end ?? map.map(to, -1)];
  if (inside || mapped >= mappedEnd) {
    const at = Math.min(mapped, mappedEnd);
    return { from: at, to: at, touched: [false, false] };
  }
  return { from: mapped, to: mappedEnd, touched: [atStart, atEnd] };
}

type Inward = { from: number; to: number; touched: readonly [start: boolean, end: boolean] };

/**
 * `at` in `doc`, or once its textblock has gone, the nearest place in text,
 * after it first (`textNear`): never a block such as a rule, which what's
 * typed or pasted next would replace (#1067). Null if `doc` has no text.
 */
function textNear(doc: Node, at: number): number | null {
  const $at = doc.resolve(at);
  if ($at.parent.inlineContent) return at;
  return (Selection.findFrom($at, 1, true) ?? Selection.findFrom($at, -1, true))?.head ?? null;
}

/**
 * A place between blocks while the page has no text (#1116): a gap cursor
 * that, mapped through any change, the person's or another's, or given
 * back by undo, is a place in the nearest text once there is some
 * (`placeAt`), never a block selected, as ProseMirror's own gap cursor
 * falls back to (`Selection.near`) once it can't be where it was: a rule,
 * which what's typed or pasted next would replace.
 */
class TextlessPlace extends GapCursor {
  override map(doc: Node, mapping: Mappable): Selection {
    return placeAt(doc, mapping.map(this.head));
  }

  override getBookmark(): SelectionBookmark {
    return new PlaceBookmark(this.head);
  }

  // What's pasted or put in at it, as any selection takes it, but leaving
  // a place after it, never what it ends with selected, as a rule pasted.
  override replace(tr: Transaction, content?: Slice): void {
    super.replace(tr, content);
    offBlock(tr);
  }

  override replaceWith(tr: Transaction, node: Node): void {
    super.replaceWith(tr, node);
    offBlock(tr);
  }
}

// `tr`'s selection, after what went in at a `TextlessPlace`: a place at its
// end (`placeAt`) if it's a block selected, where ProseMirror leaves one
// (`Selection.near`), which the next keystroke would replace.
function offBlock(tr: Transaction) {
  const { selection } = tr;
  if (!(selection instanceof NodeSelection) || selection.node.isInline) return;
  let end = selection.to;
  tr.mapping.maps.at(-1)?.forEach((_from, _to, _newFrom, newTo) => (end = newTo));
  tr.setSelection(placeAt(tr.doc, end));
}

/**
 * Where a `TextlessPlace` was, kept for undo or a paste waiting to go in:
 * mapped as a cursor's bookmark is, and made again in text, or with no
 * text on the page, between blocks (`placeAt`), never on a block, where a
 * gap cursor's own falls back to (`Selection.near`).
 */
class PlaceBookmark implements SelectionBookmark {
  readonly at: number;

  constructor(at: number) {
    this.at = at;
  }

  map(mapping: Mappable): SelectionBookmark {
    return new PlaceBookmark(mapping.map(this.at));
  }

  resolve(doc: Node): Selection {
    return placeAt(doc, Math.min(this.at, doc.content.size));
  }
}

/** A cursor at `at`, or in the nearest text (`textNear`); with none on the page, between blocks (`TextlessPlace`). */
export function placeAt(doc: Node, at: number): Selection {
  const near = textNear(doc, at);
  return near === null ? new TextlessPlace(doc.resolve(at)) : TextSelection.create(doc, near);
}

/**
 * `selection`, of text, through `tr`, a change from outside, kept to the
 * text it covered (`inward`): what's left of it, its ends moved in to the
 * nearest text; or once none is left, or another put text in it, or at
 * an end that then isn't a word end (`wordEndIn`, #1067), a cursor at its
 * start, in the nearest text if that's between blocks (`textNear`). A
 * cursor maps as the editor maps it, but in text too. With no text left on
 * the page, a place between blocks (`TextlessPlace`), never a block
 * selected, as a rule, which what's typed next would replace; and it goes
 * back into text once there is some, as any cursor does (#1116). A
 * selection of text with no text left in it, as one across a rule whose
 * text all went, is a place at its start too, never the rule (#1223). The
 * whole page (`AllSelection`) stays so while another only took out of it;
 * once they put something in, it's the text it held, kept as a selection
 * of text is, so a paste or the next keystroke leaves what they put in
 * (#1222). Null if it isn't a selection of text, or where it was is no
 * longer in text, which then maps as the editor maps any.
 */
function keptText(selection: Selection, tr: Transaction, step = 0): Selection | null {
  if (!keepable(selection) && !isPlace(selection)) return null;
  const places = placesOf(tr);
  const { maps } = places?.mapping ?? tr.mapping;
  let [from, to] = [selection.from, selection.to];
  if (selection instanceof AllSelection) {
    if (!maps.slice(step).some(putsIn)) return new AllSelection(tr.doc);
    [from, to] = textSpan(tr.docs[step] ?? tr.doc);
  }
  // What it covered, as text: the whole page's, its first text to its last.
  const was = [from, to] as const;
  let wanted: number[] | null = null;
  // Where a copy of it counts (`copyCounts`).
  let ends: readonly [boolean, boolean] = [false, false];
  // Whether another put text at its start, or its end (`inward`).
  let [atStart, atEnd] = [false, false];
  const known = numbering();
  for (let k = step; k < maps.length; k++) {
    // In a textblock split, its text found more than once: which is the
    // person's can't be told for certain, so a place at its start.
    if (k === places?.step && from < to) {
      const was = (tr.docs[k] ?? tr.doc).resolve(from);
      const inSplit = places.split.some(([lo, hi]) => lo < was.end() && hi > was.start());
      const one = was.parent.isTextblock && was.end() >= to;
      // Across blocks, with a split edit in it: which of a split block's
      // text it still holds can't be told by one block's text.
      if (!one && places.split.some(([lo, hi]) => lo < to && hi > from)) to = from;
      else if (inSplit && one) {
        const at = from - was.start();
        const end = wordEnds(was.parent);
        ends = [end(at), end(to - was.start())];
        wanted = unitsIn(was.parent, at, to - was.start(), known);
        const all = unitsIn(was.parent, 0, was.parent.content.size, known);
        if (onlyAt(all, wanted, copyCounts(end, wanted.length, ends)) !== at) to = from;
      }
    }
    const map = maps[k];
    if (!map) continue;
    const through = inward(from, to, map);
    [from, to] = [through.from, through.to];
    [atStart, atEnd] = [atStart || through.touched[0], atEnd || through.touched[1]];
  }
  const { doc } = tr;
  // At an end another put text at, still a word end: else their text and
  // the person's are one word, of which which part is whose can't be told.
  const joined = (touched: boolean, at: number) => touched && !wordEndIn(doc.resolve(at));
  if (from < to && (joined(atStart, from) || joined(atEnd, to))) to = from;
  // Kept whole in a textblock another put more copies of it in: which is
  // the person's can't be told for certain, as `API and ` put in after
  // `Review ` when a selected `API` became `API and API` (#1164).
  if (!wanted && from < to && copiedIn(was, tr.docs[step] ?? tr.doc, doc, [from, to], known))
    to = from;
  // And found once after, in the textblock it's in now, just where it is.
  if (wanted && from < to) {
    const $now = doc.resolve(from);
    const block = $now.parent;
    const all = block.isTextblock ? unitsIn(block, 0, block.content.size, known) : [];
    // Whole: an end another cut short leaves the rest to them.
    const counts = copyCounts(wordEnds(block), wanted.length, ends);
    if (to - from !== wanted.length || onlyAt(all, wanted, counts) !== from - $now.start())
      to = from;
  }
  // A node selected, still there whole, or a place before it.
  if (selection instanceof NodeSelection) {
    const node = from < to ? doc.nodeAt(from) : null;
    if (node && node.isInline && from + node.nodeSize === to)
      return NodeSelection.create(doc, from);
    to = from;
  }
  const [$from, $to] = [doc.resolve(from), doc.resolve(to)];
  // A place: there, or the nearest in text, after it first, never a block such as a rule.
  if (from === to) return placeAt(doc, from);
  // With nothing inline left in it, as across a rule whose text all went,
  // or only the end of a paragraph cut short: a place at its start, never
  // the rule selected (#1223).
  if (!inlineIn(doc, from, to)) return placeAt(doc, from);
  const kept =
    selection.anchor < selection.head
      ? TextSelection.between($from, $to)
      : TextSelection.between($to, $from);
  const whole = kept instanceof TextSelection && !kept.empty && kept.from >= from && kept.to <= to;
  // The whole page once another put something in: never all of it again,
  // which would take what they put in (#1222).
  if (!whole) return selection instanceof AllSelection ? placeAt(doc, from) : null;
  return kept;
}

/** Whether `doc` has text, or an inline node, between `from` and `to`. */
function inlineIn(doc: Node, from: number, to: number): boolean {
  let found = false;
  doc.nodesBetween(from, to, (node, pos) => {
    if (found) return false;
    if (node.isInline) found = pos < to && pos + node.nodeSize > from;
    return !found && !node.isInline;
  });
  return found;
}

/**
 * Whether `map` puts anything in, not only takes out. A whole page selected
 * stays so only through changes none of whose steps put anything in
 * (#1222); one edit over two paragraphs, a letter taken from each, puts
 * their text between back in, so it then keeps to the text, as through any
 * other change: never over what another put in, though it may be less than
 * the whole page.
 */
function putsIn(map: StepMap): boolean {
  let put = false;
  map.forEach((_from, _to, start, end) => (put ||= end > start));
  return put;
}

/** From `doc`'s first place in text to its last; with no text, all of it. */
function textSpan(doc: Node): [number, number] {
  const first = Selection.findFrom(doc.resolve(0), 1, true);
  const last = Selection.findFrom(doc.resolve(doc.content.size), -1, true);
  return first && last ? [first.from, last.to] : [0, doc.content.size];
}

/**
 * Whether a selection from `start` to `stop`, in one textblock of `before`,
 * kept whole from `from` to `to` in one of `after`, has more copies there
 * than before, each counted at word ends where its own ends are
 * (`copyCounts`): text another put in held one.
 */
function copiedIn(
  [start, stop]: readonly [number, number],
  before: Node,
  after: Node,
  [from, to]: readonly [number, number],
  known: Numbering,
): boolean {
  const [was, $now] = [before.resolve(start), after.resolve(from)];
  const [old, block] = [was.parent, $now.parent];
  if (old === block || !old.isTextblock || !block.isTextblock) return false;
  if (was.end() < stop || $now.end() < to) return false;
  const [at, end] = [start - was.start(), wordEnds(old)];
  const mine = unitsIn(old, at, stop - was.start(), known);
  const kept = unitsIn(block, from - $now.start(), to - $now.start(), known);
  if (kept.length !== mine.length || kept.some((unit, i) => unit !== mine[i])) return false;
  const ends = [end(at), end(stop - was.start())] as const;
  const had = copiesIn(
    unitsIn(old, 0, old.content.size, known),
    mine,
    copyCounts(end, mine.length, ends),
  );
  const now = unitsIn(block, 0, block.content.size, known);
  return copiesIn(now, mine, copyCounts(wordEnds(block), mine.length, ends), had + 1) > had;
}

/**
 * Whether a copy of a selection, `length` long, at a place in a block
 * whose word ends `end` says (`wordEnds`), counts as one that could be the
 * person's: at a word end at each end where theirs is (#1067). So `Ann` in
 * `Anna` isn't one of `Ann`, but `nn` there is one of `nn`.
 */
const copyCounts =
  (end: (at: number) => boolean, length: number, [atStart, atEnd]: readonly [boolean, boolean]) =>
  (at: number) =>
    (!atStart || end(at)) && (!atEnd || end(at + length));

/**
 * `selection` through `tr`, a change from outside (`EXTERNAL`): as the
 * editor maps any, but a selection of text keeps to the text it covered
 * (`keptText`), so the person's next keystroke can't replace what someone
 * else put at either end of it (#1056).
 */
export function mapFromOutside(selection: Selection, tr: Transaction, step = 0): Selection {
  return keptText(selection, tr, step) ?? selection.map(tr.doc, placesThrough(tr).slice(step));
}

/**
 * Whether `a` and `b` are the same, whatever ids their links were given,
 * in one pass over what differs: a node both share is the same at once.
 * As `unnumbered` on each would say, without a step for every link.
 */
export function sameButIds(a: Node, b: Node): boolean {
  if (a === b) return true;
  if (a.text !== b.text || a.childCount !== b.childCount) return false;
  // Their marks are compared below, a link's without its id.
  if (!a.hasMarkup(b.type, b.attrs, a.marks) || a.marks.length !== b.marks.length) return false;
  const bare = (mark: Mark) =>
    mark.type.name === 'link' ? mark.type.create({ ...mark.attrs, id: null }) : mark;
  for (const [i, mark] of a.marks.entries()) {
    const other = b.marks[i];
    if (!other || !bare(mark).eq(bare(other))) return false;
  }
  for (let i = 0; i < a.childCount; i++) if (!sameButIds(a.child(i), b.child(i))) return false;
  return true;
}

/**
 * The numbers `unitsIn` gives what it reads, kept across its calls: each
 * mark, a link's without its id, and each inline leaf, by its type and the
 * values of its attributes, looked up one by one (`Branch`), never written
 * out or compared with each mark already met, so a long link's URL isn't
 * copied once a run of text it marks, nor a page of links each compared
 * with all the others (#1164); and each mark set, and each leaf with its
 * marks, by a key made of those numbers (`keys`).
 */
type Numbering = { keys: Map<string, number>; kinds: Branch; count: number };

/** Where an attribute's value leads, to the next one's, and once none is left, a number (`id`). */
type Branch = { next: Map<unknown, Branch>; id?: number };

const numbering = (): Numbering => ({ keys: new Map(), kinds: { next: new Map() }, count: 0 });

/**
 * The number of a node or mark of `type` with `attrs`, a link's `id` left
 * out (`bare`): an attribute's value is its own key, a string's hash kept
 * by the engine, or, if an object, its JSON.
 */
function kindOf(known: Numbering, type: object, attrs: Attrs, bare = false): number {
  const step = (branch: Branch, key: unknown): Branch => {
    const next: Branch = branch.next.get(key) ?? { next: new Map() };
    branch.next.set(key, next);
    return next;
  };
  let branch = step(known.kinds, type);
  for (const [name, value] of Object.entries(attrs)) {
    const kept = bare && name === 'id' ? null : value;
    branch = step(branch, typeof kept === 'object' && kept !== null ? JSON.stringify(kept) : kept);
  }
  branch.id ??= known.count++;
  return branch.id;
}

/**
 * `block`'s inline content from `from` to `to`, one number a place: a code
 * unit with its marks, a link's without its id, which each reading gives
 * anew, or an inline leaf; each mark set and leaf numbered in `known`.
 */
function unitsIn(block: Node, from: number, to: number, known: Numbering): number[] {
  const units: number[] = [];
  const idOf = (key: string) => {
    if (!known.keys.has(key)) known.keys.set(key, known.keys.size);
    return known.keys.get(key) ?? 0;
  };
  const markOf = (mark: Mark) => kindOf(known, mark.type, mark.attrs, mark.type.name === 'link');
  const marksOf = (node: Node) => node.marks.map(markOf).join(',');
  block.forEach((child, offset) => {
    const end = offset + child.nodeSize;
    if (end <= from || offset >= to) return;
    if (!child.isText) {
      units.push(-1 - idOf(`leaf:${kindOf(known, child.type, child.attrs)}:${marksOf(child)}`));
      return;
    }
    const [marks, text] = [idOf(`marks:${marksOf(child)}`), child.text ?? ''];
    for (let p = Math.max(from, offset); p < Math.min(to, end); p++)
      units.push(marks * 0x10000 + text.charCodeAt(p - offset));
  });
  return units;
}

/**
 * Where `wanted` is found in `units`, if just once, counting only where
 * `counts` says; else -1.
 */
export function onlyAt(
  units: readonly number[],
  wanted: readonly number[],
  counts: (at: number) => boolean = () => true,
): number {
  let found = -1;
  const copies = copiesIn(units, wanted, counts, 2, (at) => (found = at));
  return copies === 1 ? found : -1;
}

/**
 * How many times `wanted` is found in `units`, counting only where `counts`
 * says, up to `most`, each given to `each` (Knuth–Morris–Pratt, so each
 * unit is looked at a few times at most).
 */
function copiesIn(
  units: readonly number[],
  wanted: readonly number[],
  counts: (at: number) => boolean,
  most = Infinity,
  each: (at: number) => void = () => {},
): number {
  if (wanted.length === 0) return 0;
  const back = new Int32Array(wanted.length);
  for (let k = 1, length = 0; k < wanted.length;) {
    if (wanted[k] === wanted[length]) back[k++] = ++length;
    else if (length > 0) length = back[length - 1] ?? 0;
    else back[k++] = 0;
  }
  let found = 0;
  for (let k = 0, length = 0; k < units.length && found < most;) {
    if (units[k] === wanted[length]) {
      [k, length] = [k + 1, length + 1];
      if (length < wanted.length) continue;
      if (counts(k - length)) {
        found++;
        each(k - length);
      }
      length = back[length - 1] ?? 0;
    } else if (length > 0) length = back[length - 1] ?? 0;
    else k++;
  }
  return found;
}

/** `selection` through `tr`, as the editor maps the person's: from outside, by `mapFromOutside`. */
const mapSelection = (selection: Selection, tr: Transaction) =>
  tr.getMeta(EXTERNAL) ? mapFromOutside(selection, tr) : selection.map(tr.doc, tr.mapping);

/**
 * A selection text pasted is being checked for (`checkedPaste`): a place
 * (`place`), a cursor in text or between blocks, mapped through each
 * change as the person's cursor is (`mapPlace`), so the two stay together;
 * else as made (`bookmark`), and while it's one of text, as the person's
 * maps (`text`), which keeps it to the text it covered, the bookmark made
 * again from it. One made of text keeps where it starts too (`at`), mapped
 * as a place: once no text is left on the page, it's a place there, as a
 * selection of text whose text all went is, never the bookmark, which
 * would then select a rule (#1181).
 */
type Pending =
  | { place: Selection; bookmark?: undefined; text?: undefined; at?: undefined }
  | {
      place?: undefined;
      bookmark: SelectionBookmark;
      text?: Selection | undefined;
      at?: number | undefined;
    };

/**
 * A place, `at`, through `tr`, any change: as a cursor maps, after what's
 * put in there (`placesThrough`), then at once in the nearest text, or with
 * none on the page, between blocks (`placeAt`), as `keptText` keeps the
 * person's from outside. Never a bookmark resolved later, which with no text
 * on the page is a block selected, as a rule, and the paste would replace
 * it, or which, once text came back and changed, finds other text than the
 * person's cursor went into (#1181).
 */
const mapPlace = (at: number, tr: Transaction) => placeAt(tr.doc, placesThrough(tr).map(at, 1));

/** Whether `selection` is a place, a cursor in text or one between blocks with no text left (`keptText`). */
const isPlace = (selection: Selection) =>
  (selection instanceof TextSelection && selection.empty) || selection instanceof GapCursor;

/** Whether `selection` keeps to what it covers from outside (`keptText`): of text, an inline node, or the whole page. */
const keepable = (selection: Selection) =>
  (selection instanceof TextSelection && !selection.empty) ||
  (selection instanceof NodeSelection && selection.node.isInline) ||
  selection instanceof AllSelection;

function mapPending({ place, bookmark, text, at }: Pending, tr: Transaction): Pending {
  if (place) return { place: mapPlace(place.head, tr) };
  const outside = !!tr.getMeta(EXTERNAL);
  const kept = text && (outside ? keptText(text, tr) : text.map(tr.doc, tr.mapping));
  // Kept, or from outside, a place where it was; else as the bookmark maps.
  if (kept && keepable(kept)) return { bookmark: kept.getBookmark(), text: kept, at: kept.from };
  if (kept && outside) return { place: kept };
  // From outside, a place if the person's selection becomes one there, as
  // `mapFromOutside` maps it when its ends leave text, so the two stay together.
  const near = outside && text && !kept ? text.map(tr.doc, placesThrough(tr)) : null;
  if (near && isPlace(near)) return { place: near };
  const start = at === undefined ? undefined : placesThrough(tr).map(at, 1);
  // Of text, with none left on the page, as after its text went by undo: where it started.
  if (start !== undefined && textNear(tr.doc, 0) === null) return { place: placeAt(tr.doc, start) };
  return { bookmark: bookmark.map(placesThrough(tr)), at: start };
}

/**
 * Each of `pending`, a long paste waiting at the place the person was,
 * `was`, moved to the place undo or redo gives back, `tr`, while the page
 * has no text (#1181): between blocks, the place the person's undo gives
 * back, recorded before another's changes, needn't be where the paste's
 * was mapped to, on the other side of a rule, say. With text, as on
 * main, the paste stays where it was pasted.
 */
function followUndo(pending: Set<WeakMap<Node, Pending>>, tr: Transaction, was: Selection) {
  if (!isHistoryTransaction(tr) || !isPlace(tr.selection) || textNear(tr.doc, 0) !== null) return;
  for (const versions of pending) {
    const before = versions.get(tr.before);
    if (before?.place?.eq(was) && versions.has(tr.doc))
      versions.set(tr.doc, { place: tr.selection });
  }
}

/** A selection to put what's pasted in place of, made again from `pending`. */
const pendingIn = (doc: Node, { place, bookmark, text }: Pending) =>
  place ?? text ?? bookmark.resolve(doc);

function mapHeld(held: Held, tr: Transaction): Held {
  let { ranges, touched } = held;
  const outside = !!tr.getMeta(EXTERNAL);
  const [was] = ranges;
  for (const map of placesThrough(tr).maps) {
    touched ||= ranges.some((range) => changesIn(range, map));
    ranges = ranges.map((range) => {
      // From outside, a place maps as the person's cursor there does.
      if (!outside || range.from !== range.to) return mapSpan(range, map);
      const at = map.map(range.from, 1);
      return { from: at, to: at };
    });
  }
  // A place whose textblock went, in the nearest text, as the person's
  // cursor goes (`keptText`, #1067), so the files go where it is.
  if (outside)
    ranges = ranges.map((range) => {
      const at = range.from === range.to ? textNear(tr.doc, range.from) : null;
      return at === null ? range : { from: at, to: at };
    });
  // And a selection of text, or an inline node, as the person's does
  // (`keptText`), so the files and the cursor stay together.
  const one = was && was.from < was.to && held.ranges.length === 1 ? was : null;
  const node = one && !held.text ? tr.before.nodeAt(one.from) : null;
  const before =
    one && held.text
      ? TextSelection.create(tr.before, one.from, one.to)
      : one && node?.isInline && one.from + node.nodeSize === one.to
        ? NodeSelection.create(tr.before, one.from)
        : null;
  const kept = outside && before && keptText(before, tr);
  if (kept) ranges = [{ from: kept.from, to: kept.to }];
  return {
    ranges,
    touched,
    // As the editor maps the person's selection, to tell if they left it.
    mine: held.mine && mapSelection(held.mine, tr),
    bookmark: held.bookmark?.map(placesThrough(tr)),
    text: held.text,
  };
}

/** What `selection` covers, a range for each table cell. */
const spansOf = (selection: Selection): HeldRange[] =>
  selection.ranges.map(({ $from, $to }) => ({ from: $from.pos, to: $to.pos }));

/** What `selection` covers in `doc`, a slice for each table cell. */
const slicesOf = (doc: Node, ranges: readonly HeldRange[]) =>
  ranges.map(({ from, to }) => doc.slice(from, to));

/** Whether `ranges` of `doc` hold just what `was` does, whatever ids links in it were given (`sameButIds`). */
function holdsStill(doc: Node, ranges: readonly HeldRange[], was: readonly Slice[]): boolean {
  if (ranges.length !== was.length) return false;
  const whole = (content: Fragment) => doc.type.create(null, content);
  return slicesOf(doc, ranges).every((now, i) => {
    const then = was[i];
    return (
      !!then &&
      now.openStart === then.openStart &&
      now.openEnd === then.openEnd &&
      sameButIds(whole(now.content), whole(then.content))
    );
  });
}

/**
 * The selection `held` was made of, again in `doc`: as text, or as the
 * selection it was (`bookmark`) if that still covers the same ranges.
 */
function reselect(doc: Node, held: Held): Selection | null {
  const [first] = held.ranges;
  if (held.text) return first ? TextSelection.create(doc, first.from, first.to) : null;
  const again = held.bookmark?.resolve(doc);
  if (!again) return null;
  const spans = spansOf(again);
  const same = (span: HeldRange, i: number) =>
    span.from === held.ranges[i]?.from && span.to === held.ranges[i]?.to;
  return spans.length === held.ranges.length && spans.every(same) ? again : null;
}

/** Upload `files` and put them in at the cursor, in place of any selection, as pasted ones go. */
export type Upload = (files: File[]) => void;

/** Put Markdown in at the cursor, in place of any selection, as a plugin's `insert` does. */
export type Insert = (markdown: string) => void;

/** `Hold`, as pastes and files ask it, with `keeps` asked of places in the document. */
export type PasteHold = Pick<Hold, 'refuses' | 'lost'> & {
  keeps(from: number, to: number): boolean;
  /** Given, once the editor's made, what says where in a document text being checked and files uploading are to go. */
  waiting(places: (doc: Node) => number[]): void;
};

/**
 * Files pasted or dropped go to `onFiles`, and their Markdown in where they
 * landed once they're uploaded, moved along with edits made meanwhile; so
 * do files chosen elsewhere, at the cursor, by the `Upload` given to
 * `uploads` once the editor's made (null as it goes). A paste with text
 * as well is text, unless the text is only their names
 * (`pastedFiles`). Text pasted alone is read as Markdown, as the visual
 * editor reads a page, unless it holds what the editor would change, or
 * would write otherwise where it lands, as `writer` finds, reading again
 * only the blocks it changes and those beside them, even on a page not
 * yet read back: then it goes in as the plain text it is. Text that may be
 * slow to read is checked as a page is, in the check's worker, and goes in
 * once it's read (`checkedPaste`, `checkedDrop`). Rich text pasted
 * goes through the editor's schema, without its styles (`unstyled`), which
 * keeps only what a page can hold; HTML that gives nothing, as when it
 * can't be read, pasted or dropped, goes in as its text. A copy or drag
 * another of this browser's WikiStow tabs marked as Markdown
 * (`fromAnotherTab`), pasted or dropped, is read as that Markdown instead, as this tab keeps the data attributes,
 * which say what's an image or footnote, only of HTML it copied itself
 * (`unstyled`); where that Markdown can't go in, it's read as it would be
 * unmarked, as its HTML. A footnote pasted under a label the page has
 * already is given a free one (`freshFootnotes`). A plugin's Markdown goes
 * in at the cursor by the `Insert` given to `inserts`, as pasted Markdown
 * does, but with its blocks whole. Each check under way goes to `working`,
 * as it starts, to settle once what it checked has gone in or not. What
 * can't go in once it's checked, as the editor has gone or takes no edit,
 * goes to the page (`hold`, #1308).
 */
export const pasting = (
  onFiles: () => EditorSurfaceProps['onFiles'],
  writer: () => Writer | null,
  uploads?: (upload: Upload | null) => void,
  inserts?: (insert: Insert, live: boolean) => void,
  working?: () => EditorSurfaceProps['onWork'],
  hold?: PasteHold,
) =>
  $prose((ctx) => {
    // Where text dropped being checked goes (`checkedDrop`), where files
    // uploading go (`Held`), and the selections text pasted being checked
    // goes in place of (`checkedPaste`), each kept for every document it's
    // in (`mapKept`).
    const spots = new Set<WeakMap<Node, number>>();
    const held = new Set<WeakMap<Node, Held>>();
    const selections = new Set<WeakMap<Node, Pending>>();
    let destroyed = false;
    hold?.waiting((doc) => [
      ...[...spots].flatMap((spot) => spot.get(doc) ?? []),
      ...[...held].flatMap((spot) => spot.get(doc)?.ranges.map(({ from }) => from) ?? []),
      ...[...selections].flatMap((spot) => spot.get(doc)?.place?.head ?? []),
    ]);
    // The last drop: ProseMirror takes in what it brings before it decides
    // whether it's a move, which `copies` then says as it will.
    let dropped: DragEvent | null = null;
    // The Markdown the copy being written has as its text, if it has.
    let copiedMarkdown: string | null = null;

    // Whether text the editor is still to be given has all of `ranges` too, first to last.
    const keptIn = (ranges: readonly HeldRange[]) =>
      hold?.keeps(
        Math.min(...ranges.map(({ from }) => from)),
        Math.max(...ranges.map(({ to }) => to)),
      ) ?? true;

    // Whether `view` takes no edit any more: it has gone, or can't show the page's text.
    const refuses = (view: EditorView) =>
      destroyed || !view.dom.isConnected || (hold?.refuses() ?? false);

    // Files uploaded at `from`, or in place of `over`, a selection, once
    // they're placed: what it held goes then, and only if nothing in it,
    // every cell of a table's, has changed. Changed meanwhile, by the
    // person or by someone else in a live session, even typed over with
    // the same text, it stays, and the files go in at its start; refused,
    // nothing goes in, and nothing goes.
    const upload = (view: EditorView, files: File[], from: number, over?: Selection) => {
      const { doc } = view.state;
      const ranges = over ? spansOf(over) : [{ from, to: from }];
      const selected = over ? slicesOf(doc, ranges) : null;
      const kept: Held = {
        ranges,
        touched: false,
        mine: over,
        bookmark: over?.getBookmark(),
        text: over instanceof TextSelection,
      };
      const spot = new WeakMap<Node, Held>([[doc, kept]]);
      held.add(spot);
      const uploading = onFiles()(files, (markdown) => {
        // Over already, or gone, as when the person switched editors:
        // Milkdown destroys its view a moment after it leaves the page.
        if (!held.delete(spot) || destroyed || !view.dom.isConnected) return false;
        const slice = sliceOf(ctx, markdown);
        const { state } = view;
        const range = spot.get(state.doc);
        if (!slice || range === undefined) return false;
        const still =
          selected &&
          !range.touched &&
          holdsStill(state.doc, range.ranges, selected) &&
          keptIn(range.ranges)
            ? reselect(state.doc, range)
            : null;
        // The person still on the selection, though edits beside it or in
        // it, as another's in a live session, moved it, or still where the
        // files go, goes after them, as after any paste; anywhere else, they
        // stay.
        const { selection } = state;
        const start = Math.min(...range.ranges.map((span) => span.from));
        // Collapsed, as by Backspace, it's the person's cursor wherever they
        // type, which the files don't take after them.
        const waiting =
          (selection.empty && selection.from === start) ||
          (!!range.mine && !range.mine.empty && range.mine.eq(selection));
        // One step to undo, of its own: what was selected comes back with it.
        const tr = closeHistory(state.tr);
        let at = start;
        if (still) at = tr.setSelection(still).deleteSelection().selection.from;
        else if (selected) {
          // At the start of what was selected, kept, in its text: not
          // between a table's cells, where they'd make a column.
          const $at = state.doc.resolve(at);
          if (!$at.parent.inlineContent) at = Selection.findFrom($at, 1, true)?.from ?? at;
        }
        const placing = tr.steps.length;
        // In a code block, which holds no link (a mark), only its text: after
        // it, a paragraph of their own (#1055). Anywhere else the files can't
        // go, they go nearby.
        const $at = tr.doc.resolve(at);
        const code = !!$at.parent.type.spec.code;
        const into = code ? $at.after() : at;
        tr.replaceRange(into, into, slice);
        const after = tr.mapping.slice(placing).map(into);
        // In the text the files make: back, after a code block or between
        // blocks, where they're a paragraph of their own and what's after
        // may be a rule (#1116).
        const back = code || !$at.parent.inlineContent;
        tr.setSelection(
          waiting
            ? TextSelection.near(tr.doc.resolve(after), back ? -1 : 1)
            : selection.map(tr.doc, tr.mapping),
        );
        view.dispatch(tr.scrollIntoView());
        // And what's typed next is a step of its own too.
        view.dispatch(closeHistory(view.state.tr));
        return true;
      });
      // Over, every file refused or placed: nothing goes there any more.
      whenUploaded(uploading, () => held.delete(spot));
    };
    // Files in place of the selection, as pasted.
    const uploadHere = (view: EditorView, files: File[]) => {
      const { selection } = view.state;
      upload(view, files, selection.from, selection.empty ? undefined : selection);
    };

    // Text pasted as Markdown, in place of the selection, or dropped at
    // `at`, where ProseMirror would drop it (`dropPoint`), and selected, if
    // the editor keeps it whole (`kept`, as its check found) and the blocks
    // it changes, with those beside them, still write back as they show,
    // read back now whether or not the rest of the page has been.
    const markdownPaste = (
      view: EditorView,
      text: string,
      kept: boolean,
      at?: number,
      whole = false,
    ) => {
      const write = writer();
      if (!write || !kept) return null;
      const slice = sliceOf(ctx, text, whole);
      if (!slice) return null;
      const { doc, tr } = view.state;
      const fresh = freshFootnotes(slice, doc);
      if (at === undefined) tr.replaceSelection(fresh);
      else dropIn(tr, at, fresh);
      return write.check(view.state.apply(tr).doc, doc) ? tr : null;
    };

    // Whether the editor keeps `text` whole, checked on the page's thread.
    const keptHere = (text: string) =>
      fidelityOf(text, { parse: ctx.get(parserCtx), serialize: ctx.get(serializerCtx) }).visual;

    // Whether the editor keeps `text`, which may be slow to read
    // (`BLOCK_TIMED`), whole, checked first as a page is, its reads in the
    // check's worker (`checkFidelity`).
    const keptChecked = (text: string) =>
      checkFidelity(text)
        .then((fidelity) => fidelity.visual)
        .catch(() => false);

    // Text pasted as Markdown that may be slow to read, put where it was
    // pasted once it's checked (`keptChecked`): as Markdown if it can be,
    // else as `html` would be, or as its text; in code, if another's change
    // put its place there meanwhile, only as its text, as `handlePaste` and
    // a plugin's `insert` put it in there (#1238). It goes over a selection
    // only if that still holds just what it did (`holdsStill`, `keptIn`),
    // compared as it goes in: else at its start, and nothing goes (#1308).
    const checkedPaste = (view: EditorView, text: string, html: string, whole = false) => {
      const { selection } = view.state;
      const was = slicesOf(view.state.doc, spansOf(selection));
      // The whole page is kept as its text once another put something in (`keptText`).
      const [from, to] = textSpan(view.state.doc);
      const asText = selection instanceof AllSelection ? [view.state.doc.slice(from, to)] : was;
      const pending: Pending = isPlace(selection)
        ? { place: selection }
        : keepable(selection)
          ? { bookmark: selection.getBookmark(), text: selection, at: selection.from }
          : { bookmark: selection.getBookmark() };
      const held = new WeakMap([[view.state.doc, pending]]);
      selections.add(held);
      const checking = keptChecked(text).then((kept) => {
        selections.delete(held);
        const { doc, tr } = view.state;
        const pending = held.get(doc);
        if (refuses(view)) return hold?.lost(text);
        if (!pending) return;
        const over = pendingIn(doc, pending);
        const spans = spansOf(over);
        const replaces =
          over.empty ||
          ([was, asText].some((then) => holdsStill(doc, spans, then)) && keptIn(spans));
        const start = Math.min(...spans.map(({ from }) => from));
        view.dispatch(tr.setSelection(replaces ? over : placeAt(doc, start)));
        // A block a plugin draws is selected whole once a cursor is in its
        // text (`pluginBlockUnits`): before it, then.
        if ((over.empty || !replaces) && !view.state.selection.empty) {
          const { state } = view;
          const before = state.doc.resolve(state.selection.from);
          view.dispatch(state.tr.setSelection(new TextlessPlace(before)));
        }
        if (inCode(view.state.selection.$from)) return view.pasteText(text);
        const pasted = markdownPaste(view, text, kept, undefined, whole);
        if (pasted) view.dispatch(pasted.scrollIntoView());
        else if (html) view.pasteHTML(html);
        else view.pasteText(text);
      });
      working?.()?.(checking);
    };

    // Markdown another tab dragged that may be slow to read, dropped at
    // `at` once it's checked (`keptChecked`): as Markdown if it can be, else
    // as ProseMirror read its HTML (`slice`); in code by then, only its text,
    // as ProseMirror drops there.
    const checkedDrop = (view: EditorView, text: string, at: number, slice: Slice) => {
      const spot = new WeakMap([[view.state.doc, at]]);
      spots.add(spot);
      const checking = keptChecked(text).then((kept) => {
        spots.delete(spot);
        const { doc, tr } = view.state;
        const where = spot.get(doc);
        if (refuses(view)) return hold?.lost(text);
        if (where === undefined) return;
        const dropped = inCode(doc.resolve(where))
          ? dropIn(tr, where, codeSlice(doc, text))
          : (markdownPaste(view, text, kept, where) ?? dropIn(tr, where, slice));
        view.focus();
        view.dispatch(dropped.scrollIntoView());
      });
      working?.()?.(checking);
    };

    return new Plugin({
      state: {
        init: () => null,
        apply(tr, _value, old) {
          // From outside, after what's put in there, as the person's cursor goes.
          mapKept(spots, tr, (at) => placesThrough(tr).map(at, tr.getMeta(EXTERNAL) ? 1 : -1));
          mapKept(held, tr, (range) => mapHeld(range, tr));
          mapKept(selections, tr, (pending) => mapPending(pending, tr));
          followUndo(selections, tr, old.selection);
          return null;
        },
      },
      props: {
        // HTML that can't be read gives nothing, so its text goes in. Thrown
        // out of here, the browser would paste the HTML itself.
        transformPastedHTML: (html) => {
          try {
            return unstyled(html) ?? '';
          } catch {
            return '';
          }
        },
        clipboardSerializer: copying(ctx.get(schemaCtx)),
        dragCopies: copies,
        handleDOMEvents: {
          drop: (_view, event) => {
            dropped = event;
            return false;
          },
          // Files pasted, before any plugin's `handlePaste`: the table
          // plugin's would empty the cells selected first.
          paste: (view, event) => {
            const files = pastedFiles(event.clipboardData);
            if (!view.editable || files.length === 0) return false;
            event.preventDefault();
            uploadHere(view, files);
            return true;
          },
        },
        // Not a move within the page, whose links and footnotes are its own.
        transformPasted: (slice, view) => {
          const moved = !!view.dragging && !!dropped && !copies(dropped);
          const linked = pastedLinks(slice, moved);
          return moved ? linked : freshFootnotes(linked, view.state.doc);
        },
        handlePaste(view, event, slice) {
          const data = event.clipboardData;
          const text = data?.getData('text/plain') ?? '';
          const html = data?.getData('text/html') ?? '';
          const markdown = !inCode(view.state.selection.$from) && text;
          // Markdown another of this browser's WikiStow tabs copied, whose
          // HTML this one can't vouch for, is read as the Markdown it is;
          // if it can't go in, the HTML is read, as it would be unmarked.
          const plain = !html || (!!markdown && !!data && fromAnotherTab(data));
          if (markdown && plain && markdown.length >= BLOCK_TIMED) {
            checkedPaste(view, markdown, html);
            return true;
          }
          const tr = markdown && plain ? markdownPaste(view, markdown, keptHere(markdown)) : null;
          if (tr) view.dispatch(tr.scrollIntoView());
          if (tr || !html) return tr !== null;
          if (slice.size > 0) return false;
          // HTML that gives nothing, as when it can't be read (`unstyled`), goes in as its text.
          view.pasteText(text);
          return true;
        },
        handleDrop(view, event, slice, moved) {
          const data = event.dataTransfer;
          const files = Array.from(data?.files ?? []);
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
          const pos = at?.pos ?? view.state.selection.from;
          // Markdown another of this browser's WikiStow tabs dragged, read
          // as it is when pasted; if it can't go in, the HTML is read. A
          // drag within the page is ProseMirror's to move or copy.
          const $pos = view.state.doc.resolve(pos);
          const marked = !view.dragging && !!data && fromAnotherTab(data);
          if (files.length === 0 && data && marked && !inCode($pos)) {
            const markdown = data.getData('text/plain');
            if (markdown.length >= BLOCK_TIMED) {
              checkedDrop(view, markdown, pos, slice);
              return true;
            }
            const tr = markdownPaste(view, markdown, keptHere(markdown), pos);
            if (tr) {
              view.focus();
              view.dispatch(tr.scrollIntoView());
              return true;
            }
          }
          // HTML that gives nothing goes in as its text, as when it's pasted.
          const plain = !moved && !!data?.getData('text/html') && slice.size === 0;
          if (files.length === 0 && !plain) return false;
          event.preventDefault();
          if (files.length > 0) upload(view, files, pos);
          else {
            const { doc, tr } = view.state;
            view.dispatch(tr.setSelection(TextSelection.near(doc.resolve(pos))));
            view.pasteText(data?.getData('text/plain') ?? '');
          }
          return true;
        },
        // Copied text is Markdown, as a page writes it; plain text alone is
        // just its text, as is what starts inside a list item, quote or
        // cell, deeper than a block of its own. What's Markdown is noted
        // (`copiedMarkdown`), for the copy to be marked so.
        clipboardTextSerializer(slice) {
          const { content } = slice;
          const plainText = () => content.textBetween(0, content.size, '\n\n');
          copiedMarkdown = null;
          const block = content.childCount === 1 ? content.firstChild : null;
          let plain = block?.isTextblock === true;
          block?.forEach((node) => {
            if (!node.isText || node.marks.length > 0) plain = false;
          });
          if (plain || slice.openStart > 1) return plainText();
          // An atom selected alone, as an image, is in a paragraph of its own.
          const schema = ctx.get(schemaCtx);
          const paragraph = schema.nodes['paragraph'];
          const blocks =
            content.firstChild?.isInline && paragraph
              ? Fragment.from(paragraph.create(null, content))
              : content;
          const doc = schema.topNodeType.createAndFill(undefined, blocks);
          if (!doc) return plainText();
          copiedMarkdown = ctx.get(serializerCtx)(doc);
          return copiedMarkdown;
        },
      },
      view: (view) => {
        // After ProseMirror has written a copy or a drag's data, which
        // clears what was there first, it's marked as Markdown if it is
        // (`markOf`). ProseMirror's own listeners are added before any
        // plugin's view.
        const markData = (data: DataTransfer | null) => {
          const text = copiedMarkdown;
          copiedMarkdown = null;
          if (!data || text === null || data.getData('text/plain') !== text) return;
          const marked = markOf(text);
          if (marked) data.setData(MARKDOWN_MARK, marked);
        };
        const mark = (event: ClipboardEvent) => markData(event.clipboardData);
        const markDrag = (event: DragEvent) => markData(event.dataTransfer);
        view.dom.addEventListener('copy', mark);
        view.dom.addEventListener('cut', mark);
        view.dom.addEventListener('dragstart', markDrag);
        uploads?.((files) => uploadHere(view, files));
        // A plugin's Markdown (`PageHandle.editor`), as a paste of it goes in,
        // but with its blocks whole (`sliceOf`), so a block it inserts after
        // some text stays a block.
        const insert: Insert = (markdown) => {
          if (inCode(view.state.selection.$from)) view.pasteText(markdown);
          else if (markdown.length >= BLOCK_TIMED) checkedPaste(view, markdown, '', true);
          else {
            const tr = markdownPaste(view, markdown, keptHere(markdown), undefined, true);
            if (tr) view.dispatch(tr.scrollIntoView());
            else view.pasteText(markdown);
          }
          view.focus();
        };
        inserts?.(insert, true);
        return {
          destroy() {
            destroyed = true;
            uploads?.(null);
            inserts?.(insert, false);
            view.dom.removeEventListener('copy', mark);
            view.dom.removeEventListener('cut', mark);
            view.dom.removeEventListener('dragstart', markDrag);
          },
        };
      },
    });
  });

// `content` with each link of the page's own in it as `pastedLinks` takes it.
function relinked(content: Fragment, moved: boolean): Fragment {
  const first = content.firstChild;
  const type = first?.type.schema.marks['link'];
  if (!first || !type) return content;
  if (!first.isInline) {
    const nodes: Node[] = [];
    content.forEach((node) => nodes.push(node.copy(relinked(node.content, moved))));
    return Fragment.from(nodes);
  }
  const links = ownLinks(content, 0, type, true)
    // Moved whole, it's as it was; so is an autolink moved, which GFM reads again.
    .filter(({ link, text }) => !moved || (!link.attrs['auto'] && text !== link.attrs['read']))
    .map((span) => ({
      ...span,
      next: type.create(
        span.link.attrs['auto']
          ? { ...span.link.attrs, id: linkId() }
          : { ...span.link.attrs, read: span.text, id: linkId() },
      ),
    }));
  const nodes: Node[] = [];
  content.forEach((node, at) => {
    const span = links.find(({ from, to }) => from <= at && at < to);
    nodes.push(span ? node.mark(span.next.addToSet(type.removeFromSet(node.marks))) : node);
  });
  return Fragment.from(nodes);
}

/**
 * `slice`, pasted or dropped, with each link of the page's own in it,
 * other than one moved whole, a link of its own (a new `id`), read with
 * its text: the pieces of one copied here are one (`copying`), and other
 * `<a>` side by side stay apart. It keeps where it goes, as in source
 * mode; if its text is an address, it follows that text once it's edited,
 * as one read from a page does (`follow`). A `read` the HTML claims isn't
 * taken.
 */
export const pastedLinks = (slice: Slice, moved = false) =>
  new Slice(relinked(slice.content, moved), slice.openStart, slice.openEnd);

// A wikilink written out in text, as `[[…]]` typed or pasted as rich text.
const WRITTEN = /!?\[\[[^[\]\n]+\]\]/g;

/** Whether text at `pos` in `doc` may hold a wikilink: not in code. */
function linkable(doc: Node, pos: number, node: Node) {
  return !doc.resolve(pos).parent.type.spec.code && !node.marks.some((m) => m.type.spec.code);
}

/**
 * Text that becomes a wikilink once it's written out whole (`[[Page]]`
 * typed, or in pasted rich text) turns into its atom, which writes it back
 * as it is. Left as text, Markdown would escape its brackets. Only brackets
 * the change wrote make one: text already whole, as escaped brackets read
 * from the page are, stays text. So does the page a reference names, typed
 * after `` `= ``, which the closing backtick makes code.
 */
export const typedLinks = $prose(
  (ctx) =>
    new Plugin({
      appendTransaction(trs, _old, state) {
        if (!trs.some((tr) => tr.docChanged && !tr.getMeta(EXTERNAL))) return null;
        const type = ctx.get(schemaCtx).nodes['wikilink'];
        if (!type) return null;
        const found: { from: number; to: number; link: WikilinkNode }[] = [];
        const touched = changedRange(trs);
        state.doc.nodesBetween(
          Math.max(0, touched.from - 1),
          Math.min(state.doc.content.size, touched.to + 1),
          (node, pos) => {
            if (!node.isText || !node.text?.includes('[[') || !linkable(state.doc, pos, node))
              return;
            for (const match of node.text.matchAll(WRITTEN)) {
              // A reference's page (`` `=[[Page]].key ``), typed before its
              // closing backtick makes it code, stays text.
              if (/`=[ \t]*$/.test(node.text.slice(0, match.index))) continue;
              const from = pos + match.index;
              const to = from + match[0].length;
              const opening = from + match[0].indexOf('[[') + 2;
              const link = parseWikilink(match[0]);
              if (link && (wrote(touched, from, opening) || wrote(touched, to - 2, to)))
                found.push({ from, to, link });
            }
          },
        );
        if (found.length === 0) return null;
        const tr = state.tr;
        for (const { from, to, link } of found.reverse())
          tr.replaceWith(from, to, type.create({ source: link.source }));
        return tr;
      },
    }),
);

/**
 * Text GFM reads as a link, an autolink literal (`https://…`, `www.…`, an
 * email), is one: typed, pasted, dropped or edited, wherever the reader
 * would link it, as it does whatever escapes it's written with. It goes
 * where GFM says, and is `auto`, so it follows its text: a letter typed
 * inside or beside it moves or ends it as GFM would. Not in code or in a
 * link of the page's own, which keeps what it covers (`follow`).
 */
export const autolinks = $prose(
  () =>
    new Plugin({
      appendTransaction(trs, _old, state) {
        const type = state.schema.marks['link'];
        if (!type || !trs.some((tr) => tr.docChanged && !tr.getMeta(EXTERNAL))) return null;
        const changed = changedRanges(trs, true);
        const { from, to } = hull(changed);
        const tr = state.tr;
        const end = Math.min(to + 1, state.doc.content.size);
        state.doc.nodesBetween(Math.max(0, from - 1), end, (block, pos) => {
          if (!block.isTextblock) return true;
          if (block.type.spec.code) return false;
          follow(tr, block, pos + 1, type, changed);
          // As left, with text a link no longer is (this isn't run again
          // on what it adds).
          relink(tr, tr.doc.nodeAt(pos) ?? block, pos + 1, type);
          return false;
        });
        return tr.docChanged ? tr : null;
      },
    }),
);

type Span = { link: Mark; from: number; to: number; text: string };

// The links of the page's own in `nodes`, the first at `start`, each over
// its text, an atom as one character, across any other marks in it; with
// `autolinks`, those made of text too.
function ownLinks(nodes: Fragment, start: number, type: MarkType, autolinks = false): Span[] {
  const spans: Span[] = [];
  nodes.forEach((node, at) => {
    const link = type.isInSet(node.marks);
    if (!link || (link.attrs['auto'] && !autolinks)) return;
    const text = node.text ?? ATOM;
    const last = spans.at(-1);
    if (last?.to === start + at && last.link.eq(link))
      [last.to, last.text] = [last.to + node.nodeSize, last.text + text];
    else spans.push({ link, from: start + at, to: start + at + node.nodeSize, text });
  });
  return spans;
}

// Each link of the page's own in `block`, at `start`, that the change
// touched, its text read from the page an address (`addressOf`) and edited
// since, going where its text now says, over just that text: text showing
// one address while going to another is a deceptive link's shape. One
// whose text now says nowhere is text. Other links keep where they go, as
// does one with an atom in its text, which no address has.
function follow(
  tr: Transaction,
  block: Node,
  start: number,
  type: MarkType,
  changed: readonly Range[],
) {
  for (const { link, from, to, text } of ownLinks(block.content, start, type)) {
    const { href, read } = link.attrs;
    if (!changed.some((range) => range.from <= to && range.to >= from)) continue;
    if (typeof read !== 'string' || text === read || text.includes(ATOM)) continue;
    if (addressOf(read) === null) continue;
    const address = addressOf(text);
    if (address === href) continue;
    tr.removeMark(from, to, link);
    if (address !== null)
      tr.addMark(from, to, type.create({ ...link.attrs, href: address, read: text }));
  }
}

type Piece = { node: Node; at: number; link: Mark | undefined; base: readonly Mark[] };

// `items` in runs of those next to each other that are `alike`.
function runs<T>(items: readonly T[], alike: (a: T, b: T) => boolean): T[][] {
  const found: T[][] = [];
  for (const item of items) {
    const run = found.at(-1);
    const last = run?.at(-1);
    if (run && last !== undefined && alike(last, item)) run.push(item);
    else found.push([item]);
  }
  return found;
}

const textOf = (run: readonly Piece[]) => run.map(({ node }) => node.text).join('');

// The autolinks in `block`, at `start`, put where GFM reads them in each
// run of text with the same marks, which the reader reads as one text,
// each with an `id` of its own, so two going the same way stay two.
function relink(tr: Transaction, block: Node, start: number, type: MarkType) {
  const pieces: (Piece | null)[] = [];
  block.forEach((node, at) => {
    const link = type.isInSet(node.marks);
    const base = link ? link.removeFromSet(node.marks) : node.marks;
    const code = node.marks.some((mark) => mark.type.spec.code);
    pieces.push(node.isText && !code ? { node, at: start + at, link, base } : null);
  });
  // A link of the page's own isn't one, even one GFM would read so: only
  // one made of text, with the same marks throughout, is.
  const own = new Set<Piece>();
  for (const span of runs(pieces, (a, b) => !!a?.link && !!b?.link?.eq(a.link))) {
    const [first] = span;
    if (!first?.link) continue;
    const same = span.every((piece) => piece && Mark.sameSet(piece.base, first.base));
    if (!same || !first.link.attrs['auto']) for (const piece of span) if (piece) own.add(piece);
  }
  const free = pieces.map((piece) => (piece && !own.has(piece) ? piece : null));
  for (const run of runs(free, (a, b) => !!a && !!b && Mark.sameSet(a.base, b.base))) {
    const [first] = run;
    if (!first) continue;
    const pieces = run.filter((piece) => piece !== null);
    const shown = runs(pieces, (a, b) => !!a.link && !!b.link?.eq(a.link))
      .filter(([piece]) => piece?.link?.attrs['auto'])
      .map((span) => ({
        from: (span[0]?.at ?? 0) - first.at,
        to: (span[0]?.at ?? 0) - first.at + textOf(span).length,
        href: String(span[0]?.link?.attrs['href']),
      }));
    const text = textOf(pieces);
    const wanted = literalLinks(text);
    if (JSON.stringify(wanted) === JSON.stringify(shown)) continue;
    tr.removeMark(first.at, first.at + text.length, type);
    for (const { from, to, href } of wanted)
      tr.addMark(
        first.at + from,
        first.at + to,
        type.create({ href, title: null, auto: true, bare: true, id: linkId() }),
      );
  }
}

// Whether `block`'s child at `index` starts a line: first, or after a break.
function startsLine(block: Node, index: number) {
  const before = index > 0 ? block.child(index - 1) : null;
  return !before || before.type.name === 'hardbreak' || !!before.text?.endsWith('\n');
}

/**
 * HTML that Markdown reads as a block of its own, not after text on a line
 * (`<div>` and the lines below it), stays one: alone in its paragraph and
 * in no mark. So does HTML that starts a line with more after it, where it
 * would start a block taking the line (`<div>x`). Text typed or joined
 * beside it goes in a paragraph of its own, as Markdown would read it into
 * the HTML, or the HTML apart.
 */
export const htmlBlocks = $prose(
  () =>
    new Plugin({
      appendTransaction(trs, _old, state) {
        if (!trs.some((tr) => tr.docChanged)) return null;
        const { from, to } = changedRange(trs, true);
        const tr = state.tr;
        const splits: number[] = [];
        const end = Math.min(to + 1, state.doc.content.size);
        // Each text block changed, all of it: what changed may be beside the HTML.
        state.doc.nodesBetween(Math.max(0, from - 1), end, (block, start) => {
          if (!block.inlineContent) return true;
          block.forEach((node, offset, index) => {
            if (node.type.name !== 'html') return;
            const value = String(node.attrs.value);
            const more = index < block.childCount - 1;
            const starting = more && startsLine(block, index);
            if (inlineHtml(value) && (!starting || inlineHtml(value, true))) return;
            const pos = start + 1 + offset;
            if (node.marks.length > 0) tr.removeMark(pos, pos + node.nodeSize);
            if (block.type.name !== 'paragraph') return;
            if (index > 0) splits.push(pos);
            if (index < block.childCount - 1) splits.push(pos + node.nodeSize);
          });
          return false;
        });
        for (const at of splits.sort((a, b) => b - a)) if (canSplit(tr.doc, at)) tr.split(at);
        return tr.docChanged ? tr : null;
      },
    }),
);

const DEFINITION = 'footnote_definition';
const REFERENCE = 'footnote_reference';

/** A footnote's label as Markdown matches it, by Unicode case folding (`ß` is `SS`). */
const labelOf = (node: Node) => normalizeIdentifier(String(node.attrs['label']));

const has = (doc: Node, from: number, to: number, types: readonly string[]) => {
  let found = false;
  doc.nodesBetween(from, to, (node) => {
    found ||= types.includes(node.type.name);
    return !found;
  });
  return found;
};

// Whether `trs` take any of `taken` from the document, or bring any of `brought`.
const touches = (
  trs: readonly Transaction[],
  taken: readonly string[],
  brought: readonly string[],
) =>
  trs.some((tr) =>
    tr.steps.some((step, i) => {
      const before = tr.docs[i];
      const after = tr.docs[i + 1] ?? tr.doc;
      let found = false;
      step.getMap().forEach((oldStart, oldEnd, start, end) => {
        found ||= !!before && has(before, oldStart, oldEnd, taken);
        found ||= has(after, start, end, brought);
      });
      return found;
    }),
  );

/**
 * A footnote reference with no definition in the page is the text Markdown
 * reads it as (`[^1]`), as when its definition is deleted or it's pasted
 * alone. Checked only when a change takes a definition or brings a reference.
 */
export const footnotes = $prose(
  () =>
    new Plugin({
      appendTransaction(trs, _old, state) {
        if (!touches(trs, [DEFINITION], [REFERENCE])) return null;
        const defined = new Set<string>();
        const references: number[] = [];
        state.doc.descendants((node, pos) => {
          if (node.type.name === DEFINITION) defined.add(labelOf(node));
          if (node.type.name === REFERENCE) references.push(pos);
        });
        const tr = state.tr;
        for (const pos of references.reverse()) {
          const node = state.doc.nodeAt(pos);
          if (node && !defined.has(labelOf(node)))
            tr.replaceWith(pos, pos + 1, state.schema.text(`[^${node.attrs.label}]`, node.marks));
        }
        return tr.docChanged ? tr : null;
      },
    }),
);

// The footnote definitions in `doc` the reader leaves out, marked so: those
// no reference names, and those after the first with their label.
function hiddenFootnotes(doc: Node): DecorationSet {
  const named = new Set<string>();
  const definitions: { node: Node; pos: number }[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === REFERENCE) named.add(labelOf(node));
    if (node.type.name === DEFINITION) definitions.push({ node, pos });
  });
  const seen = new Set<string>();
  const hidden = definitions.filter(({ node }) => {
    const label = labelOf(node);
    const first = !seen.has(label);
    seen.add(label);
    return !first || !named.has(label);
  });
  return DecorationSet.create(
    doc,
    hidden.map(({ node, pos }) =>
      Decoration.node(pos, pos + node.nodeSize, {
        class: 'footnote-hidden',
        // What a footnote definition the reader leaves out says.
        'data-note': said('views.hiddenFootnote'),
      }),
    ),
  );
}

const hiddenKey = new PluginKey<DecorationSet>('wikistow-hidden-footnotes');

/**
 * A footnote definition the reader leaves out, which no reference names or
 * whose label one before it has, shows muted, saying it's not shown.
 */
export const unshownFootnotes = $prose(
  () =>
    new Plugin<DecorationSet>({
      key: hiddenKey,
      state: {
        init: (_config, { doc }) => hiddenFootnotes(doc),
        apply(tr, set, _old, { doc }) {
          if (tr.getMeta(languageShown)) return hiddenFootnotes(doc);
          if (!tr.docChanged) return set;
          const footnote = [DEFINITION, REFERENCE];
          return touches([tr], footnote, footnote)
            ? hiddenFootnotes(doc)
            : set.map(tr.mapping, doc);
        },
      },
      props: { decorations: (state) => hiddenKey.getState(state) },
    }),
);

// `fragment` with the footnotes `renamed` names given their new labels.
function relabel(fragment: Fragment, renamed: ReadonlyMap<string, string>): Fragment {
  const nodes: Node[] = [];
  fragment.forEach((node) => {
    if (node.isText) return void nodes.push(node);
    const label = [DEFINITION, REFERENCE].includes(node.type.name)
      ? renamed.get(labelOf(node))
      : undefined;
    const attrs = label === undefined ? node.attrs : { ...node.attrs, label };
    nodes.push(node.type.create(attrs, relabel(node.content, renamed), node.marks));
  });
  return Fragment.from(nodes);
}

/**
 * `slice`, pasted into `doc`, with each footnote it defines under a label
 * the page has already given a free one, with its references: the reader
 * takes a label's first definition, so they'd name the page's.
 */
export function freshFootnotes(slice: Slice, doc: Node): Slice {
  const labels = new Set<string>();
  const add = (node: Node) => {
    if (node.type.name === DEFINITION || node.type.name === REFERENCE) labels.add(labelOf(node));
  };
  const defined = new Set<string>();
  doc.descendants((node) => {
    if (node.type.name === DEFINITION) defined.add(labelOf(node));
    add(node);
  });
  const renamed = new Map<string, string>();
  slice.content.descendants((node) => {
    add(node);
    const label = node.type.name === DEFINITION ? labelOf(node) : null;
    if (label !== null && defined.has(label)) renamed.set(label, String(node.attrs['label']));
  });
  if (renamed.size === 0) return slice;
  for (const [label, written] of renamed) {
    let n = 2;
    while (labels.has(normalizeIdentifier(`${written}-${n}`))) n++;
    renamed.set(label, `${written}-${n}`);
    labels.add(normalizeIdentifier(`${written}-${n}`));
  }
  return new Slice(relabel(slice.content, renamed), slice.openStart, slice.openEnd);
}

/**
 * A table's header row keeps a cell for each column: emptied, as by
 * deleting across it, it's given empty ones. Markdown has no table without
 * it, and `tableEditing` fills a row only with cells like its first.
 */
export const tableHeaders = $prose(
  () =>
    new Plugin({
      appendTransaction(trs, _old, state) {
        const header = state.schema.nodes['table_header'];
        if (!header || !trs.some((tr) => tr.docChanged)) return null;
        const { from, to } = changedRange(trs);
        const tr = state.tr;
        const end = Math.min(to + 1, state.doc.content.size);
        state.doc.nodesBetween(Math.max(0, from - 1), end, (table, pos) => {
          if (table.type.name !== 'table') return !table.isTextblock;
          if (table.firstChild?.childCount !== 0) return false;
          let width = 1;
          table.forEach((row) => (width = Math.max(width, row.childCount)));
          const cells = Array.from({ length: width }, () => header.createAndFill());
          tr.insert(
            tr.mapping.map(pos + 2),
            cells.filter((cell) => cell !== null),
          );
          return false;
        });
        return tr.docChanged ? tr : null;
      },
    }),
);

/**
 * prosemirror-tables' `tableEditing` mends, after each change, the tables
 * the change touched: a row short of cells, a span past the table's end.
 * It finds them by comparing each block with the next three it had, so a
 * change that moved the blocks before a table by three or more, as making
 * four paragraphs above it one does, took it as touched, and a header-only
 * table, read with a row of no cells, got a row nobody added (#825). Its
 * mending is turned away (`fixTablesKey`) and done here, by its own
 * `fixTables`, but only for the tables in the ranges the change made, its
 * marks included: the document it's compared with differs from this one
 * only in those. Its
 * mending carried its fix to the selection, which it then makes once this
 * has mended them, or, with nothing to mend, once an empty transaction
 * runs it again with the document unchanged. It must come after
 * `tableEditing`, whose transactions it turns away in the same round.
 */
export const touchedTables = $prose(() => {
  let turnedAway = false;
  return new Plugin({
    filterTransaction: (tr) => {
      if (!tr.getMeta(fixTablesKey)) return true;
      turnedAway = true;
      return false;
    },
    appendTransaction(trs, _old, state) {
      const missed = turnedAway;
      turnedAway = false;
      if (!trs.some((tr) => tr.docChanged)) return missed ? state.tr : null;
      // `state.doc` with each table a change reached a copy, as a changed one is.
      let before = state.doc;
      const seen = new Set<number>();
      // Marks too, as on text in a cell. Not past the range: a table
      // deleted beside another leaves a range between them, in neither.
      for (const { from, to } of changedRanges(trs, true)) {
        state.doc.nodesBetween(from, Math.min(to, state.doc.content.size), (table, pos) => {
          if (table.type.spec.tableRole !== 'table') return !table.isTextblock;
          if (seen.has(pos)) return false;
          seen.add(pos);
          const copy = table.type.create(table.attrs, table.content, table.marks);
          before = before.replace(pos, pos + table.nodeSize, new Slice(Fragment.from(copy), 0, 0));
          return false;
        });
      }
      const mended = seen.size > 0 ? fixTables(state, { doc: before } as EditorState) : undefined;
      return mended ?? (missed ? state.tr : null);
    },
  });
});

const CELLS = new Set(['table_cell', 'table_header']);

function inCell($pos: ResolvedPos) {
  for (let depth = $pos.depth; depth > 0; depth--)
    if (CELLS.has($pos.node(depth).type.name)) return true;
  return false;
}

/**
 * A wikilink in a table cell holds its bars escaped (`[[Plan\|x]]`), as one
 * read from a cell does: typed, pasted or moved into one, it's given that
 * source, which is how it's written there. An unescaped bar ends the cell.
 */
export const cellLinks = $prose(
  () =>
    new Plugin({
      appendTransaction(trs, _old, state) {
        if (!trs.some((tr) => tr.docChanged)) return null;
        const { from, to } = changedRange(trs, true);
        const tr = state.tr;
        state.doc.nodesBetween(from, Math.min(to, state.doc.content.size), (node, pos) => {
          if (node.type.name !== 'wikilink') return;
          const source = inTableCell(String(node.attrs.source));
          if (source !== node.attrs.source && inCell(state.doc.resolve(pos)))
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, source });
        });
        return tr.docChanged ? tr : null;
      },
    }),
);

/**
 * What the visual editor does to each change to its document, a paste's
 * included, so it holds only what a page writes as it shows, in this
 * order: wikilinks written out whole, autolinks, wikilinks in cells, HTML
 * blocks, footnotes no definition names and tables' header rows. A paste
 * with no editor open (`htmlMarkdown`) goes through the same.
 */
export const changeRules = [
  typedLinks,
  autolinks,
  cellLinks,
  htmlBlocks,
  footnotes,
  tableHeaders,
  touchedTables,
];

// Whether text changed in `range` is part of the brackets from `start` to
// `end`: typed or pasted there, or a deletion inside them that joined them.
const wrote = (range: { from: number; to: number }, start: number, end: number) =>
  range.from === range.to
    ? start < range.from && range.from < end
    : range.from < end && range.to > start;

type Range = { from: number; to: number };

// The spans of the document `trs` changed, in its final positions; with
// `marks`, where marks were added or taken away too.
export function changedRanges(trs: readonly Transaction[], marks = false): Range[] {
  let ranges: Range[] = [];
  for (const tr of trs) {
    const { mapping } = tr;
    ranges = ranges.map(({ from, to }) => ({
      from: mapping.map(from, -1),
      to: mapping.map(to, 1),
    }));
    tr.steps.forEach((step, i) => {
      const rest = mapping.slice(i + 1);
      if (marks && (step instanceof AddMarkStep || step instanceof RemoveMarkStep))
        ranges.push({ from: rest.map(step.from, -1), to: rest.map(step.to, 1) });
      step.getMap().forEach((_oldStart, _oldEnd, start, end) => {
        ranges.push({ from: rest.map(start, -1), to: rest.map(end, 1) });
      });
    });
  }
  return ranges;
}

// The span `ranges` cover, from the first to the last.
function hull(ranges: readonly Range[]): Range {
  if (ranges.length === 0) return { from: 0, to: 0 };
  return ranges.reduce((a, b) => ({ from: Math.min(a.from, b.from), to: Math.max(a.to, b.to) }));
}

// The span of the document `trs` changed, in its final positions; with
// `marks`, where marks were added or taken away too.
const changedRange = (trs: readonly Transaction[], marks = false) =>
  hull(changedRanges(trs, marks));

/**
 * A place between blocks with no text to go in (`GapCursor`), drawn as a
 * line there, and text composed at it, as with an input method, put in a
 * paragraph of its own, as ProseMirror's gap cursor plugin does both: the
 * editor makes one only for a cursor whose text another took out, with no
 * text left on the page (`keptText`, #1116). Not the plugin's keys and
 * clicks, which would move the person onto one anywhere beside a rule.
 * And undo or redo, with no text left on the page, leaves such a place
 * where the person was, not a block it didn't put back itself, as a rule
 * (#1176): the cursor it kept from before another took out the text is
 * in no text now, and ProseMirror then selects the nearest block
 * (`Selection.near`), which the next keystroke would replace.
 */
export const gapShown = $prose(() => {
  const { props } = gapCursor();
  return new Plugin({
    props: {
      ...(props.decorations && { decorations: props.decorations }),
      ...(props.handleDOMEvents && { handleDOMEvents: props.handleDOMEvents }),
    },
    appendTransaction(trs, old, state) {
      const { selection, doc } = state;
      const block =
        (selection instanceof NodeSelection && !selection.node.isInline) ||
        selection instanceof AllSelection;
      if (!block || !trs.some(isHistoryTransaction) || textNear(doc, 0) !== null) return null;
      // A node selected that it put back, as a rule deleted, is the person's.
      const { from, to } = selection;
      if (changedRanges(trs).some((range) => range.from <= from && to <= range.to)) return null;
      // Where the person was, mapped as a place is, so a long paste waiting
      // there goes in where they are (`mapPlace`), on that side of a rule.
      const at = trs.reduce((place, tr) => tr.mapping.map(place, 1), old.selection.head);
      return state.tr.setSelection(placeAt(doc, at));
    },
  });
});

/**
 * Arrow Down with nowhere further to go in the page's last block, other
 * than a paragraph, moves into a new paragraph after it: on the last line
 * of a final code block, or of a cell in a final table's last row, or with
 * a final block such as a rule selected whole, as Arrow Down onto it
 * selects it. Once there, the paragraph is the last block, so pressing
 * again adds no other. An empty paragraph writes as nothing, so the page
 * is unchanged until something is typed in it. It must come before the
 * table plugin, whose own Arrow Down keeps the cursor in the table.
 */
export const leaveLastBlock = $prose(() =>
  keymap({
    ArrowDown: (state, dispatch, view) => {
      const { selection } = state;
      const paragraph = state.schema.nodes['paragraph'];
      if (!paragraph || !view) return false;
      if (selection instanceof NodeSelection) {
        const { $from, node, to } = selection;
        if ($from.depth > 0 || to !== state.doc.content.size || node.type === paragraph)
          return false;
      } else {
        const { $head, empty } = selection;
        if (!empty || !view.endOfTextblock('down')) return false;
        if ($head.depth === 1 && $head.parent.type === paragraph) return false;
        // The last of each node it's in, the page included; cells sit side by side.
        for (let depth = $head.depth - 1; depth >= 0; depth--) {
          const node = $head.node(depth);
          if (node.type.spec.tableRole !== 'row' && $head.indexAfter(depth) !== node.childCount)
            return false;
        }
      }
      if (dispatch) {
        const tr = state.tr.insert(state.doc.content.size, paragraph.create());
        dispatch(tr.setSelection(TextSelection.atEnd(tr.doc)).scrollIntoView());
      }
      return true;
    },
  }),
);

/**
 * Shift+Enter puts a line break in the text, which the next line sits
 * right under, written as a backslash at the line's end (#878): in a
 * paragraph, so in a list item, a quote or an alert too, in place of any
 * selected text. Each press is one break, so two leave an empty line, as the
 * reader shows `\` alone on a line; Milkdown's own, which this comes
 * before, made a paragraph of the second wherever the cursor was if its
 * block ended in a break, replacing the character before it. In code it
 * starts a new line, as Enter does. A heading can't hold one, nor can a
 * table cell, so there, and on a block selected whole, it does nothing,
 * where the browser would put in a `<br>` of its own.
 */
export const lineBreakKeys = $prose(() =>
  keymap({
    'Shift-Enter': (state, dispatch) => {
      const { selection, schema } = state;
      const lineBreak = schema.nodes['hardbreak'];
      if (!lineBreak || !(selection instanceof TextSelection)) return true;
      const { $from } = selection;
      if ($from.parent.type.spec.code) return newlineInCode(state, dispatch);
      if ($from.parent.type !== schema.nodes['paragraph']) return true;
      for (let depth = $from.depth - 1; depth > 0; depth--)
        if ($from.node(depth).type.spec.tableRole) return true;
      // With no marks, so what's typed on the next line has none either, as
      // Milkdown's own leaves it: bold or a link stops at the line's end.
      dispatch?.(state.tr.replaceSelectionWith(lineBreak.create(), false).scrollIntoView());
      return true;
    },
  }),
);

/** The wikilink just before the cursor, or selected. */
function linkAt(view: EditorView): { node: Node; pos: number } | null {
  const { selection } = view.state;
  const selected = 'node' in selection ? (selection.node as Node) : null;
  if (selected?.type.name === 'wikilink') return { node: selected, pos: selection.from };
  if (!selection.empty) return null;
  const before = selection.$from.nodeBefore;
  if (before?.type.name === 'wikilink')
    return { node: before, pos: selection.from - before.nodeSize };
  const after = selection.$from.nodeAfter;
  return after?.type.name === 'wikilink' ? { node: after, pos: selection.from } : null;
}

/**
 * Keys for links and tasks: Alt+Enter on an ambiguous link asks which
 * page it means; Backspace just after a link opens it again as text, its
 * `]]` gone, to edit or complete; Mod+Enter ticks the task the cursor is in.
 * Enter splits a list item as Milkdown's own Enter does, but the new item of
 * a ticked task starts unticked, where ProseMirror's split copies the tick.
 */
export const linkKeys = (host: VisualHost) =>
  $prose(() =>
    keymap({
      Enter: (state, dispatch) => {
        const item = state.schema.nodes['list_item'];
        if (!item) return false;
        const { $from, $to } = state.selection;
        // At the start of an item's text, the new item is the empty one left
        // before it; elsewhere it's the one the cursor moves to.
        const newBefore =
          $from.parentOffset === 0 && $from.index(-1) === 0 && $to.pos < $from.end();
        return splitListItem(item)(
          state,
          dispatch &&
            ((tr) => {
              const at = newBefore ? $from.before(-1) : tr.selection.$from.before(-1);
              if (tr.doc.nodeAt(at)?.attrs.checked === true)
                tr.setNodeAttribute(at, 'checked', false);
              dispatch(tr);
            }),
        );
      },
      'Alt-Enter': (_state, _dispatch, view) => {
        if (!view) return false;
        const at = linkAt(view);
        const link = at && parseWikilink(String(at.node.attrs.source));
        const ambiguous = link && ambiguity(link, host);
        if (!ambiguous) return false;
        host.links().choose({ key: ambiguous.key, target: ambiguous.target });
        return true;
      },
      Backspace: (state, dispatch) => {
        const { selection } = state;
        const before = selection.empty ? selection.$from.nodeBefore : null;
        if (before?.type.name !== 'wikilink') return false;
        const source = String(before.attrs.source);
        dispatch?.(
          state.tr.replaceWith(
            selection.from - before.nodeSize,
            selection.from,
            state.schema.text(source.slice(0, -2)),
          ),
        );
        return true;
      },
      'Mod-Enter': (state, dispatch) => {
        const { $from } = state.selection;
        for (let depth = $from.depth; depth > 0; depth--) {
          const node = $from.node(depth);
          if (node.type.name !== 'list_item') continue;
          if (typeof node.attrs.checked !== 'boolean') return false;
          dispatch?.(
            state.tr.setNodeMarkup($from.before(depth), undefined, {
              ...node.attrs,
              checked: !node.attrs.checked,
            }),
          );
          return true;
        }
        return false;
      },
    }),
  );
