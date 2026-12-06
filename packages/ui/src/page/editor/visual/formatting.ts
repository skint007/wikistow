import { setBlockType, toggleMark, wrapIn } from '@milkdown/kit/prose/commands';
import { keymap } from '@milkdown/kit/prose/keymap';
import { Fragment, NodeRange, type MarkType, type Node } from '@milkdown/kit/prose/model';
import { liftListItem, wrapRangeInList } from '@milkdown/kit/prose/schema-list';
import {
  TextSelection,
  type Command,
  type EditorState,
  type Selection,
  type Transaction,
} from '@milkdown/kit/prose/state';
import { liftTarget } from '@milkdown/kit/prose/transform';
import { $prose } from '@milkdown/kit/utils';
import type { AlertType } from '@wikistow/client/reader';
import { alertIn } from './alerts';
import { inlineHtml } from './read-alone';

// The formatting the visual editor's toolbar and shortcuts put on and take
// off, as plain ProseMirror commands: Milkdown's own only put it on. Each
// leaves only what Markdown holds, so the write-time guard has nothing to
// catch: a code block keeps no marks and turns back into a paragraph a
// line, and a heading is never made of what it can't hold.

/** A format: whether the selection has it, and the command that puts it on or takes it off. */
export type Format = { active: (state: EditorState) => boolean; run: Command };

// Whether every part of the selection that can have `type` has it, a
// cursor by the marks it types with. Blank text and line breaks, which
// Markdown writes no mark on, don't count, and neither does a selection of
// only those.
function marked(state: EditorState, type: MarkType): boolean {
  const { $cursor, ranges } = state.selection as TextSelection;
  if ($cursor) return !!type.isInSet(state.storedMarks ?? $cursor.marks());
  let counted = false;
  const all = ranges.every(({ $from, $to }) => {
    let missing = false;
    state.doc.nodesBetween($from.pos, $to.pos, (node, pos, parent) => {
      if (missing || !node.isInline || !parent?.type.allowsMarkType(type)) return !missing;
      const text = node.text?.slice(Math.max(0, $from.pos - pos), $to.pos - pos);
      if (node.type.name === 'hardbreak' || text?.trim() === '') return;
      counted = true;
      missing = !type.isInSet(node.marks);
    });
    return !missing;
  });
  return counted && all;
}

// The run of `type` the cursor is in.
function runAround(state: EditorState, type: MarkType): { from: number; to: number } | null {
  const { $cursor } = state.selection as TextSelection;
  if (!$cursor) return null;
  const runs: { from: number; to: number }[] = [];
  $cursor.parent.forEach((child, offset) => {
    if (!type.isInSet(child.marks)) return;
    const from = $cursor.start() + offset;
    const last = runs.at(-1);
    if (last?.to === from) last.to = from + child.nodeSize;
    else runs.push({ from, to: from + child.nodeSize });
  });
  return runs.find(({ from, to }) => from <= $cursor.pos && $cursor.pos <= to) ?? null;
}

function mark(name: string): Format {
  const active = (state: EditorState) => {
    const type = state.schema.marks[name];
    return !!type && marked(state, type);
  };
  return {
    active,
    run: (state, dispatch) => {
      const type = state.schema.marks[name];
      if (!type) return false;
      // A mark that doesn't go on past its end (inline code) would cover
      // only the first character typed: at a cursor, it's only taken off
      // the run the cursor is in.
      if (type.spec.inclusive === false && state.selection.empty) {
        const run = active(state) && runAround(state, type);
        if (run) dispatch?.(state.tr.removeMark(run.from, run.to, type));
        return !!run;
      }
      // Off all of a selection that has it, as `marked` tells; otherwise on all of it.
      if (!state.selection.empty && marked(state, type)) {
        const tr = state.tr;
        for (const { $from, $to } of state.selection.ranges)
          tr.removeMark($from.pos, $to.pos, type);
        dispatch?.(tr.scrollIntoView());
        return true;
      }
      return toggleMark(type, null, { removeWhenPresent: false })(state, dispatch);
    },
  };
}

