import { isolateHistory } from '@codemirror/commands';
import type { ChangeDesc, EditorSelection, Text } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { textEdits } from '../../link-renames';
import { pastedFiles } from '../pasted-files';
import { whenUploaded, type EditorSurfaceProps } from '../surface';
import { asBlock } from '../top-blocks';
import { remoteChange, sessionChange } from './live';

/**
 * Where files pasted or dropped are to go, moved along with edits made
 * while they upload: in place of the text between `from` and `to`, what
 * was `selected`, if nothing in it has changed (`touched`, even typed over
 * with the same text), else at `from`. Text typed at either end of a
 * selection stays outside it, and text typed where there was none goes
 * after the files. The whole selection, `mine`, is kept too, mapped as the
 * editor maps it, which says whether the person has left it. `gone` says
 * its line went in a change not made in this editor, as its paragraph
 * deleted in split's visual side (#1829): the files go in one of their own.
 */
type Spot = {
  from: number;
  to: number;
  selected: string;
  touched?: boolean;
  mine?: EditorSelection;
  gone?: boolean;
};

/**
 * Where in `now` the files of `spot` go, if `changes`, made outside this
 * editor from `was`, took the line they'd go in; else null.
 */
function movedTo(spot: Spot, changes: ChangeDesc, was: Text, now: Text): number | null {
  const { from: start, to: end } = was.lineAt(spot.from);
  // Text only taken out may be told as from one line's middle to the next's,
  // where those start alike, or as several pieces: so by what both texts are,
  // unless it's told as whole lines, which may be one of two alike.
  const text = was.toString();
  let within = false;
  let told: number | null = null;
  changes.iterChangedRanges((from, to, nowFrom, nowTo) => {
    within ||= from <= end && to > start;
    const covers = from <= start && to >= end && (spot.from === spot.to || to > spot.from);
    if (covers && nowFrom === nowTo && areLines(text, from, to)) told ??= nowFrom;
  });
  if (told !== null) return told;
  // Not where all of it is elsewhere, as in a line that reads the same.
  const [out, more] = within ? textEdits(text, now.toString()) : [];
  if (out && !more && out.insert === '') {
    const lines = wholeLines(text, out);
    if (lines) return lines.from <= start && lines.to >= end ? lines.from : null;
  }
  let place: number | null = null;
  changes.iterChangedRanges((from, to, nowFrom, nowTo) => {
    const gone =
      to > from
        ? nowTo > nowFrom
          ? // For other text, from a line before it to past what was selected, or
            // from its start to past it, unless only up to where the files go.
            (from < start && to > spot.to) ||
            (from === start && to > end && (to > spot.to || spot.from === start))
          : // Its line whole: an empty one a selection starts with, with some of that.
            from <= start && to >= end && (spot.from === spot.to || to > spot.from)
        : // Or it was an empty line, which text was put in.
          spot.from === spot.to &&
          start === end &&
          from === start &&
          now.sliceString(nowFrom, nowTo).trim() !== '';
    if (gone) place ??= nowFrom;
  });
  return place;
}

/** Whether `text` has whole lines from `from` to `to`, with the break after them or the one before. */
const areLines = (text: string, from: number, to: number) =>
  ((from === 0 || text[from - 1] === '\n') && (to === text.length || text[to - 1] === '\n')) ||
  (text[from] === '\n' && (to === text.length || text[to] === '\n'));

/** What's taken out of `text` from `from` to `to`, as the whole lines nearest to it that leave the same; null if none do. */
function wholeLines(text: string, { from, to }: { from: number; to: number }) {
  let [start, end] = [from, to];
  while (!areLines(text, start, end)) {
    if (start === 0 || text[start - 1] !== text[end - 1]) return null;
    [start, end] = [start - 1, end - 1];
  }
  return { from: start, to: end };
}

function mapSpot(spot: Spot, changes: ChangeDesc) {
  if (spot.mine) spot.mine = spot.mine.map(changes);
  // Text put in at either end changes nothing in it.
  changes.iterChangedRanges((start, end) => {
    if (start < spot.to && end > spot.from) spot.touched = true;
  });
  if (spot.from === spot.to) {
    spot.from = spot.to = changes.mapPos(spot.from, -1);
    return;
  }
  const [from, to] = [changes.mapPos(spot.from, 1), changes.mapPos(spot.to, -1)];
  // Replaced over both ends at once, it's where the replacement starts.
  [spot.from, spot.to] = from <= to ? [from, to] : [to, to];
}

