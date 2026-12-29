import type {
  AttachmentRef,
  LinkablePage,
  MovedPage,
  PropertyData,
  PropertyValue,
  QuoteText,
} from '@wikistow/client';
import type { ReactNode, Ref } from 'react';
import type { OtherPages } from '../other-pages';
import type { Findable } from '../find/findable';
import type { Passages } from '../../comments/passages';
import type { EditorPlace } from './place';
import type { LiveSource } from './source/live';

// An editor surface is one way of editing a page's Markdown body: the
// source editor or the visual one. The draft session around it owns
// everything else (saving, conflicts, attachments, the link table), so a
// surface only edits text and reports it.
//
// The contract:
// - `initial` is the text the surface opens with. It is read once, on
//   mount; later changes from outside (a link renamed by a save, files
//   attached with the button) come through `replace`.
// - `onChange` reports the whole text after the person edits it. It may
//   come late (a visual surface serializes lazily), so the session calls
//   `read()` before it saves for good: flush, lock, leaving the page.
//   A surface whose `onChange` comes late calls `onEditing` at once, so
//   the draft doesn't show as saved meanwhile.
// - The text is the page's exact bytes: a surface keeps what it was given
//   and what was typed, line endings and a missing final newline included.
// - Files pasted or dropped go to `onFiles`, with `place` to put their
//   Markdown where they landed, wherever that is by the time they upload.
//   `place` says whether it could: once the surface has gone (the person
//   switched editors meanwhile), the session adds the Markdown instead.
//   Files pasted or uploaded over a selection replace it only when `place`
//   puts them in, and only if it's still as it was: no file added, `place`
//   is never called, and the text stays as it was. `onFiles` returns a
//   promise that settles once the upload is over, files placed or not;
//   the surface then forgets where they were to go.
//   A paste that has text as well as files is the text, uploading nothing,
//   unless the text is only the files' names, as the macOS Finder pastes.
// - A surface reports its last edit before it unmounts.

export type LineBreak = '\r\n' | '\n';

/** A page's frontmatter (null for none) and body, as the page editor holds them. */
export type MarkdownParts = { frontmatter: string | null; body: string };

/** The line break most of `markdown`'s lines end with, CRLF or LF: the one text added to it takes. */
export function lineBreakOf(markdown: string): LineBreak {
  const crlf = markdown.split('\r\n').length - 1;
  const lf = markdown.split('\n').length - 1 - crlf;
  return crlf > lf ? '\r\n' : '\n';
}

/** The line break text added to `text` takes: its own, or the page's if it has none yet. */
export const lineBreakFor = (text: string, page: LineBreak = '\n') =>
  text.includes('\n') ? lineBreakOf(text) : page;

/** What a surface needs to help with wikilinks, all of it as the session sees it now. */
export type LinkAssist = {
  /** The pages the person can open in the space, or null until the tree loads. */
  pages: readonly LinkablePage[] | null;
  /**
   * The pages a link here may name, as the draft is titled now, or null
   * until the tree loads. Only these are offered after `[[`.
   */
  targets(): ReadonlySet<string> | null;
  /** This page, which `[[#Heading]]` names. */
  selfId: string;
  /** The link table the next save starts from, key → page: the saved one and the picks it will keep. */
  table: ReadonlyMap<string, string>;
  /** Where the pages of entries a move took into another space went (`useMovedLinks`). */
  moved?: ReadonlyMap<string, MovedPage>;
  /** A page's headings, from its current version; empty when it can't be opened. */
  headings(pageId: string): Promise<readonly string[]>;
  /**
   * What `headings` gives now, when it only looks them up in what's here
   * already, as the phone's do in the index the app sent; null while they
   * aren't there yet. With it, a link's headings are never kept: the
   * visual editor asks again each time its options are worked out, so a
   * heading taken away is never offered again (#1355). The source editor,
   * whose list CodeMirror keeps while typing fits it, then offers no other
   * page's headings (#1498). Without it, a link's are kept while its
   * heading is typed, as they may take a while to read (#87).
   */
  headingsNow?: (pageId: string) => readonly string[] | null;
  /** The headings of `markdown`, this page's text as it is now; empty when it can't be read. */
  ownHeadings(markdown: string): Promise<readonly string[]>;
  /**
   * Make a page with this title, next to this one, or null where none can
   * be made. Failures are shown by the session.
   */
  create: ((title: string) => void) | null;
  /**
   * Record that links written `key` mean this page. A page a link here may
   * not name isn't recorded: the link is left as typed, still ambiguous.
   */
  pick(key: string, pageId: string): void;
  /** Ask which page an ambiguous link means. */
  choose(link: { key: string; target: string }): void;
};