// How deep the innermost node around the selection's start with one of
// `names` is, or null.
function depthOf(
  { selection }: Pick<EditorState, 'selection'>,
  names: readonly string[],
): number | null {
  const { $from } = selection;
  for (let depth = $from.depth; depth > 0; depth--)
    if (names.includes($from.node(depth).type.name)) return depth;
  return null;
}

const quote: Format = {
  active: (state) => depthOf(state, ['blockquote']) !== null,
  run: (state, dispatch) => {
    const type = state.schema.nodes['blockquote'];
    if (!type) return false;
    if (depthOf(state, ['blockquote']) === null) return wrapIn(type)(state, dispatch);
    // The selected blocks come out of the quote they're in, not out of a list inside it.
    const { $from, $to } = state.selection;
    const range = $from.blockRange($to, (node) => node.type === type);
    const target = range && liftTarget(range);
    if (!range || target === null || target === undefined) return false;
    dispatch?.(state.tr.lift(range, target).scrollIntoView());
    return true;
  },
};

/** A quote's kind: an ordinary one (null), or one of GitHub's alerts. */
export type QuoteKind = AlertType | null;

// Where the innermost quote around the selection's start is.
function quoteAt(state: Pick<EditorState, 'selection'>): number | null {
  const depth = depthOf(state, ['blockquote']);
  return depth === null ? null : state.selection.$from.before(depth);
}

/** The kind of the innermost quote around the selection's start; undefined out of one. */
export function quoteKind(state: EditorState): QuoteKind | undefined {
  const at = quoteAt(state);
  const quote = at === null ? null : state.doc.nodeAt(at);
  return quote ? (alertIn(quote)?.type ?? null) : undefined;
}

/**
 * The quote at `at` in `tr`'s document made `kind`, its blocks kept: its
 * alert's marker changed, taken off with the line break after it (or the
 * paragraph it was alone in), or put first in its first paragraph, on a
 * line of its own. The toolbar's quote menu and each quote's own picker
 * (`quoteView`) use it.
 */
export function setKind(tr: Transaction, at: number, kind: QuoteKind) {
  const quote = tr.doc.nodeAt(at);
  const { schema } = tr.doc.type;
  const paragraph = schema.nodes['paragraph'];
  const lineBreak = schema.nodes['hardbreak'];
  if (!quote || !paragraph || !lineBreak) return;
  const marker = kind && `[!${kind.toUpperCase()}]`;
  const alert = alertIn(quote);
  const start = at + 2;
  if (alert) {
    if (marker) return void tr.insertText(marker, start, start + alert.length);
    const end = start + alert.length + (alert.next?.type === lineBreak ? 1 : 0);
    const first = quote.child(0);
    if (end - start === first.content.size && quote.childCount > 1)
      return void tr.delete(at + 1, at + 1 + first.nodeSize);
    return void tr.delete(start, end);
  }
  if (!marker) return;
  const first = quote.firstChild;
  if (first?.type !== paragraph)
    return void tr.insert(at + 1, paragraph.create(null, schema.text(marker)));
  // A soft line break, which Markdown writes as one.
  tr.insert(start, [schema.text(marker), lineBreak.create({ isInline: true })]);
  // In an empty paragraph, the cursor goes after the break, so text typed isn't on the marker's line.
  if (first.content.size === 0)
    tr.setSelection(TextSelection.create(tr.doc, start + marker.length + 1));
}

/**
 * A quote of `kind`, an ordinary quote or an alert: the quote the
 * selection is in turned to that kind, keeping what it holds, or the
 * selected blocks quoted as it. On in a quote of that kind already.
 */
