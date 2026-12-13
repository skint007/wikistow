import { isolateHistory } from '@codemirror/commands';
import type { ChangeDesc } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { pastedFiles } from '../pasted-files';
import type { EditorSurfaceProps } from '../surface';

/**
 * Where files pasted or dropped are to go, moved along with edits made
 * while they upload: in place of the text between `from` and `to` if it's
 * still `selected`, else at `from`. Text typed at either end of a
 * selection stays outside it, and text typed where there was none goes
 * after the files.
 */
type Spot = { from: number; to: number; selected: string };

function mapSpot(spot: Spot, changes: ChangeDesc) {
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
      // The cursor still where the files went, or the selection on what
      // they replace, goes after them, as after any paste; anywhere else it
      // stays where the person is.
      const { main } = state.selection;
      const waiting =
        (still || from === to) &&
        state.selection.ranges.length === 1 &&
        main.from === from &&
        main.to === to;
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
        const { from, to } = view.state.selection.main;
        upload(view, files, { from, to, selected: view.state.sliceDoc(from, to) });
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