/** What a surface needs to show the page's attachments. */
export type AttachmentAssist = {
  /** The page's attachments, as the draft has them now. */
  list: readonly AttachmentRef[];
  /**
   * Those the Attachments panel lists, which the visual editor's picker
   * offers: all of `list` if not given, or all but those something else
   * manages, such as the banner image and the page's icon.
   */
  listed?: readonly AttachmentRef[];
  /** A `blob:` URL of one of them, decrypted here and kept until the vault locks; null if it can't be opened. */
  url(ref: AttachmentRef): Promise<string | null>;
};

/** Call `done` once `upload`, what `onFiles` returned, is over, if it says when. */
export function whenUploaded(upload: Promise<unknown> | void, done: () => void) {
  if (upload instanceof Promise) void upload.then(done, done);
}

export type EditorSurfaceProps = {
  initial: string;
  onChange: (markdown: string) => void;
  /** The person edited, and `onChange` will say so later. */
  onEditing?: () => void;
  links: LinkAssist;
  attachments: AttachmentAssist;
  /**
   * Upload `files`, then `place` their Markdown: a promise that settles once
   * that's over, whether or not anything was placed. Without one, the
   * surface keeps where they go until `place` is called.
   */
  onFiles: (files: File[], place: (markdown: string) => boolean) => Promise<unknown> | void;
  /** The page's line break, its frontmatter's, for text with none of its own yet; LF if not given. */
  lineBreak?: LineBreak;
  /**
   * The page's properties, as its frontmatter has them now, which its
   * references (`` `=key` ``) show and `` `= `` completes; null for none.
   */
  properties?: readonly PropertyData[] | null | undefined;
  /**
   * Set one of the page's properties as the person's edit, as a plugin
   * block's `setProperty` does: the key as written, else the first whose
   * name matches it, else a new one (`propertyKeyFor`), or why it can't be
   * set in place. Absent where nothing may change them.
   */
  setProperty?:
    | ((key: string, value: PropertyValue) => { ok: true } | { ok: false; reason: string })
    | undefined;
  /**
   * The other pages references name (`` `=[[Page]].key` ``), as the
   * editor's search index holds them, which they show and `` `=[[Page]]. ``
   * completes; none until it is built.
   */
  otherPages?: OtherPages | null | undefined;
  /**
   * A query block's result (`wikistow-query`), drawn under its code in the
   * visual editor, for the block's text now; none where nobody sees it.
   */
  queryTable?: ((source: string) => ReactNode) | undefined;
  /** The page edited, which plugin blocks are drawn for; none in an editor nobody sees. */
  page?: { spaceId: string; pageId: string };
  /**
   * Plugins' buttons (`editor.toolbar`): at the end of the visual editor's
   * format toolbar, or in a bar of their own over the source editor, which
   * shows only while it has any.
   */
  toolbar?: ReactNode;
  /**
   * Comment on what the selection quotes (ADR 0014, decision 13): a
   * **Comment** button in the visual editor's format toolbar, where the
   * page takes comments on passages. The source editor has none; its
   * selection holds Markdown markers, not text as it reads.
   */
  onComment?: ((quote: QuoteText) => Promise<void>) | null | undefined;
  /**
   * The page's body in its live session, which both editors bind to (ADR
   * 0015 decision 3): the source editor as text, the visual editor by
   * block. None outside one.
   */
  live?: LiveSource | null | undefined;
  /**
   * Told of work it starts that changes its text only once it's done, as
   * the visual editor's check of a long paste or drop before it goes in:
   * the promise settles once it's over, whether or not anything went in.
   * The page editor counts it (`pending`, `settled`).
   */
  onWork?: ((work: Promise<unknown>) => void) | undefined;
  ref?: Ref<EditorSurfaceHandle>;
};

/**
 * Where a place in what the visual editor shows, `written`, is in the text
 * going in, or null if that can't be told; false if the person isn't writing.
 */
export type Stays = false | ((written: string, place: number) => number | null);