export function quoteAs(kind: QuoteKind): Format {
  return {
    active: (state) => quoteKind(state) === kind,
    run: (state, dispatch) => {
      const type = state.schema.nodes['blockquote'];
      if (!type) return false;
      const at = quoteAt(state);
      if (at !== null) {
        if (quoteKind(state) !== kind && dispatch) {
          const tr = state.tr;
          setKind(tr, at, kind);
          dispatch(tr.scrollIntoView());
        }
        return true;
      }
      if (!dispatch) return wrapIn(type)(state);
      // The quote goes where the selected blocks start, as `wrapIn` puts it,
      // which the selection may not be in (all of the page selected).
      const { $from, $to } = state.selection;
      const range = $from.blockRange($to);
      return wrapIn(type)(state, (tr) => {
        if (range) setKind(tr, range.start, kind);
        dispatch(tr.scrollIntoView());
      });
    },
  };
}

// A leaf in text going into a code block: a line break ends a line, a
// wikilink or HTML is its source, a footnote reference or inline math as
// it's written; other atoms, as images, have no text.
function leafText(leaf: Node): string {
  const { source, value, label } = leaf.attrs;
  if (leaf.type.name === 'hardbreak') return '\n';
  if (leaf.type.name === 'footnote_reference') return `[^${String(label)}]`;
  if (leaf.type.name === 'math_inline') return `$${String(value)}$`;
  return typeof source === 'string' ? source : typeof value === 'string' ? value : '';
}

// The selected text blocks as one code block with no language, a line each.
const toCode: Command = (state, dispatch) => {
  const type = state.schema.nodes['code_block'];
  const { $from, $to, anchor, head } = state.selection;
  const range = $from.blockRange($to);
  if (!type || !range) return false;
  const blocks: Node[] = [];
  for (let i = range.startIndex; i < range.endIndex; i++) blocks.push(range.parent.child(i));
  if (!blocks.every((block) => block.isTextblock && !block.type.spec.code)) return false;
  if (!range.parent.canReplaceWith(range.startIndex, range.endIndex, type)) return false;
  if (dispatch) {
    const text = blocks
      .map((block) => block.textBetween(0, block.content.size, undefined, leafText))
      .join('\n');
    const code = type.create({ language: '' }, text ? state.schema.text(text) : null);
    const at = (pos: number) =>
      range.start + 1 + state.doc.textBetween(range.start, pos, '\n', leafText).length;
    const tr = state.tr.replaceWith(range.start, range.end, code);
    dispatch(tr.setSelection(TextSelection.create(tr.doc, at(anchor), at(head))).scrollIntoView());
  }
  return true;
};

// The code block the selection starts in as paragraphs, one a line, its
// language gone with it. The selection stays on the same text.
const fromCode: Command = (state, dispatch) => {
  const { $from, anchor, head } = state.selection;
  const block = $from.parent;
  const type = state.schema.nodes['paragraph'];
  if (!block.type.spec.code || !type) return false;
  const lines = block.textContent.split('\n');
  const paragraphs = lines.map((line) => type.create(null, line ? state.schema.text(line) : null));
  const [index, container] = [$from.index(-1), $from.node(-1)];
  if (!container.canReplace(index, index + 1, Fragment.from(paragraphs))) return false;
  if (dispatch) {
    const [start, end] = [$from.before(), $from.after()];
    const tr = state.tr.replaceWith(start, end, paragraphs);
    // A position in the code, at the same place in its line's paragraph.
    const at = (pos: number) => {
      if (pos < start || pos > end) return tr.mapping.map(pos);
      let offset = Math.min(Math.max(pos - start - 1, 0), block.content.size);
      let place = start + 1;
      for (const line of lines) {
        if (offset <= line.length) return place + offset;
        offset -= line.length + 1;
        place += line.length + 2;
      }
      return place;
    };
    dispatch(tr.setSelection(TextSelection.create(tr.doc, at(anchor), at(head))).scrollIntoView());
  }
  return true;
};

