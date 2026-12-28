import type { Node } from '@milkdown/kit/prose/model';
import {
  AllSelection,
  NodeSelection,
  TextSelection,
  type EditorState,
  type Selection,
} from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { placeIn, scrollFor, type EditorPlace } from '../place';
import type { Places } from './places';
import { placeAt } from './plugins';

// The person's place in the visual editor, read from its view and shown in
// it, as they turn to another editor or from one (`EditorPlace`, #1763).

/** The visual editor's view, places in its document and its text, and what scrolls it. */
export type PlacedView = {
  readonly view: EditorView;
  readonly places: Places;
  readonly scroller: HTMLElement;
};

/** Where the line at `pos` is in the window, or the block there that's drawn whole; null if it isn't drawn. */
function lineAt(view: EditorView, pos: number): { top: number; bottom: number } | null {
  const { doc } = view.state;
  try {
    if (!doc.resolve(pos).parent.inlineContent) {
      const drawn = view.nodeDOM(pos);
      if (drawn instanceof HTMLElement) return drawn.getBoundingClientRect();
    }
    return view.coordsAtPos(pos);
  } catch {
    return null;
  }
}

/**
 * The document position of the first line in sight in `box`, or of a block
 * soon below it that starts in sight: each editor breaks lines into rows of
 * its own.
 */
function firstInSight({ view }: PlacedView, box: DOMRect): number {
  const { doc } = view.state;
  let across: number | null = null;
  let pos = 0;
  for (const node of doc.content.content) {
    const drawn = view.nodeDOM(pos);
    const rect = drawn instanceof HTMLElement ? drawn.getBoundingClientRect() : null;
    if (rect && rect.bottom > box.top + 1) {
      if (rect.top >= box.top)
        return across === null || rect.top < box.top + box.height / 2 ? pos : across;
      const at = view.posAtCoords({ left: rect.left + 1, top: box.top + 2 });
      across = at && at.pos > pos && at.pos < pos + node.nodeSize ? at.pos : pos;
    }
    pos += node.nodeSize;
  }
  return across ?? 0;
}

// What's selected in `state`, as places in the text: text and the whole
// page as they are; anything else, as cells or a block, a cursor there.
function selectedIn({ selection }: EditorState, places: Places) {
  if (selection instanceof AllSelection) return { anchor: 0, head: places.text.length };
  const inline = selection instanceof NodeSelection && selection.node.isInline;
  if (!selection.empty && (selection instanceof TextSelection || inline)) {
    const from = places.toText(selection.from, 'start');
    const to = places.toText(selection.to, 'end');
    if (from < to)
      return selection.anchor <= selection.head
        ? { anchor: from, head: to }
        : { anchor: to, head: from };
  }
  const at = places.toText(selection instanceof NodeSelection ? selection.from : selection.head);
  return { anchor: at, head: at };
}

/** Where the person is in the visual editor, their cursor included if `cursor` (`EditorSurfaceHandle.place`). */
export function placeInView(placed: PlacedView, cursor: boolean): EditorPlace {
  const { view, places, scroller } = placed;
  const box = scroller.getBoundingClientRect();
  const { head } = view.state.selection;
  const line = cursor ? lineAt(view, head) : null;
  const inSight = !!line && line.bottom > box.top && line.top < box.bottom;
  const first = inSight ? head : firstInSight(placed, box);
  const top = (inSight ? line : lineAt(view, first))?.top ?? box.top;
  return {
    text: places.text,
    selection: cursor ? selectedIn(view.state, places) : null,
    look: { at: places.toText(first), top: Math.max(0, top - box.top) },
    inSight,
  };
}

/**
 * A cursor at `at` in `doc`, or in the nearest text that's shown: never a
 * block selected, which the next key would replace, as one drawn whole
 * (`whole`) is once the cursor is in its text.
 */
function cursorAt(doc: Node, at: number, whole: (node: Node) => boolean): Selection {
  const $at = doc.resolve(Math.max(0, Math.min(at, doc.content.size)));
  if (!whole($at.parent)) {
    const near = placeAt(doc, $at.pos);
    if (!whole(near.$head.parent)) return near;
  }
  // The nearest text beside it, after it first.
  let [after, before]: [number | null, number | null] = [null, null];
  doc.descendants((node, pos) => {
    if (after !== null) return false;
    if (!node.inlineContent) return true;
    if (!whole(node)) {
      if (pos >= $at.pos) after = pos + 1;
      else before = pos + 1 + node.content.size;
    }
    return false;
  });
  const near = after ?? before;
  return near === null ? placeAt(doc, $at.pos) : TextSelection.create(doc, near);
}

/** Show the visual editor where `place` says (`EditorSurfaceHandle.show`); `whole` blocks draw something for their text. */
export function showInView(
  { view, places, scroller }: PlacedView,
  place: EditorPlace,
  focus: () => boolean,
  whole: (node: Node) => boolean,
) {
  const { selection, look } = placeIn(place, places.text);
  if (selection) {
    const { doc, tr } = view.state;
    const { anchor, head } = selection;
    const [from, to] = [Math.min(anchor, head), Math.max(anchor, head)];
    const [start, end] =
      from < to ? [places.toDoc(from, 'start'), places.toDoc(to, 'end')] : [0, 0];
    const shown = (at: number) => {
      const { parent } = doc.resolve(at);
      return parent.inlineContent && !whole(parent);
    };
    let next: Selection;
    if (start < end && shown(start) && shown(end))
      next = TextSelection.create(
        doc,
        ...((anchor <= head ? [start, end] : [end, start]) as [number, number]),
      );
    else if (from === 0 && to > 0 && to === places.text.length) next = new AllSelection(doc);
    else next = cursorAt(doc, places.toDoc(head), whole);
    if (!next.eq(view.state.selection))
      view.dispatch(look ? tr.setSelection(next) : tr.setSelection(next).scrollIntoView());
  }
  if (focus()) view.focus();
  if (!look) return;
  const line = lineAt(view, places.toDoc(look.at));
  if (!line) return;
  // A block taller than what's shown, as a diagram, by its top.
  scroller.scrollTop += scrollFor(
    scroller.getBoundingClientRect(),
    line.top,
    Math.min(line.bottom - line.top, scroller.clientHeight),
    look.top,
  );
}