/** Where in a text the person's edits end, worked out only if asked: it takes reading their blocks. */
export type EditEnds = () => readonly number[];

export type EditorSurfaceHandle = {
  /** The text as the surface holds it now, read afresh. */
  read(): string;
  /** The visual editor's: the text of what it shows, which in a live session may be behind what `read` gives. */
  written?(): string;
  /**
   * The page editor's: its frontmatter, as Properties holds it, and its
   * body, as the editor holds it, apart. A live session's document keeps
   * them apart too, so text typed in the body that reads like frontmatter
   * stays in the body (ADR 0015 decision 2).
   */
  parts?(): MarkdownParts;
  /** The page editor's: show these parts, as `replace` shows the whole text. */
  replaceParts?(parts: MarkdownParts): void;
  /**
   * Show `markdown` instead, keeping the cursor where it can. `onChange` isn't
   * called. In split, for the source, `ends` says it's what the person edited
   * in the visual side, and where in it each edit ends (`editedAt`).
   */
  replace(markdown: string, ends?: EditEnds): void;
  /**
   * The visual editor's: where in its text each edit the person made since
   * this was last asked ends, for the source beside it.
   */
  editedAt?(): EditEnds;
  /**
   * Show `markdown` instead, as `replace` does, if it can read it a block at
   * a time, checked as it goes, as the visual editor can; false, showing
   * nothing, if it must be read whole, checked first as a page is. What's
   * slow to check is checked off the page's thread, and goes in once it is,
   * as the promise says, unless other text went in meanwhile, or the person
   * edited it. `'composing'`, showing nothing, if that would break into a
   * word being composed with an input method. With `stays`, as the person is
   * writing there, the cursor stays where that says, or just after what it was after, not after
   * what's put in beside it.
   */
  take?(markdown: string, stays?: Stays): boolean | 'composing' | Promise<boolean | 'composing'>;
  /**
   * The visual editor's: show `markdown`, checked already, as `replace` does,
   * or false, showing nothing, if that would break into a word being composed,
   * or, with `stays`, take away a paragraph the person has just begun.
   */
  land?(markdown: string, stays?: Stays): boolean;
  /** The visual editor's: how many edits the person has made in it. */
  edits?(): number;
  /** In a live session, whether others' changes wait to be shown: only the visual editor's ever do. */
  behind?(): boolean;
  /**
   * The page editor's: whether work is under way that changes its text
   * only once it's done, which `read()` doesn't hold yet and `replace`
   * would lose: a long paste or drop the visual editor checks before it goes
   * in, or files being added before their links go in.
   */
  pending?(): boolean;
  /**
   * The page editor's: make `change`, which gives it another size at once,
   * each editor showing what it did after: its cursor's line, or the first
   * in sight, at the height it was.
   */
  keepPlace?(change: () => void): void;
  /** The page editor's: settles once no such work is under way, what starts meanwhile included. */
  settled?(): Promise<void>;
  /** Focus it. */
  focus(): void;
  /**
   * An editor's: where the person is in it, for another to be shown there
   * (`show`), and with `cursor` false, as they never put one in it, only
   * what they're looking at; null while it can't tell, as it's being made.
   */
  place?(cursor?: boolean): EditorPlace | null;
  /**
   * An editor's: put its cursor or selection where `place` says, or, where
   * it can't show the same, the cursor at the nearest place in the same
   * block, and scroll there: once it's made, if it isn't yet. It changes no
   * text, so it's no edit, to save or undo. Focused then if `focus`, asked
   * at that moment, says so.
   */
  show?(place: EditorPlace, focus: () => boolean): void;
  /**
   * Put `code` as inline code where the cursor is, in place of what's
   * selected, and focus there, the cursor after it. Reported as an edit.
   */
  insertCode?(code: string): void;
  /** What is selected, as Markdown with LF line breaks, or `''` at a cursor (a plugin's `selection`). */
  selection?(): string;
  /**
   * Put `markdown` in place of what's selected as the person's edit, and
   * focus there, the cursor after it: the source inserts it, the visual
   * editor reads it as a paste, its blocks whole (a plugin's `insert`).
   */
  insert?(markdown: string): void;
  /** Find on page in it, once it's there (#276). */
  findable?: Findable;
  /** Its text, for comments on passages: the visual editor's only (ADR 0014, decision 5). */
  passages?: Passages;
};
