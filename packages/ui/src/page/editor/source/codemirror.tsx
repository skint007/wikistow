import { autocompletion, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, insertNewline } from '@codemirror/commands';
import {
  Compartment,
  EditorState,
  Transaction,
  type Extension,
  type TransactionSpec,
} from '@codemirror/state';
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightSpecialChars,
  keymap,
} from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import type { TFunction } from 'i18next';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { useT } from '../../../i18n';
import type { Found } from '../../find/match';
import { textEdits } from '../../link-renames';
import { editsAt } from '../edits-at';
import { placeIn, scrollFor, type EditorPlace } from '../place';
import { lineBreakFor, type EditorSurfaceProps, type EditEnds } from '../surface';
import { referenceCompletions, wikilinkCompletions } from './completion';
import { multipleCursors } from './cursors';
import { sourceFind, sourceFindable } from './find';
import { fileDrops, withLineBreaks } from './files';
import { changeInPlace, measureNow } from './in-place';
import { sourceLanguage } from './language';
import { linkMarks, recheckLinks } from './link-marks';
import { sourceTheme } from './theme';
import { liveBinding, remoteChange, sessionChange } from './live';
import { selectionWraps } from './wrap';

// A change the session made (`replace`), which `onChange` doesn't report.
const external = sessionChange;

/**
 * The source surface: CodeMirror over the page's Markdown, with the text
 * kept exactly as given and typed. Its line breaks are the page's own (CRLF
 * stays CRLF), Enter adds only a line break, and pasted text takes the
 * page's line breaks. Text leaves CodeMirror only through `sliceDoc`, which
 * writes each line break as the page does; `doc.toString()` would write LF.
 *
 * It runs in a shadow root of its host: CodeMirror styles itself with a
 * stylesheet it builds at run time, which the Content Security Policy only
 * allows as a constructed sheet adopted by a shadow root, never as the
 * `<style>` it would add to the document.
 */