const codeBlock: Format = {
  active: (state) => !!state.selection.$from.parent.type.spec.code,
  run: (state, dispatch) => (codeBlock.active(state) ? fromCode : toCode)(state, dispatch),
};

const LISTS = ['bullet_list', 'ordered_list'];

type ListKind = 'bullet' | 'ordered' | 'task';

// A checklist is a bulleted list whose items all have a box (`checked`
// true or false; null on a plain item).
function kindOf(list: Node): ListKind {
  if (list.type.name === 'ordered_list') return 'ordered';
  let tasks = true;
  list.forEach((item) => (tasks &&= item.attrs['checked'] !== null));
  return tasks ? 'task' : 'bullet';
}

// Whether `block` can be an item's first with a box: Markdown writes the
// box first in its line (`- [ ] item`), so not a block other than a
// paragraph, as code, nor HTML a block of its own, which reads as inline
// after the box.
const boxable = (block: Node | null) => {
  const first = block?.firstChild;
  if (block?.type.name !== 'paragraph') return false;
  return first?.type.name !== 'html' || inlineHtml(String(first.attrs['value']));
};

// The items of the list at `start` in `tr`'s document, only those from
// `from` to `to` if given, made items of a `kind` list. Each says which
// kind it's in too, or Milkdown turns the list back. Boxes already ticked
// stay ticked, and an item that can't hold one gets none.
function itemsAs(tr: Transaction, start: number, kind: ListKind, from = 0, to = Infinity) {
  const listType = kind === 'ordered' ? 'ordered' : 'bullet';
  tr.doc.nodeAt(start)?.forEach((child, offset) => {
    const at = start + 1 + offset;
    if (at + child.nodeSize <= from || at >= to) return;
    const label = listType === 'bullet' ? '•' : child.attrs['label'];
    const checked =
      kind === 'task' && boxable(child.firstChild) ? (child.attrs['checked'] ?? false) : null;
    tr.setNodeMarkup(at, undefined, { ...child.attrs, listType, label, checked });
  });
}

// Whether `line`, a paragraph of its own, reads as one: not a line that
// starts with HTML Markdown reads as a block of its own once it's first in
// its block, as `<span>` alone on its line is.
// From its child `at` on, as it will be once those before it go.
const startsAsText = (line: Node, at = 0) => {
  const first = line.maybeChild(at);
  if (first?.type.name !== 'html') return true;
  // Nor with only spaces after it, which Markdown doesn't count.
  const next = line.maybeChild(at + 1);
  return !!next?.text?.trim() && inlineHtml(String(first.attrs['value']), true);
};

// Whether `line`, a paragraph's lines from `from` to `to`, shows nothing:
// no text but spaces, and nothing else but the breaks between them.
function blank(line: Node, from = 0, to = line.content.size) {
  let shown = false;
  line.nodesBetween(from, to, (child, pos) => {
    // Only spaces and tabs: Markdown keeps a no-break space.
    const text = child.text?.slice(Math.max(0, from - pos), to - pos);
    if (child.isText) shown ||= /[^ \t]/.test(text ?? '');
    else if (child.isInline && child.type.name !== 'hardbreak') shown = true;
    return !shown;
  });
  return !shown;
}