/** `text` with its line breaks written as the page writes them. */
export const withLineBreaks = (text: string, lineBreak: string) =>
  text.replace(/\r\n?|\n/g, lineBreak);

const filesIn = (data: DataTransfer | null) => Array.from(data?.files ?? []);

/**
 * Files pasted or dropped into the editor go to `onFiles`, and their
 * Markdown goes in where they landed once they're uploaded. Files pasted
 * over a selection replace it then, if nothing in it has changed, as
 * pasting text does: refused, they leave it, and changed meanwhile, by the
 * person or by someone else in a live session, it stays and they go
 * before it.
 *
 * Pasting or dropping text is left to the editor: it never uploads
 * anything. A paste with both text and files (a spreadsheet's cells, a
 * Word paragraph, which come with a picture of themselves) is text, unless
 * the text is only the files' names (`pastedFiles`).
 */
export function fileDrops(onFiles: () => EditorSurfaceProps['onFiles']) {
  const spots = new Set<Spot>();
  let destroyed = false;

  const upload = (view: EditorView, files: File[], spot: Spot) => {
    spots.add(spot);
    const uploading = onFiles()(files, (markdown) => {
      // Over already, or the view gone: they go elsewhere.
      if (!spots.delete(spot) || destroyed) return false;
      const { state } = view;
      const insert = state.toText(withLineBreaks(markdown, state.lineBreak));
      const { from, to } = spot;
      const still = to > from && !spot.touched && state.sliceDoc(from, to) === spot.selected;
      const own = spot.gone ? asBlock(state.doc.toString(), from, markdown) : null;
      // The cursor still where the files went, or the person still on the
      // selection, though edits beside it or in it, as another's in a live
      // session, moved it, goes after them, as after any paste; anywhere
      // else it stays where the person is.
      const { main } = state.selection;
      const waiting =
        (!own || own.from === from) &&
        ((state.selection.ranges.length === 1 && main.empty && main.head === from) ||
          // Collapsed, as by Backspace, it's the person's cursor wherever
          // they type, which the files don't take after them.
          (!!spot.mine &&
            spot.mine.ranges.some((range) => !range.empty) &&
            spot.mine.eq(state.selection)));
      const put = own && state.toText(withLineBreaks(own.insert, state.lineBreak));
      view.dispatch({
        changes: put ? { from: own.from, insert: put } : { from, to: still ? to : from, insert },
        ...(waiting
          ? { selection: { anchor: from + (own ? own.insert.trimEnd() : insert).length } }
          : {}),
        userEvent: 'input.paste',
        // One step to undo, of its own, apart from what's typed before
        // and after: what was selected comes back with it.
        annotations: isolateHistory.of('full'),
      });
      return true;
    });
    // Over, every file refused or placed: nothing goes there any more.
    whenUploaded(uploading, () => spots.delete(spot));
  };

  return [
    EditorView.domEventHandlers({
      paste(event, view) {
        const files = pastedFiles(event.clipboardData);
        if (files.length === 0) return false;
        event.preventDefault();
        const { selection } = view.state;
        const { from, to } = selection.main;
        const selected = view.state.sliceDoc(from, to);
        upload(
          view,
          files,
          to > from ? { from, to, selected, mine: selection } : { from, to, selected },
        );
        return true;
      },
      drop(event, view) {
        const files = filesIn(event.dataTransfer);
        if (files.length === 0) return false;
        event.preventDefault();
        const at =
          view.posAtCoords({ x: event.clientX, y: event.clientY }) ??
          view.state.selection.main.head;
        upload(view, files, { from: at, to: at, selected: '' });
        return true;
      },
    }),
    EditorView.updateListener.of((update) => {
      if (!update.docChanged) return;
      const { changes, startState, state, transactions } = update;
      const outside = transactions.every(
        (tr) => !tr.docChanged || tr.annotation(sessionChange) || tr.annotation(remoteChange),
      );
      for (const spot of spots) {
        const to = outside ? movedTo(spot, changes, startState.doc, state.doc) : null;
        mapSpot(spot, changes);
        if (to !== null) Object.assign(spot, { from: to, to, touched: true, gone: true });
      }
    }),
    // The view goes; an upload finishing later lands elsewhere.
    ViewPlugin.define(() => ({
      destroy() {
        destroyed = true;
      },
    })),
  ];
}