export default function CodeMirrorSurface({
  initial,
  onChange,
  links,
  onFiles,
  lineBreak,
  properties,
  otherPages,
  toolbar,
  live,
  ref,
}: EditorSurfaceProps) {
  const { t } = useT('editor');
  const host = useRef<HTMLDivElement>(null);
  // CodeMirror's own words and the editor's label, in the language shown.
  const [words] = useState(() => new Compartment());
  const wordsNow = useRef(t);
  // The binding to a live session's `body`, which comes and goes with the session.
  const [binding] = useState(() => new Compartment());
  const bound = useRef(live ?? null);
  const view = useRef<EditorView | null>(null);
  // The editor is built once; it reads the latest of these when it needs them.
  const latest = useRef({ onChange, links, onFiles, properties, otherPages });
  useLayoutEffect(() => {
    latest.current = { onChange, links, onFiles, properties, otherPages };
  });
  const text = useRef(initial);
  const shownAt = useRef<{ place: EditorPlace; focus: () => boolean } | null>(null);
  // Who hears what Find on page finds, while it searches here.
  const findReport = useRef<((found: Found) => void) | null>(null);
  const [findable] = useState(() =>
    sourceFindable(
      () => view.current,
      (report) => (findReport.current = report),
    ),
  );

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const root = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    const editor = new EditorView({
      root,
      parent: root,
      state: EditorState.create({
        doc: text.current,
        extensions: extensions({
          words: words.of(wordsIn(wordsNow.current)),
          binding: binding.of(bound.current ? liveBinding(bound.current) : []),
          // A line ending the other way stays part of its line, shown as a
          // special character, and is kept byte for byte.
          lineBreak: lineBreakFor(text.current, lineBreak),
          latest: () => latest.current,
          finding: () => findReport.current,
          changed: (markdown) => {
            text.current = markdown;
            latest.current.onChange(markdown);
          },
        }),
      }),
    });
    view.current = editor;
    // Strict Mode makes it twice, the second after it was shown somewhere.
    if (shownAt.current) showAt(editor, shownAt.current.place, shownAt.current.focus);
    return () => {
      text.current = editor.state.sliceDoc();
      editor.destroy();
      root.replaceChildren();
      view.current = null;
    };
  }, []);

  // The language shown changed.
  useEffect(() => {
    if (wordsNow.current === t) return;
    wordsNow.current = t;
    // Its words, and the marks it drew itself, as the choose-a-page buttons.
    view.current?.dispatch({ effects: [words.reconfigure(wordsIn(t)), recheckLinks.of(null)] });
  }, [t, words]);

  // A live session joined or left.
  useEffect(() => {
    const next = live ?? null;
    if (next === bound.current) return;
    bound.current = next;
    view.current?.dispatch({ effects: binding.reconfigure(next ? liveBinding(next) : []) });
  }, [live, binding]);

  // Pages and the link table change as the tree loads and saves land.
  useEffect(() => {
    view.current?.dispatch({ effects: recheckLinks.of(null) });
  }, [links]);

  useImperativeHandle(
    ref,
    () => ({
      findable,
      read: () => view.current?.state.sliceDoc() ?? text.current,
      replace(markdown, ends) {
        text.current = markdown;
        const editor = view.current;
        if (editor) replaceText(editor, markdown, ends);
      },
      focus: () => view.current?.focus(),
      place: (cursor = true) => view.current && placeOf(view.current, cursor),
      show(place, focus) {
        shownAt.current = { place, focus };
        const editor = view.current;
        if (editor) showAt(editor, place, focus);
      },
      insertCode(code) {
        const editor = view.current;
        if (!editor) return;
        const { state } = editor;
        let { from, to } = state.selection.main;
        // Where the code span `at` is strictly inside ends, if it is in one.
        const spanEnd = (at: number) => {
          for (let node = syntaxTree(state).resolveInner(at, -1); ; node = node.parent) {
            if (node.name === 'InlineCode' && node.from < at && at < node.to) return node.to;
            if (!node.parent) return null;
          }
        };
        // A cursor or a selection end in a code span puts it after the span,
        // replacing nothing, so no span is cut or left a backtick short.
        const end = spanEnd(to) ?? to;
        if (end !== to || (from !== to && spanEnd(from) !== null)) from = to = end;
        // A backtick beside it would make one span of the two.
        const before = state.sliceDoc(from - 1, from) === '`' ? ' ' : '';
        const after = state.sliceDoc(to, to + 1) === '`' ? ' ' : '';
        const insert = `${before}\`${code}\`${after}`;
        editor.dispatch({
          changes: { from, to, insert },
          selection: { anchor: from + insert.length },
          scrollIntoView: true,
          userEvent: 'input',
        });
        editor.focus();
      },
      selection() {
        const state = view.current?.state;
        if (!state) return '';
        return state.selection.ranges
          .filter((range) => !range.empty)
          .map((range) => state.doc.sliceString(range.from, range.to, '\n'))
          .join('\n');
      },
      insert(markdown) {
        const editor = view.current;
        if (!editor) return;
        const { state } = editor;
        // At each cursor, as a paste goes.
        editor.dispatch(state.replaceSelection(withLineBreaks(markdown, state.lineBreak)), {
          scrollIntoView: true,
          userEvent: 'input.paste',
        });
        editor.focus();
      },
    }),
    [findable],
  );

  // Plugins' buttons, if any, in a bar over the text, as the visual editor's toolbar is.
  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-control border border-input bg-background focus-within:ring-2 focus-within:ring-ring">
      {toolbar && (
        <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-input px-1.5 py-1 empty:hidden">
          {toolbar}
        </div>
      )}
      <div ref={host} className="min-h-0 w-full flex-1 font-mono text-sm leading-relaxed" />
    </div>
  );
}

/** CodeMirror's phrases (`EditorState.phrases`) and the editor's label, in the language `t` writes. */
const wordsIn = (t: TFunction<'editor'>): Extension => [
  EditorState.phrases.of({
    'Control character': t('phrases.controlCharacter'),
    'Selection deleted': t('phrases.selectionDeleted'),
    Completions: t('phrases.completions'),
  }),
  EditorView.contentAttributes.of({ 'aria-label': t('editor.source') }),
];

function extensions({
  words,
  binding,
  lineBreak,
  latest,
  finding,
  changed,
}: {
  words: Extension;
  binding: Extension;
  lineBreak: string;
  latest: () => Pick<EditorSurfaceProps, 'links' | 'onFiles' | 'properties' | 'otherPages'>;
  finding: () => ((found: Found) => void) | null;
  changed: (markdown: string) => void;
}): Extension {
  const assist = () => latest().links;
  return [
    EditorState.lineSeparator.of(lineBreak),
    words,
    // Before the listener below: a live session's `body` hears of an edit first.
    binding,
    EditorView.clipboardInputFilter.of((text, state) => withLineBreaks(text, state.lineBreak)),
    history(),
    drawSelection(),
    dropCursor(),
    highlightSpecialChars(),
    EditorView.lineWrapping,
    sourceLanguage,
    sourceTheme,
    autocompletion({
      override: [
        wikilinkCompletions(assist),
        referenceCompletions(
          () => latest().properties,
          () => latest().otherPages,
        ),
      ],
      icons: false,
      // The list only opens inside `[[` or after `` `= ``, where Enter means to accept.
      interactionDelay: 0,
    }),
    linkMarks(assist),
    fileDrops(() => latest().onFiles),
    selectionWraps,
    typingLines,
    multipleCursors,
    sourceFind(finding),
    keymap.of([
      { key: 'Enter', run: insertNewline },
      ...completionKeymap,
      ...historyKeymap,
      ...defaultKeymap,
    ]),
    EditorView.contentAttributes.of({
      id: 'page-source',
      spellcheck: 'true',
    }),
    EditorView.updateListener.of((update) => {
      const edited = update.transactions.some(
        (tr) => tr.docChanged && !tr.annotation(external) && !tr.annotation(remoteChange),
      );
      if (edited) changed(update.state.sliceDoc());
    }),
  ];
}