// The selected paragraphs split into a paragraph a line, so a list makes
// an item of each line (#956); null if the selection crosses no line break.
// Only the lines selected split: those before the first and after the last
// stay one paragraph. A line the selection only touches, at its end before
// a break or its start after one, isn't selected, nor is a paragraph it
// only touches at its start or end. A selected line that shows nothing,
// only spaces and tabs, makes no paragraph. Soft wraps, which the reader shows as spaces, aren't line
// breaks. Only the blocks a list would hold split, not paragraphs in a
// quote among them. The soft break after an alert's marker ends its line,
// so lines selected after it go into the list without the marker.
// Null too for a selection of only line breaks and lines that show
// nothing, and where a line would start with HTML read as a block.
function splitLines(state: EditorState): Transaction | null {
  const { selection } = state;
  const { from, to, $from, $to } = selection;
  const range = $from.blockRange($to);
  if (!range || from === to) return null;
  // `lead`: the lines first that stay out of the list, an alert's marker.
  const blocks: { at: number; node: Node; breaks: number[]; lead: number }[] = [];
  for (let i = range.startIndex, at = range.start; i < range.endIndex; i++) {
    const node = range.parent.child(i);
    const breaks: number[] = [];
    // The line break after an alert's marker, a soft one, ends its line as shown.
    const alert = i === 0 && range.parent.type.name === 'blockquote' && alertIn(range.parent);
    const marker = alert && alert.next?.type.name === 'hardbreak' ? at + 1 + alert.length : -1;
    if (node.type.name === 'paragraph' && from < at + node.nodeSize - 1 && to > at + 1)
      node.forEach((child, offset) => {
        const pos = at + 1 + offset;
        if (child.type.name === 'hardbreak' && (!child.attrs['isInline'] || pos === marker))
          breaks.push(pos);
      });
    blocks.push({ at, node, breaks, lead: breaks[0] === marker ? 1 : 0 });
    at += node.nodeSize;
  }
  if (!blocks.some(({ breaks }) => breaks.some((pos) => from <= pos && pos + 1 <= to))) return null;
  // Each block's first and last lines selected, and the breaks either side of each.
  const plans = [];
  for (const { at, node, breaks, lead } of blocks) {
    const first = Math.max(lead, breaks.filter((pos) => pos <= from).length);
    const last = breaks.filter((pos) => pos + 1 < to).length;
    if (last < first) return null;
    const splits = breaks.slice(Math.max(0, first - 1), last + 1);
    const lineFrom = first ? (breaks[first - 1] as number) + 1 : at + 1;
    const lineTo = breaks[last] ?? at + node.nodeSize - 1;
    // A block wrapped whole shows what it shows.
    const shown = !splits.length || !blank(node, lineFrom - at - 1, lineTo - at - 1);
    plans.push({ at, node, breaks, first, last, splits, shown });
  }
  // Lines that show nothing, alone in the selection, make no list of them.
  if (!plans.some(({ shown }) => shown)) return null;
  const tr = state.tr;
  // Where the lines selected start: after an alert's marker, if on it.
  const marked = blocks.find(({ lead }) => lead);
  const start =
    marked && (marked.breaks[0] as number) >= from ? (marked.breaks[0] as number) + 1 : from;
  // From the last, so the ones before keep their place.
  for (const { at, node, breaks, first, last, splits } of plans.reverse()) {
    if (!splits.length) continue;
    for (const pos of [...splits].reverse()) tr.delete(pos, pos + 1).split(pos);
    const lines: { pos: number; line: Node }[] = [];
    for (let pos = at, end = at + node.nodeSize + splits.length; pos < end;) {
      const line = tr.doc.nodeAt(pos);
      if (!line) break;
      lines.push({ pos, line });
      pos += line.nodeSize;
    }
    // The lines before the first selected and after the last, if any.
    const before = first > 0 ? 1 : 0;
    const after = last < breaks.length ? lines.length - 1 : lines.length;
    // A selected line that shows nothing goes. The lines outside lose the
    // line breaks they'd now end (or start) with, which Markdown can't
    // write, and go only if that leaves them empty.
    const gone: [number, number][] = [];
    // Each line as left must read as a paragraph, not start with HTML read as a block.
    let safe = true;
    lines.forEach(({ pos, line }, i) => {
      if (i >= before && i < after) {
        if (blank(line)) gone.push([pos, pos + line.nodeSize]);
        else if (!startsAsText(line)) safe = false;
        return;
      }
      let keep = 0;
      let end = line.childCount;
      const isBreak = (n: number) => line.child(n).type.name === 'hardbreak';
      if (i < before) while (end > 0 && isBreak(end - 1)) end--;
      else while (keep < end && isBreak(keep)) keep++;
      if (keep === end) return void gone.push([pos, pos + line.nodeSize]);
      if (!startsAsText(line, keep)) safe = false;
      let from = pos + 1;
      for (let n = 0; n < keep; n++) from += line.child(n).nodeSize;
      let to = from;
      for (let n = keep; n < end; n++) to += line.child(n).nodeSize;
      if (to < pos + line.nodeSize - 1) gone.push([to, pos + line.nodeSize - 1]);
      if (from > pos + 1) gone.push([pos + 1, from]);
    });
    if (!safe) return null;
    for (const [from, to] of gone.sort(([a], [b]) => b - a)) tr.delete(from, to);
  }
  if (!(selection instanceof TextSelection))
    return tr.setSelection(selection.map(tr.doc, tr.mapping));
  const head = tr.mapping.map(start, 1);
  const $start = tr.doc.resolve(head);
  const $end = tr.doc.resolve(Math.max(head, tr.mapping.map(to, -1)));
  // Made backwards, it stays backwards.
  const backwards = selection.head < selection.anchor;
  return tr.setSelection(
    backwards ? TextSelection.between($end, $start) : TextSelection.between($start, $end),
  );
}

