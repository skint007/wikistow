import {
  defaultValueCtx,
  editorStateOptionsCtx,
  editorViewCtx,
  EditorStatus,
  parserCtx,
  serializerCtx,
  type Editor,
} from '@milkdown/kit/core';
import type { Node, ResolvedPos } from '@milkdown/kit/prose/model';
import { Plugin, Selection, TextSelection, type Transaction } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { $prose } from '@milkdown/kit/utils';
import { Milkdown, MilkdownProvider, useEditor } from '@milkdown/react';
import {
  use,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import type { Found } from '../../find/match';
import type { Hold } from '../hold';
import type { EditEnds, EditorSurfaceProps, Stays } from '../surface';
import { LinkCompletion } from './completion';
import { CompletionListbox } from './completion-list';
import { alerts } from './alerts';
import { selectedMarkdown } from './at-cursor';
import { loadSyntaxNodes, visualEditor, visualPlugins } from './config';
import { planBlocks, replaceIn, replacement, replacementBeside, same, type Taken } from './blocks';
import {
  BLOCK_TIMED,
  checkFidelity,
  endsInLine,
  fidelityOf,
  withLf,
  type Reason,
} from './fidelity';
import { languageShown, said } from '../said';
import { useT } from '../../../i18n';
import type { EditorPlace } from '../place';
import { lineBreakFor } from '../surface';
import { inText, spansOf, type Span } from './sources';
import { placeInView, showInView } from './view-place';
import { drawnAs } from './views';
import { visualFind, visualFindable } from './find';
import { visualPassages } from './passages';
import { formatKeys } from './formatting';
import { codeHighlights } from './highlight';
import { propertiesChanged, propertyReferences } from './property-references';
import { PluginsContext } from '../../../plugins/runtime';
import type { VisualHost } from './host';
import { QueryResults } from './query-results';
import { DiagramPreview } from '../../diagram';
import {
  changeRules,
  editsIn,
  editsSince,
  EXTERNAL,
  lineBreakKeys,
  linkKeys,
  pasting,
  reportEdits,
  type Insert,
  undoesOver,
  unshownFootnotes,
} from './plugins';
import { FormatToolbar, FormatWatch } from './toolbar';
import { wrapSelection } from './wrapping';
import { Writer } from './writer';
import * as Y from 'yjs';
import type { LiveSource } from '../source/live';
import { resolveIn } from '../live-cursor';
import { VisualBinding, type Taking } from './live-binding';
import { barDecorations, barsOf, blockAt, liveBars, setBars, type BarsHost } from './live-bars';

export { checkFidelity, type Fidelity } from './fidelity';
export { wikilinkEditorNode } from './wikilink-node';

// Typing is reported at most this often, its first edit as soon as the
// page is idle, written and checked a block at a time in slices of idle
// time this long (`Writer`), so no keystroke waits on a long page. An edit
// made while a page just opened is still being read back is reported once
// it all is; one that must go out sooner, as the page is hidden or the
// editor left, writes and reads the whole page then.
const REPORT_MS = 150;
const SLICE_MS = 10;

// The idle period the last slice ran in.
let period: IdleDeadline | null = null;

/**
 * Run `work` once the page is idle, with whether it still has time for
 * another step as long as its last; returns a cancel. While the idle
 * period the last slice ran in lasts, it runs as a task of its own, after
 * any input waiting, not in the next period.
 */
function whenIdle(work: (more: () => boolean) => void): () => void {
  const slice = () => {
    let last = performance.now();
    const end = last + Math.min(SLICE_MS, period?.timeRemaining() || SLICE_MS);
    work(() => {
      const now = performance.now();
      const step = now - last;
      last = now;
      return now + step < end;
    });
  };
  if (typeof requestIdleCallback !== 'function' || (period?.timeRemaining() ?? 0) > 0) {
    const id = setTimeout(slice, 0);
    return () => clearTimeout(id);
  }
  const id = requestIdleCallback(
    (idle) => {
      period = idle;
      slice();
    },
    { timeout: REPORT_MS },
  );
  return () => cancelIdleCallback(id);
}

/**
 * `spans`, for `doc`'s top-level blocks by index, each only for a block
 * that shows as what was read there (`read`): one `was` had, which the
 * change left, or one the same. ProseMirror fitting the change in, or a
 * plugin after it, may have made it otherwise.
 */
function shownAsRead(
  doc: Node,
  was: Node | undefined,
  read: (i: number) => Node | undefined,
  spans: readonly (Span | null)[],
): (Span | null)[] {
  const kept = new Set(was?.content.content);
  return spans.map((span, i) => {
    const node = doc.maybeChild(i);
    const there = read(i);
    return span && node && (kept.has(node) || (!!there && same(node, there))) ? span : null;
  });
}

/**
 * `taken`, read from `markdown`, put in `view` in place of the blocks of
 * `doc` it replaces, changing only what reads differently; and what `write`
 * keeps as each block's source then. While the person is writing there
 * (`beside`), whole blocks go in beside those that stay.
 */
function putIn(
  view: EditorView,
  write: Writer,
  markdown: string,
  doc: Node,
  taken: Taken,
  beside: boolean,
) {
  const { schema } = doc.type;
  const was = schema.topNodeType.create(
    null,
    doc.content.content.slice(taken.first, taken.first + taken.count),
  );
  const change = (beside ? replacementBeside : replacement)(
    was,
    schema.topNodeType.create(null, taken.nodes),
  );
  if (change) {
    let at = 0;
    for (let i = 0; i < taken.first; i++) at += doc.child(i).nodeSize;
    view.dispatch(
      replaceIn(view.state.tr, change, at, undoesOver(view.state))
        .setMeta(EXTERNAL, true)
        .setMeta('addToHistory', false),
    );
  }
  const now = view.state.doc;
  const { first, nodes } = taken;
  const read = (i: number) =>
    i >= first && i < first + nodes.length ? nodes[i - first] : undefined;
  if (taken.spans.length === now.childCount)
    write.source({ doc: now, text: markdown, spans: shownAsRead(now, doc, read, taken.spans) });
  else write.source(null);
  return now;
}

/**
 * Whether a word is being composed with an input method in the top-level
 * block that's between `from` and `to`, or touches them, in `view`'s
 * document: that block takes others' changes only once it's done.
 */
function composingIn(view: EditorView, from: number, to: number): boolean {
  if (!view.composing) return false;
  const { doc, selection } = view.state;
  const $at = doc.resolve(selection.from);
  if ($at.depth === 0) return false;
  const start = $at.before(1);
  const end = start + $at.node(1).nodeSize;
  return from <= end && to >= start;
}

// Whether nothing has the focus, so it's free to be taken.
const nothingFocused = () => !document.activeElement || document.activeElement === document.body;

/**
 * Whether `$at` is in an empty paragraph, as after Enter, or at the end of
 * one that ends with a line break, as after Shift+Enter: neither is in the
 * page's Markdown. An empty list item or cell is.
 */
function justBegun($at: ResolvedPos): boolean {
  const { parent } = $at;
  if (parent.type.name !== 'paragraph') return false;
  if (parent.content.size > 0)
    return $at.pos === $at.end() && $at.nodeBefore?.type.name === 'hardbreak';
  for (let depth = $at.depth - 1; depth > 0; depth--)
    if ($at.node(depth).type.name !== 'blockquote') return false;
  return true;
}

// How often the person's caret goes out, at most (ADR 0015 decision 7).
const CURSOR_MS = 100;

// Whether `tr` is the session's change (`EXTERNAL`), or one plugins added to it.
const external = (tr: Transaction) =>
  !!((tr.getMeta('appendedTransaction') as Transaction | undefined) ?? tr).getMeta(EXTERNAL);

// While `refuses` says so, the document takes no change but the session's,
// nor a task's checkbox a click.
const held = (refuses: () => boolean) =>
  $prose(
    () =>
      new Plugin({
        filterTransaction: (tr) => !tr.docChanged || external(tr) || !refuses(),
        // Its own node view takes the checkbox's events, so they're caught on the way.
        view: (view) => {
          const click = (event: Event) => {
            if (refuses() && event.target instanceof HTMLInputElement) event.preventDefault();
          };
          view.dom.addEventListener('click', click, true);
          return { destroy: () => view.dom.removeEventListener('click', click, true) };
        },
      }),
  );

export type VisualSurfaceProps = EditorSurfaceProps & {
  /**
   * The document it shows was written as Markdown that reads differently:
   * that text, which `read` gives and the page must show in source mode.
   */
  onUnfaithful?: (markdown: string) => void;
  /** Text it's to be given and doesn't show yet, and whether it takes edits meanwhile. */
  hold?: Hold;
  /**
   * In a live session (`live`), it can't show the shared `body`, which
   * those in `by` changed since it last could (null: the person, from
   * elsewhere, as the other pane of split), and why, as a page that opens
   * so would say.
   */
  onCantShow?: (by: readonly (string | null)[], reason: Reason | null) => void;
  /** In a live session, it shows `body` again after it couldn't. */
  onCanShow?: () => void;
  /**
   * It left a live session holding less than `body` did, others' changes it
   * hadn't taken in yet: `text`, what the page then holds, to be given it.
   */
  onBehind?: (text: string) => void;
};

/**
 * The visual surface: Milkdown over the page body, for bodies the fidelity
 * check (`checkFidelity`) passed. A document unchanged from the text it was
 * given gives that text back byte for byte; once edited, it's written as
 * Markdown again, in the page's line breaks. Milkdown only sees LF. Each
 * such writing is read back (`Writer`), and one that doesn't read as the
 * document it shows goes to `onUnfaithful` as well as out: it's what the
 * page then holds, shown in source mode, so what's saved is what's shown.
 */
export default function VisualSurface(props: VisualSurfaceProps) {
  return (
    <MilkdownProvider>
      <Surface {...props} />
    </MilkdownProvider>
  );
}

const noQueries = new QueryResults();

function Surface({
  initial,
  onChange,
  onEditing,
  links,
  attachments,
  onFiles,
  lineBreak,
  onUnfaithful,
  hold,
  page,
  properties,
  setProperty,
  otherPages,
  queryTable,
  toolbar,
  onComment,
  live,
  onCantShow,
  onCanShow,
  onBehind,
  onWork,
  ref,
}: VisualSurfaceProps) {
  const nodes = use(loadSyntaxNodes());
  // The editor is built once; it reads the latest of these when it needs them.
  const latest = useRef({
    onChange,
    onEditing,
    links,
    attachments,
    onFiles,
    lineBreak,
    onUnfaithful,
    hold,
    page,
    properties,
    setProperty,
    otherPages,
    live,
    onCantShow,
    onCanShow,
    onBehind,
    onWork,
  });
  useLayoutEffect(() => {
    latest.current = {
      onChange,
      onEditing,
      links,
      attachments,
      onFiles,
      lineBreak,
      onUnfaithful,
      hold,
      page,
      properties,
      setProperty,
      otherPages,
      live,
      onCantShow,
      onCanShow,
      onBehind,
      onWork,
    };
  });
  // The runtime of the place it is drawn in, if any, for the editor's whole life.
  const plugins = use(PluginsContext);
  const [host] = useState<VisualHost>(() => ({
    links: () => latest.current.links,
    attachments: () => latest.current.attachments,
    live: new Set(),
    page: () => latest.current.page ?? null,
    plugins: () => plugins,
    queries: new QueryResults(),
    diagrams: new QueryResults(),
    properties: () => latest.current.properties ?? null,
    setProperty: () => latest.current.setProperty ?? null,
    propertyViews: new Set(),
  }));
  // The language shown changed: what the editor drew itself is said again in
  // it, in place, keeping the document, selection, history and any field
  // being typed in. Its label and footnote notes go with this transaction;
  // views it redraws as links change (`live`) draw again; the rest relabel
  // themselves (`onLanguage`).
  const { t } = useT('editor');
  const shownIn = useRef(t);
  useEffect(() => {
    if (shownIn.current === t) return;
    shownIn.current = t;
    editor.current?.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setMeta(languageShown, true));
    });
    for (const view of host.live) view.redraw();
  }, [t, host]);
  // References show the values the frontmatter, and the index for other pages', have now,
  // and plugin blocks the properties.
  useEffect(() => {
    editor.current?.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(propertiesChanged(view.state.tr));
    });
    for (const view of host.propertyViews) view.propertiesChanged();
  }, [properties, otherPages, host]);
  // Each query block's result, drawn under its code where the editor put a place for it.
  const queries = useSyncExternalStore(
    host.queries?.subscribe ?? noQueries.subscribe,
    host.queries?.list ?? noQueries.list,
  );
  // And each diagram, under its code.
  const diagrams = useSyncExternalStore(
    host.diagrams?.subscribe ?? noQueries.subscribe,
    host.diagrams?.list ?? noQueries.list,
  );
  const text = useRef(initial);
  // The editor once it's made, its writer, and the text it was last given,
  // with the document it made of it: an unchanged document gives it back.
  const editor = useRef<Editor | null>(null);
  const writer = useRef<Writer | null>(null);
  // How a plugin's Markdown goes in at the cursor, once the editor's made (`pasting`).
  const inserting = useRef<Insert | null>(null);
  // Where text being checked and files uploading are to go in a document.
  const placing = useRef<((doc: Node) => number[]) | null>(null);
  const origin = useRef<{ markdown: string; doc: Node } | null>(null);
  // Work waiting for idle time, whether an edit is yet to be reported, and
  // when the last was.
  const waiting = useRef<(() => void) | null>(null);
  const edited = useRef(false);
  const reported = useRef(-Infinity);
  // How many edits the source beside it was told the place of (`editedAt`).
  const asked = useRef(0);
  // The last document given to `onUnfaithful`, which is told once of each.
  const told = useRef<Node | null>(null);
  // Focus, and the place to be shown at, asked for before the editor was made.
  const showing = useRef<{ place: EditorPlace | null; focus: () => boolean } | null>(null);
  // What scrolls the text.
  const scroller = useRef<HTMLDivElement | null>(null);
  // Strict Mode makes the editor twice; the last made is the one kept.
  const made = useRef(0);
  // Each text shown, a block at a time or whole, counted, so one checked
  // meanwhile doesn't go in over a later one.
  const changes = useRef(0);
  // In a live session, the binding to its `body`, which its text goes into
  // and comes from (ADR 0015 decision 3), and what's to be undone with it.
  const bound = useRef<{ live: LiveSource; binding: VisualBinding; stops: (() => void)[] } | null>(
    null,
  );
  // Others' bars, and the person's caret going out, while it's bound.
  const [bars] = useState<BarsHost>(() => ({}));

  const viewNow = () => {
    const view = editor.current?.action((ctx) => ctx.get(editorViewCtx));
    return view && !view.isDestroyed ? view : null;
  };
  const docOf = (live: Editor) => live.action((ctx) => ctx.get(editorViewCtx).state.doc);
  // `doc` as the page holds it, ending as the text it was given does, and
  // whether it reads as it shows. Before the page is all read back, the
  // rest is read back now.
  const writing = (write: Writer, doc: Node, given: string) => {
    const final = endsInLine(given);
    write.breaks(lineBreakFor(given, latest.current.lineBreak));
    return { ...write.write(doc, final), page: write.page(doc, final) };
  };
  /**
   * `doc`, read from `markdown` by the editor's parser, or one that shows
   * the same, as a document a change from it made: each top-level block's
   * source is where `read`'s was, for the writer to keep (`Writer.source`).
   */
  const sourceAs = (write: Writer, doc: Node, markdown: string, read: Node, was?: Node) => {
    const spans = spansOf(read);
    if (!spans || spans.length !== doc.childCount) return write.source(null);
    const kept = shownAsRead(doc, was, (i) => read.maybeChild(i) ?? undefined, spans);
    write.source({ doc, text: markdown, spans: inText(markdown, kept) });
  };
  const [surface] = useState(() => ({
    read: (): string => {
      const live = editor.current;
      const given = origin.current;
      const write = writer.current;
      if (!live || !given || !write) return text.current;
      const doc = docOf(live);
      if (doc.eq(given.doc)) return (text.current = given.markdown);
      const now = writing(write, doc, given.markdown);
      // Written as it was given, as an edit undone by retyping it is.
      const was = writing(write, given.doc, given.markdown);
      if (now.page === was.page) return (text.current = given.markdown);
      text.current = now.page;
      if (!now.faithful && told.current !== doc) {
        told.current = doc;
        const page = text.current;
        queueMicrotask(() => latest.current.onUnfaithful?.(page));
      }
      return text.current;
    },
    /** Where the cursor is in the text its writer gives, or null if that can't be told yet. */
    caret: (): number | null => {
      const live = editor.current;
      const write = writer.current;
      const given = origin.current;
      if (!live || !write || !given) return null;
      const markdown = surface.read();
      const { doc, selection } = live.action((ctx) => ctx.get(editorViewCtx).state);
      const at = write.caret(doc, selection.head, endsInLine(given.markdown));
      return at === null ? null : Math.min(at, markdown.length);
    },
    /** Its view, places in it and in the text its writer gives, and what scrolls it; null until it's made. */
    placed: () => {
      const view = viewNow();
      const write = writer.current;
      const given = origin.current;
      if (!view || !write || !given || !scroller.current) return null;
      const places = write.places(view.state.doc, endsInLine(given.markdown));
      return { view, places, scroller: scroller.current };
    },
    editedAt: (): EditEnds => {
      const view = viewNow();
      if (!view) return () => [];
      const { state } = view;
      const { count, ends } = editsSince(state, asked.current);
      asked.current = count;
      return () => {
        const placed = ends.length > 0 && view.state === state ? surface.placed() : null;
        return placed ? ends.map((at) => placed.places.toText(at)) : [];
      };
    },
    /** Whether the lines from `from` to `to` in the document are just so in the text it's to be given too (`Hold.keeps`). */
    kept: (from: number, to: number): boolean => {
      const hold = latest.current.hold;
      if (!hold?.on()) return true;
      const places = surface.placed()?.places;
      if (!places) return false;
      return hold.keeps(places.text, places.toText(from, 'start'), places.toText(to, 'end'));
    },
    place: (cursor = true): EditorPlace | null => {
      const placed = surface.placed();
      // Still being made, it's where it is to be shown.
      return placed ? placeInView(placed, cursor) : (showing.current?.place ?? null);
    },
    /**
     * Keep the cursor, as text goes in around what the person is writing
     * (`stays`): to be called once it's in. Not a selection of cells or a
     * block, which maps as any does.
     */
    staying: (markdown: string, stays: Stays): (() => void) | null => {
      const selection = viewNow()?.state.selection;
      const place = stays && selection instanceof TextSelection ? surface.place() : null;
      if (!stays || !place) return null;
      const to = (at: number) => stays(place.text, at);
      const ends = place.selection && [to(place.selection.anchor), to(place.selection.head)];
      const [anchor, head] = ends ?? [];
      const look = place.look && to(place.look.at);
      // Else as near as what's around it tells.
      const there =
        typeof anchor === 'number' && typeof head === 'number'
          ? {
              ...place,
              text: markdown,
              selection: { anchor, head },
              look: place.look && typeof look === 'number' ? { ...place.look, at: look } : null,
            }
          : place;
      return () => surface.showAt(there, () => false);
    },
    /**
     * Whether text may go in now, the person writing here. Not while they're
     * in a paragraph or line just begun, which would go (`justBegun`), until
     * they write in it or leave the editor, its toolbar and what that opens
     * included; nor while text or files of theirs are on their way into one.
     */
    ready: (): boolean => {
      const view = viewNow();
      if (!view) return true;
      const { doc, selection } = view.state;
      if (placing.current?.(doc).some((at) => justBegun(doc.resolve(at)))) return false;
      if (!selection.empty || !justBegun(selection.$head)) return true;
      const bar = document.getElementById(format.id);
      const here = scroller.current?.parentElement?.contains(document.activeElement);
      return !here && !bar?.querySelector('[aria-expanded=true]');
    },
    /** Show it where `place` says: once it's made, if it isn't yet. */
    showAt: (place: EditorPlace, focus: () => boolean) => {
      const placed = surface.placed();
      if (!placed) return void (showing.current = { place, focus });
      showing.current = null;
      showInView(placed, place, focus, (node) => !!drawnAs(node, host));
    },
    report: () => {
      edited.current = false;
      reported.current = performance.now();
      // In a live session, its blocks go into `body`, and the page holds `body`.
      latest.current.onChange(bound.current?.binding.write() ?? surface.read());
    },
    /**
     * Write and check the document in idle time, a slice at a time,
     * reporting an edit once that's done, at most every `REPORT_MS`.
     */
    later: () => {
      if (waiting.current) return;
      waiting.current = whenIdle((more) => {
        waiting.current = null;
        const live = editor.current;
        const write = writer.current;
        if (!live || !write) return;
        if (!write.prepare(docOf(live), more)) return surface.later();
        if (!edited.current) return;
        const wait = reported.current + REPORT_MS - performance.now();
        if (wait <= 0) return surface.report();
        const timer = setTimeout(() => {
          waiting.current = null;
          surface.later();
        }, wait);
        waiting.current = () => clearTimeout(timer);
      });
    },
    /** Report an edit not yet reported now, as when the page is hidden or left. */
    flush: () => {
      if (!edited.current) return;
      waiting.current?.();
      waiting.current = null;
      surface.report();
    },
    /**
     * Show `markdown`, read whole, changing only what differs so the cursor
     * stays where it was.
     */
    show: (markdown: string, waits = false, stays: Stays = false): true | 'composing' => {
      // A block being composed in waits, if it would change.
      const live = editor.current;
      const next = live?.action((ctx) => ctx.get(parserCtx)(withLf(markdown)));
      const change = live && next && (stays ? replacementBeside : replacement)(docOf(live), next);
      if (waits && live && change) {
        const view = live.action((ctx) => ctx.get(editorViewCtx));
        if (change.some((edit) => composingIn(view, edit.from, edit.to))) return 'composing';
      }
      const back = surface.staying(markdown, stays);
      changes.current++;
      text.current = markdown;
      live?.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        const { doc } = view.state;
        if (!next) return;
        if (change)
          view.dispatch(
            replaceIn(view.state.tr, change, 0, undoesOver(view.state))
              .setMeta(EXTERNAL, true)
              .setMeta('addToHistory', false),
          );
        origin.current = { markdown, doc: view.state.doc };
        if (writer.current) sourceAs(writer.current, view.state.doc, markdown, next, doc);
      });
      back?.();
      surface.later();
      return true;
    },
    /**
     * Show `markdown` by reading again only the top-level blocks it changes,
     * with those beside them (`planBlocks`), checked as a paste is: at once
     * if that's under 1 KB (`BLOCK_TIMED`), else in the check's worker,
     * going in once it's checked, if nothing has gone in meanwhile, or
     * with `atOnce`, not at all. False, and nothing shown, if it must be
     * read whole (`show`), checked first as a page is. The cursor stays where it was, and the change is no
     * edit to undo.
     */
    take: (markdown: string, atOnce = false): boolean | Promise<boolean> => {
      const taking = surface.takeIn(markdown, atOnce, false);
      return taking instanceof Promise ? taking.then((took) => took === true) : taking === true;
    },
    /** `replace`, or false, showing nothing, if that would break into a word being composed. */
    land: (markdown: string, stays: Stays = false): boolean => {
      if (stays && !surface.ready()) return false;
      const took = surface.takeIn(markdown, true, true, stays);
      return took === true || (took === false && surface.show(markdown, true, stays) === true);
    },
    /**
     * `take`, but with `waits`, not while a word is being composed in a
     * block it would replace: then it says so (`'composing'`), showing nothing.
     */
    takeIn: (
      markdown: string,
      atOnce: boolean,
      waits: boolean,
      stays: Stays = false,
    ): Taking | Promise<Taking> => {
      const live = editor.current;
      const write = writer.current;
      const given = origin.current;
      // A paragraph just begun would go: `land` waits for what's written in it.
      const begun = () => !!stays && !surface.ready();
      if (!live || !write || !given || begun()) return false;
      const holds = surface.read();
      const mine = ++changes.current;
      const plan = live.action((ctx) => {
        const { doc } = ctx.get(editorViewCtx).state;
        const { page, runs, spans } = write.layout(doc, endsInLine(given.markdown));
        // Only text it holds as the page does can be compared with it.
        if (page !== holds) return null;
        const parse = ctx.get(parserCtx);
        const made = planBlocks({ doc, page, runs, spans, text: markdown, parse });
        const transform = { parse, serialize: ctx.get(serializerCtx) };
        return made && { ...made, doc, transform };
      });
      if (!plan) return false;
      const go = (kept: boolean): Taking => {
        const now = editor.current;
        if (!kept || !now || mine !== changes.current || docOf(now) !== plan.doc || begun())
          return false;
        const taken = plan.finish();
        if (!taken) return false;
        if (waits) {
          const view = now.action((ctx) => ctx.get(editorViewCtx));
          let from = 0;
          for (let i = 0; i < taken.first; i++) from += plan.doc.child(i).nodeSize;
          let to = from;
          for (let i = taken.first; i < taken.first + taken.count; i++)
            to += plan.doc.child(i).nodeSize;
          if (composingIn(view, from, to)) return 'composing';
        }
        const back = surface.staying(markdown, stays);
        const doc = now.action((ctx) =>
          putIn(ctx.get(editorViewCtx), write, markdown, plan.doc, taken, stays !== false),
        );
        text.current = markdown;
        origin.current = { markdown, doc };
        back?.();
        surface.later();
        return true;
      };
      if (plan.check.length < BLOCK_TIMED) return go(fidelityOf(plan.check, plan.transform).visual);
      if (atOnce) return false;
      // Anything that fails on the way, as a plugin putting it in, is as
      // if it couldn't be taken in so.
      return checkFidelity(plan.check)
        .then((fidelity) => go(fidelity.visual))
        .catch((): Taking => false);
    },
    /**
     * Show `markdown`, checked already, at once: a block at a time if that
     * can be checked at once, else read whole.
     */
    replace: (markdown: string) => {
      if (surface.take(markdown, true) !== true) surface.show(markdown);
    },
    edit: () => {
      edited.current = true;
      latest.current.onEditing?.();
      surface.later();
    },
    /** Focus it, once it's made, if it isn't yet and nothing else has the focus then. */
    focus: () => {
      const view = viewNow();
      if (view) view.focus();
      else showing.current = { place: showing.current?.place ?? null, focus: nothingFocused };
    },
    /**
     * Put `code` as inline code in place of the text selected; with a
     * node, cells or everything selected, at the nearest cursor after it.
     */
    insertCode: (code: string) => {
      editor.current?.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        const { state } = view;
        const mark = state.schema.marks['inlineCode'];
        if (!mark) return;
        const tr = state.tr;
        if (!(state.selection instanceof TextSelection)) {
          tr.setSelection(Selection.near(state.doc.resolve(state.selection.to)));
          // A page with no text anywhere to put it in.
          if (!(tr.selection instanceof TextSelection)) return;
        }
        // In a code block, marks don't hold: the code is text there.
        const inCode = !!tr.selection.$from.parent.type.spec.code;
        const marked = (node: Node | null | undefined) =>
          !inCode && !!node && mark.isInSet(node.marks);
        // Where the code span `$at` is strictly inside ends, if it is in one.
        const spanEnd = ($at: ResolvedPos) => {
          if (!marked($at.nodeBefore) || !marked($at.nodeAfter)) return null;
          let end = $at.parentOffset;
          let offset = 0;
          for (let i = 0; i < $at.parent.childCount; i++) {
            const child = $at.parent.child(i);
            const childEnd = offset + child.nodeSize;
            if (childEnd > $at.parentOffset) {
              if (!marked(child)) break;
              end = childEnd;
            }
            offset = childEnd;
          }
          return $at.start() + end;
        };
        // A cursor or a selection end in a code span puts it after the span,
        // replacing nothing, so no span is cut.
        const { $from: $start, $to: $end } = tr.selection;
        const after = spanEnd($end) ?? $end.pos;
        if (after !== $end.pos || (!tr.selection.empty && spanEnd($start) !== null)) {
          tr.setSelection(TextSelection.create(tr.doc, after));
        }
        // Code beside it would join it into one span: a space keeps them apart.
        const { from, to, $from, $to } = tr.selection;
        const nodes = [
          ...(marked($from.nodeBefore) ? [state.schema.text(' ')] : []),
          state.schema.text(code, inCode ? [] : [mark.create()]),
          ...(marked($to.nodeAfter) ? [state.schema.text(' ')] : []),
        ];
        tr.replaceWith(from, to, nodes);
        const size = nodes.reduce((sum, node) => sum + node.nodeSize, 0);
        tr.setSelection(TextSelection.create(tr.doc, from + size));
        // Typing after it isn't code.
        view.dispatch(tr.removeStoredMark(mark).scrollIntoView());
        view.focus();
      });
    },
    selection: (): string => {
      const live = editor.current;
      const write = writer.current;
      if (!live || !write) return '';
      return selectedMarkdown(
        live.action((ctx) => ctx.get(editorViewCtx).state),
        write,
      );
    },
    insert: (markdown: string) => inserting.current?.(markdown),
  }));
  const [completion] = useState(
    () =>
      new LinkCompletion(
        () => latest.current.links,
        () => surface.read(),
        () => latest.current.properties ?? null,
        () => latest.current.otherPages ?? null,
      ),
  );
  const [format] = useState(() => new FormatWatch());
  // Who hears what Find on page finds, while it searches here.
  const findReport = useRef<((found: Found) => void) | null>(null);
  const [findable] = useState(() =>
    visualFindable(
      () => {
        // None once it's going, as the page closes with the bar open.
        const view = editor.current?.action((ctx) => ctx.get(editorViewCtx));
        return view && !view.isDestroyed ? view : null;
      },
      (report) => (findReport.current = report),
    ),
  );

  const [passages] = useState(() =>
    visualPassages(() => {
      const view = editor.current?.action((ctx) => ctx.get(editorViewCtx));
      return view && !view.isDestroyed ? view : null;
    }),
  );

  // In a session that still takes the person's changes, bound or not yet.
  const inSession = () => {
    const live = latest.current.live;
    return !!live && live.active?.() !== false;
  };
  /**
   * Bind to `live`'s `body`, or to none: the edit not yet in the old one
   * goes in first. Left `leaving` a session, what it hadn't taken in
   * yet is given it as text from outside (`onBehind`). An editor bound as
   * it's made is bound `from` the text it was made from.
   */
  const [bind] = useState(() => (next: LiveSource | null, leaving: boolean, from?: string) => {
    const was = bound.current;
    if (was?.live === next) return;
    if (was) {
      bound.current = null;
      const final = was.binding.write();
      was.binding.destroy();
      for (const stop of was.stops) stop();
      was.live.cursor(null, 'visual');
      const view = viewNow();
      if (view) view.dispatch(setBars(view.state.tr, barDecorations(view.state.doc, [])));
      bars.redraw = undefined;
      bars.moved = undefined;
      if (leaving && final !== surface.read()) latest.current.onBehind?.(final);
    }
    const view = viewNow();
    if (!next || !view || !writer.current) return;
    // Text given before it was bound, still being checked to go in, is
    // the binding's to take now: it goes in no more.
    changes.current++;
    // Typed since the session took the page's text and before it's bound:
    // that goes in as the page's text did, so it's in `body` already. Not
    // as the editor is made: `body` may have moved on from the text it was
    // made from, so the binding puts what was typed in, beside others' changes.
    if (from === undefined && edited.current) {
      waiting.current?.();
      waiting.current = null;
      surface.report();
    }
    const binding = new VisualBinding(
      {
        text: next.text,
        edit: (change) => next.edit(change),
        onBeforeRemote: (listener) => next.onBeforeRemote?.(listener) ?? (() => {}),
        active: () => next.active?.() ?? true,
      },
      {
        written: () => surface.read(),
        take: (markdown) => surface.takeIn(markdown, false, true),
        show: (markdown) => surface.show(markdown, true),
        check: async (markdown) => {
          const fidelity = await checkFidelity(markdown);
          return { visual: fidelity.visual, reason: fidelity.visual ? null : fidelity.reason };
        },
        cantShow: (by, reason) => latest.current.onCantShow?.(by, reason),
        canShow: () => latest.current.onCanShow?.(),
      },
      from,
    );
    const stops: (() => void)[] = [];
    // Others' bars, drawn again as their carets or the text move.
    let drawing: ReturnType<typeof setTimeout> | null = null;
    let drawn = false;
    const draw = () => {
      drawing = null;
      const view = viewNow();
      const write = writer.current;
      const given = origin.current;
      if (bound.current?.binding !== binding || !view || !write || !given) return;
      const { doc } = view.state;
      // Nobody else's caret, and none drawn: nothing to work out.
      if (next.carets().length === 0) {
        if (drawn) view.dispatch(setBars(view.state.tr, barDecorations(doc, [])));
        drawn = false;
        return;
      }
      // Once the writer has the page, as idle time gives it.
      if (!write.ready(doc)) return void (drawing = setTimeout(draw, 200));
      const { runs, spans } = write.layout(doc, endsInLine(given.markdown));
      const mapping = binding.mapping(surface.read());
      const carets = next.carets().flatMap((caret) => {
        const at = resolveIn(next.text, caret.head);
        if (at === null) return [];
        return [{ ...caret, at: mapping ? mapping.toHeld(at) : at }];
      });
      const shown = barsOf(carets, (at) => blockAt(runs, spans, doc.childCount, at));
      view.dispatch(setBars(view.state.tr, barDecorations(doc, shown)));
      drawn = shown.length > 0;
    };
    bars.redraw = () => {
      drawing ??= setTimeout(draw, 50);
    };
    // The person's caret, where the writer puts it in the shared text.
    let sending: ReturnType<typeof setTimeout> | null = null;
    // Tries left for a caret the writer can't place yet, as before it has the page.
    let tries = 0;
    const send = () => {
      sending = null;
      const view = viewNow();
      if (bound.current?.binding !== binding || !view) return;
      if (!view.hasFocus()) return next.cursor(null, 'visual');
      const caret = surface.caret();
      if (caret === null) {
        if (tries-- > 0) sending = setTimeout(send, 200);
        return;
      }
      const at = binding.mapping(surface.read())?.toBody(caret) ?? caret;
      const position = Y.encodeRelativePosition(
        Y.createRelativePositionFromTypeIndex(next.text, Math.min(at, next.text.length)),
      );
      next.cursor({ anchor: position, head: position }, 'visual');
    };
    bars.moved = () => {
      tries = 5;
      sending ??= setTimeout(send, CURSOR_MS);
    };
    stops.push(next.onCarets(() => bars.redraw?.()));
    const composed = () => setTimeout(() => binding.composed(), 0);
    view.dom.addEventListener('compositionend', composed);
    stops.push(() => {
      view.dom.removeEventListener('compositionend', composed);
      if (drawing) clearTimeout(drawing);
      if (sending) clearTimeout(sending);
    });
    bound.current = { live: next, binding, stops };
    bars.redraw();
    if (view.hasFocus()) bars.moved();
  });
  useEffect(() => {
    bind(live ?? null, true);
  }, [bind, live]);
  // Gone with the editor, no longer bound; its last edit went in as it went.
  useEffect(() => () => bind(null, false), [bind]);

  useEditor((root) => {
    const generation = ++made.current;
    const given = text.current;
    // The document as `given` was read, before anything typed.
    let read: Node | undefined;
    const next = visualEditor({
      root,
      plugins: [
        // Its arrow keys, while its list is open, before any other's.
        completion.plugin,
        ...visualPlugins(host, nodes),
        held(() => latest.current.hold?.refuses() ?? false),
        reportEdits(surface.edit),
        pasting(
          () => latest.current.onFiles,
          () => writer.current,
          format.uploads,
          (insert, live) => {
            // Strict Mode's first editor goes after the second is made.
            if (live) inserting.current = insert;
            else if (inserting.current === insert) inserting.current = null;
          },
          () => latest.current.onWork,
          {
            refuses: () => latest.current.hold?.refuses() ?? false,
            lost: (markdown) => latest.current.hold?.lost(markdown),
            keeps: (from, to) => surface.kept(from, to),
            waiting: (places) => void (placing.current = places),
          },
        ),
        ...changeRules,
        unshownFootnotes,
        codeHighlights,
        propertyReferences(
          () => latest.current.properties ?? null,
          () => latest.current.otherPages ?? null,
        ),
        alerts,
        linkKeys(host),
        lineBreakKeys,
        format.plugin,
        formatKeys,
        wrapSelection,
        visualFind(() => findReport.current),
        liveBars(bars),
      ].flat(),
      view: {
        // Read as the view updates, so its label follows the language shown.
        attributes: () => ({
          id: 'page-visual',
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': said('editor.page'),
          spellcheck: 'true',
          class: 'page-body min-h-full px-4 py-3 outline-none',
        }),
      },
    }).config((ctx) => {
      ctx.set(defaultValueCtx, withLf(given));
      ctx.set(editorStateOptionsCtx, (options) => {
        read = options.doc;
        return options;
      });
    });
    next.onStatusChange((status) => {
      if (status === EditorStatus.Created && generation === made.current) {
        editor.current = next;
        const write = next.action(
          (ctx) => new Writer({ parse: ctx.get(parserCtx), serialize: ctx.get(serializerCtx) }),
        );
        writer.current = write;
        // Not the document now: the editor is on the page a moment before
        // this, and what was typed in it then is an edit (#1660).
        const doc = read ?? docOf(next);
        origin.current = { markdown: given, doc };
        // Where each block was read from, as Milkdown read the page (`readingSpans`).
        sourceAs(write, doc, given, doc);
        // Text the session showed while it was being made, which reading it
        // as it is would replace.
        const shown = text.current;
        if (shown !== given && !latest.current.live) surface.replace(shown);
        // Ready for the first edit, written meanwhile.
        else surface.later();
        // In a live session, `body` is what it shows, caught up with by block.
        bind(latest.current.live ?? null, false, given);
        // Focus and a place asked for meanwhile.
        const shows = showing.current;
        showing.current = null;
        if (shows?.place) surface.showAt(shows.place, shows.focus);
        else if (shows?.focus()) surface.focus();
      } else if (status === EditorStatus.OnDestroy && editor.current === next) {
        editor.current = null;
      }
    });
    return next;
  }, []);

  // Its last edit goes out when the page is hidden, as the tab may then be
  // closed, as the source editor's goes out as it's typed.
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === 'hidden') surface.flush();
    };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', surface.flush);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', surface.flush);
    };
  }, [surface]);

  // Its last edit goes out before it's gone, however soon after it, written
  // now. Layout effects end before the editor's own, so it's still there.
  useLayoutEffect(
    () => () => {
      waiting.current?.();
      waiting.current = null;
      if (edited.current) surface.report();
    },
    [surface],
  );

  // Pages, the link table and attachments change as the tree loads and saves land.
  useEffect(() => {
    for (const view of host.live) view.redraw();
    completion.refresh();
  }, [host, completion, links, attachments]);

  useImperativeHandle(
    ref,
    () => ({
      findable,
      passages,
      // In a live session, `body`, its own edit in it: the page holds that,
      // and the binding takes text from it, never from what it's given.
      read: () => bound.current?.binding.write() ?? surface.read(),
      written: surface.read,
      edits: () => {
        const view = viewNow();
        return view ? editsIn(view.state) : 0;
      },
      editedAt: surface.editedAt,
      behind: () => bound.current?.binding.behind ?? false,
      // Text given in a session that has been left is the page's from now
      // on, whatever `body` holds: the binding goes first.
      // In a session not yet bound, as while the editor is made, nothing goes
      // in but by the binding, which starts from the text it was checked on.
      replace: (markdown: string) => {
        if (bound.current?.live.active?.() === false) bind(null, false);
        if (bound.current) bound.current.binding.nudge();
        else if (!inSession()) surface.replace(markdown);
      },
      take: (markdown: string, stays?: Stays) => {
        if (bound.current?.live.active?.() === false) bind(null, false);
        if (bound.current) bound.current.binding.nudge();
        else if (!inSession()) return surface.takeIn(markdown, false, true, stays ?? false);
        return true;
      },
      land: (markdown: string, stays?: Stays) => {
        if (bound.current?.live.active?.() === false) bind(null, false);
        if (bound.current) bound.current.binding.nudge();
        else if (!inSession()) return surface.land(markdown, stays);
        return true;
      },
      focus: surface.focus,
      place: surface.place,
      show: surface.showAt,
      insertCode: surface.insertCode,
      selection: surface.selection,
      insert: surface.insert,
    }),
    [surface, findable, passages],
  );

  // It fills the box the page editor gives it, the toolbar along its top
  // and the text scrolling below. The editable body is at least as tall as
  // what's left, so a click below the text lands in it.
  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-control border border-input bg-background focus-within:ring-2 focus-within:ring-ring">
      <FormatToolbar
        watch={format}
        hold={hold}
        attachments={attachments.listed ?? attachments.list}
        onComment={onComment}
        plugins={toolbar}
      />
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto [&_.milkdown]:h-full [&>[data-milkdown-root]]:h-full"
      >
        <Milkdown />
        <CompletionListbox completion={completion} />
        {queryTable &&
          queries.map(({ key, element, source }) =>
            createPortal(queryTable(source), element, String(key)),
          )}
        {diagrams.map(({ key, element, source }) =>
          createPortal(<DiagramPreview source={source} />, element, String(key)),
        )}
      </div>
    </div>
  );
}
