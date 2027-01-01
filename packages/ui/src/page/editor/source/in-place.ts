import type { TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/**
 * Put `change`, made outside `editor`, in with the lines in sight staying
 * where they are (#1790). CodeMirror only guesses the heights of lines it
 * hasn't drawn, guesses again around a change, and scrolls by the difference
 * once it measures, a frame later. An update before then, as the carets drawn
 * after someone's change, makes it forget by how much: so it measures at
 * once, what was waiting before and this after. Scrolled to the page's end,
 * it stays there, as CodeMirror has it.
 */
export function changeInPlace(editor: EditorView, change: TransactionSpec) {
  measureNow(editor);
  editor.dispatch(change);
  measureNow(editor);
}

/** Have `editor` measure what it shows, and scroll by what's new to it, now and not in the next frame. */
export function measureNow(editor: EditorView) {
  editor.requestMeasure();
  // Reading a place does what's asked for first.
  editor.coordsAtPos(editor.viewport.from);
}