// The blocks of the quote `range` is in, from its child `from` to `to`, in
// `doc`, where that quote is as it was in `range`'s document; null if none.
function blocksOf(doc: Node, range: NodeRange, from: number, to: number): NodeRange | null {
  if (to <= from) return null;
  let at = range.$from.before(range.depth) + 1;
  const quote = doc.nodeAt(at - 1);
  if (!quote || to > quote.childCount) return null;
  for (let i = 0; i < from; i++) at += quote.child(i).nodeSize;
  let end = at;
  for (let i = from; i < to; i++) end += quote.child(i).nodeSize;
  // At the blocks' edges, not in them: a rule, a leaf, has no inside.
  return new NodeRange(doc.resolve(at), doc.resolve(end), range.depth);
}

// When `range` starts with an alert's first paragraph, what of it a list
// takes, its marker's line kept out, first in the quote (#965): `cut`, the
// offset in the paragraph its lines after the marker's start at, without
// the line breaks they'd start with, which Markdown can't write, and
// `rest`, those lines as a paragraph; `cut` null when nothing after the
// marker shows, so the list takes the blocks after it. Undefined for a
// range that starts with no marker. Null where no list can be made without
// taking the marker: its paragraph alone selected and nothing after the
// marker, or the lines after it would start with HTML read as a block.
function afterMarker(
  range: NodeRange,
): { cut: number | null; rest: Node | null } | null | undefined {
  const { parent } = range;
  if (range.startIndex !== 0 || parent.type.name !== 'blockquote') return undefined;
  const alert = alertIn(parent);
  if (!alert) return undefined;
  const first = parent.child(0);
  // The marker's text holds nothing more (a line break of its own as text).
  if (first.child(0).nodeSize !== alert.length) return null;
  let index = 1;
  let cut = alert.length;
  for (; index < first.childCount && first.child(index).type.name === 'hardbreak'; index++)
    cut += first.child(index).nodeSize;
  if (index >= first.childCount || blank(first, cut))
    return range.endIndex > 1 ? { cut: null, rest: null } : null;
  if (!startsAsText(first, index)) return null;
  return { cut, rest: first.type.create(first.attrs, first.content.cut(cut)) };
}

