import { isolateHistory } from '@codemirror/commands';
import type { ChangeDesc, SelectionRange } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { pastedFiles } from '../pasted-files';
import type { EditorSurfaceProps } from '../surface';

/**
 * Where files pasted or dropped are to go, moved along with edits made
 * while they upload: in place of the text between `from` and `to` if it's
 * still `selected`, else at `from`. Text typed at either end of a
 * selection stays outside it, and text typed where there was none goes
 * after the files. The selection itself, `mine`, is kept too, mapped as
 * the editor maps it, which says whether the person has left it.
 */
type Spot = { from: number; to: number; selected: string; mine?: SelectionRange };

function mapSpot(spot: Spot, changes: ChangeDesc) {
  if (spot.mine) spot.mine = spot.mine.map(changes);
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
 * over a selection replace it then, if it's still as it was, as pasting
 * text does: refused, they leave it, and changed meanwhile, by the person
 * or by someone else in a live session, it stays and they go before it.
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
    onFiles()(files, (markdown) => {
      spots.delete(spot);
      if (destroyed) return false;
      const { state } = view;
      const insert = state.toText(withLineBreaks(markdown, state.lineBreak));
      const { from, to } = spot;
      const still = to > from && state.sliceDoc(from, to) === spot.selected;
      // The cursor still where the files went, or the person still on the
      // selection, though edits beside it or in it, as another's in a live
      // session, moved it, goes after them, as after any paste; anywhere
      // else it stays where the person is.
      const { main } = state.selection;
      const waiting =
        state.selection.ranges.length === 1 &&
        (spot.mine ? main.eq(spot.mine) : main.empty && main.head === from);
      view.dispatch({
        changes: { from, to: still ? to : from, insert },
        ...(waiting ? { selection: { anchor: from + insert.length } } : {}),
        userEvent: 'input.paste',
        // One step to undo, of its own, apart from what's typed before
        // and after: what was selected comes back with it.
        annotations: isolateHistory.of('full'),
      });
      return true;
    });
  };

  return [
    EditorView.domEventHandlers({
      paste(event, view) {
        const files = pastedFiles(event.clipboardData);
        if (files.length === 0) return false;
        event.preventDefault();
        const { main } = view.state.selection;
        const { from, to } = main;
        const selected = view.state.sliceDoc(from, to);
        upload(
          view,
          files,
          to > from ? { from, to, selected, mine: main } : { from, to, selected },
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
      for (const spot of spots) mapSpot(spot, update.changes);
    }),
    // The view goes; an upload finishing later lands elsewhere.
    ViewPlugin.define(() => ({
      destroy() {
        destroyed = true;
      },
    })),
  ];
}