/**
 * Text typed with a line break in it, or over a range of several lines,
 * goes in through the editor. Left to the browser, making or joining lines
 * writes a `style` attribute into the editor's DOM, which the Content
 * Security Policy refuses. The range is the one the browser names (a
 * spellcheck fix names one word), else the selection. Typed at the
 * selection, it goes in at every cursor, as CodeMirror's own typing does.
 *
 * Edits this can't take over are left to the browser. Android Chrome
 * (126 and later) edits through EditContext, so it never touches the DOM.
 * Without EditContext, joining lines can still have a `style` refused, but
 * that style only copies the line's computed one, so the text comes out
 * right (checked in #2).
 */
const typingLines = EditorView.domEventHandlers({
  beforeinput(event, view) {
    const { state } = view;
    const replacing =
      event.inputType === 'insertText' || event.inputType === 'insertReplacementText';
    const text = event.data ?? event.dataTransfer?.getData('text/plain');
    if (!replacing || view.composing || text === undefined || text === null) return false;
    const targets = targetRanges(event, view);
    // A range the editor can't place is left to the browser rather than guessed at.
    if (targets === null) return false;
    const ranges = targets.length > 0 ? targets : state.selection.ranges;
    const across = ranges.some(
      (range) => state.doc.lineAt(range.from).number !== state.doc.lineAt(range.to).number,
    );
    if (!across && !/[\r\n]/.test(text)) return false;
    event.preventDefault();
    const insert = withLineBreaks(text, state.lineBreak);
    const { main } = state.selection;
    let spec: TransactionSpec;
    if (targets.every(({ from, to }) => from === main.from && to === main.to)) {
      spec = state.replaceSelection(insert);
    } else {
      const changes = state.changes(targets.map(({ from, to }) => ({ from, to, insert })));
      const last = targets.at(-1);
      spec = { changes, selection: { anchor: changes.mapPos(last?.to ?? 0, 1) } };
    }
    view.dispatch(spec, { scrollIntoView: true, userEvent: 'input.type' });
    return true;
  },
});

/**
 * The document ranges an input event says it changes: none when it names
 * none, or null when one is outside the editor's text.
 */
function targetRanges(event: InputEvent, view: EditorView): { from: number; to: number }[] | null {
  const ranges: { from: number; to: number }[] = [];
  for (const range of event.getTargetRanges()) {
    const { startContainer, endContainer } = range;
    if (!view.contentDOM.contains(startContainer) || !view.contentDOM.contains(endContainer)) {
      return null;
    }
    try {
      const start = view.posAtDOM(startContainer, range.startOffset);
      const end = view.posAtDOM(endContainer, range.endOffset);
      ranges.push({ from: Math.min(start, end), to: Math.max(start, end) });
    } catch {
      return null;
    }
  }
  return ranges;
}

// Where an offset in `text` is in the editor: a position counts each line
// break once, however it's written. Each is counted on from the last asked for.
const positionsIn = (text: string, lineBreak: string) => {
  const more = lineBreak.length - 1;
  let [last, breaks] = [0, 0];
  return (offset: number) => {
    if (more === 0) return offset;
    if (offset < last) [last, breaks] = [0, 0];
    breaks += text.slice(Math.max(0, last - more), offset).split(lineBreak).length - 1;
    last = offset;
    return offset - more * breaks;
  };
};