// Numbered, bulleted or a checklist: on text out of a list, a list of it;
// on a list of another kind, the list turns into this kind; on one of this
// kind, the selected items come out of it. A checklist is always bulleted,
// and the other kinds have no boxes.
function list(kind: ListKind): Format {
  const name = kind === 'ordered' ? 'ordered_list' : 'bullet_list';
  return {
    active: (state) => {
      const depth = depthOf(state, LISTS);
      return depth !== null && kindOf(state.selection.$from.node(depth)) === kind;
    },
    run: (state, dispatch) => {
      const type = state.schema.nodes[name];
      const item = state.schema.nodes['list_item'];
      if (!type || !item) return false;
      const depth = depthOf(state, LISTS);
      if (depth === null) {
        // The blocks the selection in `doc` makes a list of, each an item,
        // and where an alert's marker's line is cut off them (`afterMarker`).
        const listed = (doc: Node, { $from, $to }: Selection) => {
          const selected = $from.blockRange($to);
          if (!selected) return null;
          const marker = afterMarker(selected);
          if (marker === null) return null;
          const range =
            marker && marker.cut === null
              ? blocksOf(doc, selected, 1, selected.endIndex)
              : selected;
          if (!range) return null;
          if (kind === 'task')
            for (let i = range.startIndex; i < range.endIndex; i++)
              if (!boxable((i === 0 && marker?.rest) || range.parent.child(i))) return null;
          return wrapRangeInList(null, range, type) ? { range, marker } : null;
        };
        // Asked only whether it applies, as the toolbar asks on each change,
        // it splits nothing: the lines wrap as their paragraph does. But
        // where an alert's first paragraph can't be listed whole
        // (`afterMarker`), only a split shows whether lines selected past
        // its first can be, so it's made there, which is rare.
        if (!dispatch) {
          if (listed(state.doc, state.selection)) return true;
          const { $from, $to } = state.selection;
          const selected = $from.blockRange($to);
          if (!selected || afterMarker(selected) !== null) return false;
          const split = splitLines(state);
          return !!split && listed(split.doc, split.selection) !== null;
        }
        // Each line selected across a line break is an item, the paragraphs
        // split first in the same transaction. Lines that can't make a list
        // once split, as a heading first would, make it unsplit.
        const split = splitLines(state);
        let tr = split ?? state.tr;
        let plan = listed(tr.doc, tr.selection);
        if (!plan && split) plan = listed((tr = state.tr).doc, tr.selection);
        if (!plan) return false;
        let { range } = plan;
        const { marker } = plan;
        if (marker?.cut != null) {
          // The lines after the marker's, a paragraph of their own after it.
          const at = range.start + 1 + range.parent.child(0).child(0).nodeSize;
          tr.delete(at, range.start + 1 + marker.cut).split(at);
          range = blocksOf(tr.doc, range, 1, range.endIndex + 1) as NodeRange;
        }
        // A selection that starts on the marker's line starts where the list does.
        const { selection } = tr;
        if (marker && selection instanceof TextSelection && selection.from < range.start) {
          const $start = tr.doc.resolve(range.start + 1);
          const $end = tr.doc.resolve(Math.max(range.start + 1, selection.to));
          const backwards = selection.head < selection.anchor;
          tr.setSelection(
            backwards ? TextSelection.between($end, $start) : TextSelection.between($start, $end),
          );
        }
        if (!wrapRangeInList(tr, range, type)) return false;
        // The new list is where the selected blocks start.
        if (kind === 'task') itemsAs(tr, range.start, kind);
        dispatch(tr.scrollIntoView());
        return true;
      }
      const { $from } = state.selection;
      const current = $from.node(depth);
      if (kindOf(current) === kind) {
        // Lifted into a list around this one, the items take its kind.
        const outer = $from.node(depth - 1).type === item ? $from.node(depth - 2) : null;
        if (!outer || !dispatch) return liftListItem(item)(state, dispatch);
        const start = $from.before(depth - 2);
        return liftListItem(item)(state, (tr) => {
          itemsAs(tr, start, kindOf(outer), tr.selection.from, tr.selection.to);
          dispatch(tr);
        });
      }
      let boxes = true;
      current.forEach((child) => (boxes &&= boxable(child.firstChild)));
      if (kind === 'task' && !boxes) return false;
      if (dispatch) {
        const start = $from.before(depth);
        const tr = state.tr.setNodeMarkup(start, type, { spread: current.attrs['spread'] });
        itemsAs(tr, start, kind);
        dispatch(tr);
      }
      return true;
    },
  };
}