/** Where the person is in `editor`, their cursor included if `cursor` (`EditorSurfaceHandle.place`). */
function placeOf(editor: EditorView, cursor: boolean): EditorPlace {
  const { state } = editor;
  const offset = (at: number) =>
    at + (state.lineBreak.length - 1) * (state.doc.lineAt(at).number - 1);
  const { anchor, head } = state.selection.main;
  const box = editor.scrollDOM.getBoundingClientRect();
  const topOf = (at: number) => {
    const line = editor.coordsAtPos(at);
    const seen = line && line.bottom > box.top && line.top < box.bottom;
    return seen ? line.top - box.top : null;
  };
  const headTop = cursor ? topOf(head) : null;
  // The first line in sight, or one with text soon below it that starts in
  // sight: each editor breaks lines into rows of its own.
  const { left } = editor.contentDOM.getBoundingClientRect();
  const y = Math.max(box.top, editor.documentTop) + 2;
  let first = headTop === null ? editor.posAtCoords({ x: left + 1, y }, false) : head;
  if (headTop === null)
    for (let { number } = state.doc.lineAt(first); number <= state.doc.lines; number++) {
      const { from, text } = state.doc.line(number);
      const top = editor.lineBlockAt(from).top + editor.documentTop - box.top;
      if (top > box.height / 2) break;
      if (top < 0 || text.trim() === '') continue;
      first = from;
      break;
    }
  return {
    text: state.sliceDoc(),
    selection: cursor ? { anchor: offset(anchor), head: offset(head) } : null,
    look: { at: offset(first), top: Math.max(0, headTop ?? topOf(first) ?? 0) },
    inSight: headTop !== null,
  };
}

// CodeMirror guesses the heights of lines it hasn't drawn, and hears of a new
// width a frame after it: a line is scrolled to until it has stayed where
// it's to be for this many frames, for at most so many.
const STILL_FRAMES = 3;
const MOST_FRAMES = 20;

// What the person does that scrolling to a line gives way to.
const TAKES_OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/** Scroll `editor` so the line at `pos` is `top` below its top, or as near as it can be. */
function scrollToLine(editor: EditorView, pos: number, top: number) {
  const { scrollDOM } = editor;
  const over = new AbortController();
  for (const type of TAKES_OVER)
    editor.dom.addEventListener(type, () => over.abort(), { signal: over.signal, passive: true });
  const step = (frames: number, still: number) => {
    const { doc } = editor.state;
    if (over.signal.aborted || !editor.dom.isConnected || pos > doc.length) return over.abort();
    // Measured now: after, it would scroll by what's new to it.
    measureNow(editor);
    const there = editor.coordsAtPos(pos);
    const was = scrollDOM.scrollTop;
    if (there)
      scrollDOM.scrollTop += scrollFor(
        scrollDOM.getBoundingClientRect(),
        there.top,
        there.bottom - there.top,
        top,
      );
    // Not drawn: about where it is, for the lines there to be drawn.
    else scrollDOM.scrollTop = editor.lineBlockAt(pos).top + editor.documentPadding.top - top;
    const stays = there && Math.abs(scrollDOM.scrollTop - was) < 1 ? still + 1 : 0;
    if (stays >= STILL_FRAMES || frames === 0) return over.abort();
    requestAnimationFrame(() => step(frames - 1, stays));
  };
  step(MOST_FRAMES, 0);
}

/** Show `editor` where `place` says (`EditorSurfaceHandle.show`). */
function showAt(editor: EditorView, place: EditorPlace, focus: () => boolean) {
  const { state } = editor;
  const text = state.sliceDoc();
  const { selection, look } = placeIn(place, text);
  const position = positionsIn(text, state.lineBreak);
  const at = (offset: number) => Math.max(0, Math.min(position(offset), state.doc.length));
  if (selection)
    editor.dispatch({
      selection: { anchor: at(selection.anchor), head: at(selection.head) },
      scrollIntoView: !look,
    });
  if (focus()) editor.focus();
  if (look) scrollToLine(editor, at(look.at), look.top);
}

/**
 * Show `markdown` in `editor` by changing only what differs, one change per
 * link a save renamed (`textEdits`), so the cursor, and the person's undo
 * history, stay where they were; or what they edited in the visual side,
 * where they did (`ends`, `editsAt`). It isn't an edit of theirs to undo.
 */
function replaceText(editor: EditorView, markdown: string, ends?: EditEnds) {
  const { state } = editor;
  const { lineBreak } = state;
  const now = state.sliceDoc();
  const position = positionsIn(now, lineBreak);
  // Whether `offset` is inside a CRLF line break, which no edit may start or end in.
  const splits = (offset: number) =>
    lineBreak === '\r\n' && offset > 0 && now.slice(offset - 1, offset + 1) === lineBreak;
  const edits = ends ? editsAt(now, markdown, ends) : textEdits(now, markdown);
  const changes = edits.map(({ from, to, insert }) => {
    if (splits(from)) {
      from--;
      insert = `\r${insert}`;
    }
    if (splits(to)) {
      to++;
      insert = `${insert}\n`;
    }
    return { from: position(from), to: position(to), insert: state.toText(insert) };
  });
  if (changes.length === 0) return;
  changeInPlace(editor, {
    changes,
    annotations: [external.of(true), Transaction.addToHistory.of(false)],
  });
}