// Whether a heading can hold `block`'s content: no line break, in math or
// a claimed span too, nor HTML that's a block of its own.
const headingHolds = (block: Node) => {
  let holds = true;
  block.forEach((child) => {
    if (child.type.name === 'hardbreak') holds = false;
    if (child.type.name === 'math_inline' && /[\r\n]/.test(String(child.attrs['value'])))
      holds = false;
    if (child.type.name === 'plugin_inline' && /[\r\n]/.test(String(child.attrs['source'])))
      holds = false;
    if (child.type.name === 'html') holds &&= inlineHtml(String(child.attrs['value']));
  });
  return holds;
};

/**
 * A heading of `level`, or, for 0, a paragraph, of each selected text
 * block. Not of code, whose lines would run into one, nor of what a
 * heading can't hold (`headingHolds`).
 */
export function heading(level: number): Format {
  const is = (node: Node) =>
    level === 0
      ? node.type.name === 'paragraph'
      : node.type.name === 'heading' && node.attrs['level'] === level;
  return {
    active: (state) => is(state.selection.$from.parent),
    run: (state, dispatch) => {
      const type = state.schema.nodes[level === 0 ? 'paragraph' : 'heading'];
      if (!type) return false;
      const { from, to } = state.selection;
      // Each block it changes, whole, not only the selected part of it.
      let kept = true;
      state.doc.nodesBetween(from, to, (node) => {
        if (!node.isTextblock) return kept;
        kept &&= !node.type.spec.code && (level === 0 || headingHolds(node));
        return false;
      });
      return kept && setBlockType(type, level === 0 ? null : { level })(state, dispatch);
    },
  };
}

export const FORMATS = {
  bold: mark('strong'),
  italic: mark('emphasis'),
  code: mark('inlineCode'),
  // A plain one, `==text==`; off takes any colour's too (`setColor` gives one).
  highlight: mark('highlight'),
  strike: mark('strike_through'),
  quote,
  codeBlock,
  orderedList: list('ordered'),
  bulletList: list('bullet'),
  taskList: list('task'),
} satisfies Record<string, Format>;

export type FormatName = keyof typeof FORMATS;

/** The heading levels the toolbar offers; shortcuts reach all six. */
export const HEADINGS = [0, 1, 2, 3] as const;

/** Each format's shortcut, as ProseMirror names keys: Milkdown's own, which these replace. */
export const SHORTCUTS: Record<FormatName, string> = {
  bold: 'Mod-b',
  italic: 'Mod-i',
  code: 'Mod-e',
  highlight: 'Mod-Shift-h',
  strike: 'Mod-Alt-x',
  quote: 'Mod-Shift-b',
  codeBlock: 'Mod-Alt-c',
  orderedList: 'Mod-Alt-7',
  bulletList: 'Mod-Alt-8',
  taskList: 'Mod-Alt-9',
};

/** A heading level's shortcut, 0 for text. */
export const headingShortcut = (level: number) => `Mod-Alt-${level}`;

// Taken whether or not the format applies, so Milkdown's shortcut for it,
// which only puts it on, never runs instead.
const taken =
  (command: Command): Command =>
  (state, dispatch, view) => {
    command(state, dispatch, view);
    return true;
  };

/** The formats' shortcuts, toggling as the toolbar does, ahead of Milkdown's. */
export const formatKeys = $prose(() =>
  keymap({
    ...Object.fromEntries(
      Object.entries(SHORTCUTS).map(([name, key]) => [key, taken(FORMATS[name as FormatName].run)]),
    ),
    ...Object.fromEntries(
      [0, 1, 2, 3, 4, 5, 6].map((level) => [headingShortcut(level), taken(heading(level).run)]),
    ),
  }),
);
