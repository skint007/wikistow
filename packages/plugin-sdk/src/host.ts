/*
 * What WikiStow gives a plugin: plain data and typed operations, never the
 * app's own client objects or keys. The same interface reaches app plugins
 * directly and scripts through their worker's messages.
 */

/** The host interface's major version this SDK builds against. */
export const PLUGIN_API = 1;

/** JSON, as a plugin's page data holds it. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export type PageRef = { spaceId: string; pageId: string };

/** A folder, or the top of a space for `folderId: null`. */
export type FolderRef = { spaceId: string; folderId: string | null };

/** A page or folder, for moving. */
export type NodeRef = { spaceId: string; id: string };

/** One version of a page, as the person can read it. */
export type PageVersion = PageRef & {
  folderId: string | null;
  title: string;
  /** The whole Markdown, frontmatter included. */
  markdown: string;
  /** Its revision, the `base` for saving a draft on top of it. */
  revision: string;
  /** Editors read drafts; readers only ever get published versions. */
  version: 'draft' | 'published';
  /** The page's `plugin.<id>` data, or null. */
  data: Json | null;
};

/** What a folder holds, by the names the person can open (null where they can't). */
export type FolderEntry =
  | { kind: 'folder'; spaceId: string; folderId: string; name: string | null }
  | { kind: 'page'; spaceId: string; pageId: string; title: string | null };

/**
 * A folder or page in a space's tree, with the folder it is in: null at
 * the top of the space, or a folder outside the plugin's access, which
 * isn't listed.
 */
export type TreeEntry = FolderEntry & { parentId: string | null };

export type SearchResult = PageRef & { title: string; draft: boolean };

/**
 * A page as the person's search index holds it (`index`, `query`): the
 * version they see, as `read` gives it, without its text.
 */
export type PageRow = {
  page: PageRef;
  title: string;
  /** The folder it is directly in, or null at the top of the space, as a `tree` entry's `parentId`. */
  folderId: string | null;
  /**
   * The names of the folders it is in, outermost first, as far up as the
   * plugin can read: null for a name that can't be opened.
   */
  path: (string | null)[];
  /**
   * Its tags, from its `tags` property and Obsidian's older `tag`, as a
   * query's `from: '#tag'` finds them: each
   * text, number or `true`/`false` in it as text, without a `#` before it,
   * once each, as first written.
   */
  tags: string[];
  /** Its properties, as a block on it gets them (`BlockProps.properties`). */
  properties: Readonly<Record<string, PropertyValue>>;
  /** The version indexed, as `read` gives it: the draft for an editor, else the publication. */
  revision: string;
  /** The version indexed is a draft readers don't see, as in `SearchResult`. */
  draft: boolean;
  /**
   * When that version was saved, as an ISO 8601 time in UTC
   * (`2026-11-13T09:30:00.000Z`): when the server took it, as the server
   * says, which its author didn't sign. For a version saved on this device,
   * this device's clock once the server took it, which may later give way
   * to the server's own time for it. A change still waiting on the device
   * keeps the time of the version it was made on, which `revision` names.
   * Null when the app doesn't know yet. Missing in an app older than it.
   */
  updated?: string | null;
};

/**
 * A query over one space's pages, as a `wikistow-query` block says it: each
 * part is what its block's line holds after `from:`, `where:`, `sort:`
 * and `limit:`, and reads as there. A part may not hold a line break.
 */
export type PageQuery = {
  spaceId: string;
  /** A folder's path, such as `Recipes/Soups`, taking the folders under it too, or one `#tag`. The whole space if left out. */
  from?: string | undefined;
  /**
   * Conditions joined by commas, all of which must hold: `tried = true, servings >= 2`.
   * `saved` (or Dataview's `file.mtime`) is when the version was saved, `PageRow.updated`, compared as a date: `saved > 2026-01-01`.
   * `=` and `!=` take a date to the precision it is written with: `saved = 2026-11-13` is any time that day, `saved = 2026-11-13T09:30Z` any in that minute.
   * `<` and `>=` compare with the start of that day or minute, `<=` and `>` with its end: `saved <= 2026-11-13` includes all of that day, and `saved > 2026-11-13` starts the next.
   * A date written without a zone is UTC: `saved = 2026-11-13 20:30 +11:00` for a time in another zone.
   * `updated` is a property like any other.
   */
  where?: string | undefined;
  /**
   * A property name, `title` or `saved` (or `file.mtime`), then `asc` or `desc`: `cook_time desc`, `saved desc`.
   * `saved` sorts by `PageRow.updated`, as a date, a page whose time isn't known last. As they come if left out.
   */
  sort?: string | undefined;
  /** From 1 to `QUERY_LIMIT`; 100 if left out. */
  limit?: number | undefined;
};

/** The most rows a query lists. */
export const QUERY_LIMIT = 500;

/** What a query found: its rows, up to its limit, and how many pages it found in all. */
export type PageQueryResult = { rows: PageRow[]; total: number };

/** A change to a page: what isn't named stays as it is. */
export type PageChange = {
  title?: string | undefined;
  markdown?: string | undefined;
  data?: Json | null | undefined;
};

/** One page's change in a batch (`saveDrafts`): the page, the revision read, and what changes. */
export type DraftChange = PageChange & { page: PageRef; base: string };

/**
 * How one page of a batch went: saved, with its new version, or not, with
 * the code and message `saveDraft` would have failed with.
 */
export type DraftResult =
  | { page: PageRef; ok: true; version: PageVersion }
  | { page: PageRef; ok: false; code: PluginErrorCode; message: string };

/** The most pages one batch saves (`saveDrafts`) or trashes (`trash`): a query's most rows. */
export const BATCH_LIMIT = 500;

/** The most moves one `relink` call makes. */
export const RELINK_LIMIT = 100;

/**
 * Links pointing at a page, or at one of its headings, pointed elsewhere
 * (`relink`). With `from.heading`, the links to that heading go to
 * `to.page`, at `to.heading` if given, else at the page itself. Without
 * it, every link to `from.page` goes to `to.page`: a link to one of its
 * headings keeps that heading, and a link to the page itself goes to
 * `to.heading` if given. Both pages are in one space.
 */
export type LinkMove = {
  from: { page: PageRef; heading?: string | undefined };
  to: { page: PageRef; heading?: string | undefined };
};

/** The page operations, each checked against the plugin's page access. */
export interface Pages {
  /** The draft where the person edits the page, else its published version. */
  read(page: PageRef): Promise<PageVersion>;
  /**
   * The folders and pages directly in a folder, or at the top of a space,
   * in the order the sidebar lists them: the folder's own order, or by name,
   * folders first.
   */
  list(folder: FolderRef): Promise<FolderEntry[]>;
  /**
   * Every folder and page of a space the plugin can read, in one call, as
   * the app's own tree shows them: with what was made on this device and
   * not sent yet, and offline, what this device keeps. They come in the
   * order the sidebar lists them with every folder open: each folder
   * followed by what is in it, each in its folder's order. Empty where it
   * can read nothing there. Missing (undefined) in an app older than it; in
   * a script it is always there, and such an app stops the script that
   * calls it.
   */
  tree?(spaceId: string): Promise<TreeEntry[]>;
  /**
   * Pages within the plugin's access whose text matches, best first. Words
   * may come with filters on properties, as in the app's search: `tag:soup`,
   * `status:"in progress"`.
   */
  search(text: string, options?: { limit?: number | undefined }): Promise<SearchResult[]>;
  /**
   * Every page of a space the plugin can read, with its properties
   * (`PageRow`), by title: from the person's search index, the one query
   * tables read, never by reading the pages again. Pages it can't read
   * aren't in it, and their folders' names aren't either. Empty where it
   * can read nothing there. The first call may wait while the index is
   * built. `index.changed` says when it changed. Missing (undefined) in an
   * app older than it; in a script it is always there, and such an app
   * stops the script that calls it.
   */
  index?(spaceId: string): Promise<PageRow[]>;
  /**
   * The pages a `wikistow-query` block of `query` would list, among those
   * `index` gives: in the folder or with the tag `from` names, meeting
   * every condition of `where`, sorted, up to `limit`. A folder is found
   * among those the plugin can read. Fails with `invalid`, its message
   * saying why as the block would, for a query that doesn't read or can't
   * run. Missing (undefined) in an app older than it, as `index` is.
   */
  query?(query: PageQuery): Promise<PageQueryResult>;
  create(
    folder: FolderRef,
    page: { title: string; markdown?: string | undefined; data?: Json | undefined },
  ): Promise<PageVersion>;
  createFolder(parent: FolderRef, name: string): Promise<FolderRef>;
  /**
   * Save a new draft on top of `base`, the revision read. Fails with
   * `conflict` if someone saved since; nothing is merged or retried. Fails
   * with `unsupported` while the person's own edits of the draft wait on
   * their device, not sent yet: read the page again once they are, and save
   * on that revision.
   */
  saveDraft(page: PageRef, change: PageChange & { base: string }): Promise<PageVersion>;
  /**
   * Save many drafts as one write against the plugin's writes a minute, up
   * to `BATCH_LIMIT`, each as `saveDraft` saves it. Every page must be
   * within its `write` access, or nothing is saved (`not-granted`). They
   * are saved one at a time, about one a second, under the server's own
   * limits, so a long batch takes a while. One that fails, such as with
   * `conflict`, doesn't stop the rest: each page's result says how it
   * went, in the order given. Missing (undefined) in an app older than it;
   * in a script it is always there, and such an app stops the script that
   * calls it.
   */
  saveDrafts?(changes: DraftChange[]): Promise<DraftResult[]>;
  /** Move a page or folder where nobody's access changes. */
  move(node: NodeRef, parent: FolderRef): Promise<void>;
  /**
   * Move pages to the trash, once the person agrees, asked once for them
   * all in a prompt listing each page: true once they are in it, false if
   * the person said no. Only pages within its `write` access, up to
   * `BATCH_LIMIT`, in spaces the person owns (only owners delete), else
   * nothing is asked or trashed (`not-granted`, `forbidden`). Their owners
   * restore them from Trash for 30 days, as for pages deleted in the app.
   * Counts as one write. Missing (undefined) in an app older than it, as
   * `saveDrafts` is.
   */
  trash?(pages: PageRef[]): Promise<boolean>;
  /**
   * Point the links to a page, or to one of its headings, elsewhere
   * (`LinkMove`), such as after moving a heading's section into a page of
   * its own: in the pages of that space linking there, as the person's
   * search index finds them, `from.page` itself included. Only a body's
   * `[[…]]` links change, their own text (`|text`) kept. It saves each
   * page it changes as `saveDrafts` does, as one write, and gives each
   * one's result; a page linking there outside its `write` access is left
   * as it is, its result `not-granted`, and one it can't open is listed
   * with why. Pages it can't read aren't named, and their links stay as
   * they are: give it access to every page that may link there. A page
   * that holds no such link isn't listed. Up to `RELINK_LIMIT` moves, all in one space. Missing
   * (undefined) in an app older than it, as `saveDrafts` is.
   */
  relink?(moves: LinkMove[]): Promise<DraftResult[]>;
}

/**
 * The page a command was run on or a panel shows, which needs no page
 * access: the person chose it.
 */
export interface PageHandle {
  readonly page: PageRef;
  /**
   * The version the person is looking at. In the draft view what is typed
   * is saved first, a save this plugin isn't told of.
   */
  read(): Promise<PageVersion>;
  /**
   * In the draft view, change the draft as the person's own edit: what is
   * typed is saved first, and the editor opens the result. Null elsewhere.
   */
  readonly edit: ((change: PageChange) => Promise<PageVersion>) | null;
  /**
   * In the draft view, the editor at the person's cursor. Null elsewhere,
   * and null or missing (undefined) in an app older than it.
   */
  readonly editor?: EditorCursor | null | undefined;
}

/**
 * Where the person is in the draft view's editor: in split, the side they
 * were in last. Text in and out has LF line breaks; what goes in takes the
 * page's own.
 */
export interface EditorCursor {
  /** What is selected, as Markdown, or `''` at a cursor. */
  selection(): Promise<string>;
  /**
   * Put `markdown` in place of the selection, or at the cursor, as the
   * person's own edit: it can be undone, and saves as typing does. The
   * source editor inserts the text; the visual editor reads it into the
   * page, as a paste does, except that anything but a single paragraph
   * goes in as whole blocks, splitting the text at the cursor, so a block
   * put after some text stays a block. It counts as a write, as `edit` does.
   */
  insert(markdown: string): Promise<void>;
}

export type Command = {
  /** Unique within the plugin. */
  id: string;
  title: string;
  /**
   * Runs on the page shown: from the page toolbar's Plugins menu, the
   * command palette, or the keyboard shortcut the person gave it in the
   * plugin's pane in Settings → Installed (a plugin can't choose one).
   */
  run(context: { page: PageHandle }): void | Promise<void>;
};

export type PluginEvents = {
  /** The person opened a page, or the version shown changed. */
  'page.shown': { page: PageRef; revision: string; version: 'draft' | 'published' };
  /** This app saved a draft, by the editor or another plugin, never this one. */
  'draft.saved': { page: PageRef; revision: string };
  /**
   * The search index changed, for pages the plugin can read in `spaceIds`:
   * what `index` and `query` give there may have changed. Told as the
   * index takes in a change, made on this device or told by the server,
   * as query tables redraw, and as the person changes the plugin's page
   * access there. While a plugin listens, the index is kept up to date. An
   * app older than it refuses it: app code gets `unsupported`, and a script
   * that listens is stopped.
   */
  'index.changed': { spaceIds: string[] };
};

/** One event, with its payload. */
export type PluginEvent = {
  [E in keyof PluginEvents]: { event: E; payload: PluginEvents[E] };
}[keyof PluginEvents];

/**
 * Where the person is in the app. A page's `version` is the one shown,
 * missing while the page opens or where it can't. `other` is anywhere
 * else, with the space where that is one of a space's own pages (its
 * members or groups).
 */
export type AppLocation =
  | { kind: 'space'; spaceId: string }
  | { kind: 'folder'; spaceId: string; folderId: string }
  | {
      kind: 'page';
      spaceId: string;
      pageId: string;
      version?: PageVersion['version'] | undefined;
    }
  | { kind: 'plugin'; pluginId: string; viewId: string }
  | { kind: 'other'; spaceId?: string | undefined };

/**
 * Where `host.app.navigate` goes: a space, a folder, a page (its draft or
 * publication, else the one the app opens), one of the plugin's own
 * `app.view`s, or the plugin's own pane in Settings → Installed with its
 * settings open.
 */
export type Destination =
  | { kind: 'space'; spaceId: string }
  | { kind: 'folder'; spaceId: string; folderId: string }
  | { kind: 'page'; spaceId: string; pageId: string; version?: PageVersion['version'] | undefined }
  | { kind: 'plugin'; viewId: string }
  | { kind: 'settings' };

/** A space the plugin has page access in. */
export type SpaceSummary = {
  spaceId: string;
  /** Null where it can't be read. */
  name: string | null;
  /** Its emoji, or null for one without. The app may show an image or a symbol instead. */
  icon: string | null;
};

/** What app code gets as `host.app`: where the person is, and the way elsewhere. */
export interface AppAccess {
  readonly location: {
    get(): AppLocation;
    /** Called as the location changes, as `location.changed` handlers are. */
    subscribe(listener: (location: AppLocation) => void | Promise<void>): Disposer;
  };
  /**
   * Go there, as a link would. Fails with `invalid` for a malformed ID, and
   * for a kind of destination the app doesn't know, as an app older than
   * `settings` answers for that one.
   */
  navigate(to: Destination): Promise<void>;
  readonly spaces: {
    /** The spaces the plugin has any page access in, as the app lists them. */
    list(): Promise<SpaceSummary[]>;
  };
  /**
   * Draw `markdown` into `element` as the app's reader draws a page's
   * text: wikilinks, blocks, math, diagrams and the rest, with `page`'s
   * files and links. A `PageVersion` names the version whose files it
   * shows; a bare `PageRef`, the version shown of that page, else its
   * latest publication, else its draft. Frontmatter shows as the page's
   * properties. Where the plugin can't read `page`, a note says so
   * instead. Returns what undoes it.
   */
  renderMarkdown(
    element: HTMLElement,
    markdown: string,
    options: { page: PageRef | PageVersion },
  ): Disposer;
}

/** App code's events: every plugin's, and where the person is. */
export type AppEvents = PluginEvents & {
  /** The person went elsewhere in the app, or the version shown of a page changed. */
  'location.changed': AppLocation;
};

/** One of app code's events, with its payload. */
export type AppEvent = {
  [E in keyof AppEvents]: { event: E; payload: AppEvents[E] };
}[keyof AppEvents];

export type Disposer = () => void;

/**
 * A plugin's settings: a JSON object of the person's choices, kept for
 * their account, encrypted with their plugin approvals, so the same on
 * each of their devices.
 */
export type Settings = { [key: string]: Json };

/** The most a plugin's settings may hold, as UTF-8 JSON. */
export const SETTINGS_LIMIT = 16 * 1024;

/**
 * A plugin's settings for the person (`host.settings`). Each value of a key
 * the manifest's `settings` declares has that field's type; `get` gives a
 * declared key's `default` while none is set, or while the value set no
 * longer fits its field. Other keys hold any JSON.
 */
export interface PluginSettings {
  get(): Promise<Settings>;
  /**
   * Replace them all. Fails with `too-large` past `SETTINGS_LIMIT`, and
   * `invalid` for a value that isn't JSON or doesn't fit its declared field.
   */
  set(settings: Settings): Promise<void>;
  /** Set the top-level keys `patch` names, keeping the rest; what it gives is `get`'s answer after. */
  update(patch: Settings): Promise<Settings>;
  /**
   * Called with `get`'s answer whenever they change, by this plugin or in
   * Settings. Another device's changes reach it at the next unlock, as it
   * starts again and reads them.
   */
  on(event: 'changed', handler: (settings: Settings) => void | Promise<void>): Disposer;
}

/** What every plugin gets. */
export interface Host {
  /** The host interface version. */
  readonly api: number;
  readonly pluginId: string;
  readonly pages: Pages;
  readonly commands: { register(command: Command): Disposer };
  readonly events: {
    on<E extends keyof PluginEvents>(
      event: E,
      handler: (event: PluginEvents[E]) => void | Promise<void>,
    ): Disposer;
  };
  /**
   * The person's settings for this plugin. Missing (undefined) in an app
   * older than it; in a script it is always there, and such an app stops
   * the script that uses it.
   */
  readonly settings?: PluginSettings | undefined;
  /** Aborted when the plugin unloads, the vault locks or the person signs out. */
  readonly signal: AbortSignal;
}

/**
 * A view: draw into `element`, which the host owns, and return what undoes
 * it. `reactView` makes one from a React component.
 */
export type View<Props> = (element: HTMLElement, props: Props) => (() => void) | void;

/** What a view in one of a page's places is given: the page shown. */
export type PageViewProps = { page: PageHandle };
export type PanelProps = PageViewProps;

/** What a plugin page (`app.view`) is given. */
export type AppViewProps = {
  /** Leave the plugin page for a page in the app. */
  openPage: (page: PageRef) => void;
};

/**
 * What a settings section is given: the plugin's settings, as
 * `host.settings` reaches them. Missing (undefined) in an app older than it.
 */
export type SettingsViewProps = { settings?: PluginSettings | undefined };

/** What a titlebar button is given: nothing yet. */
export type TitlebarViewProps = Record<string, never>;

/** What a view drawing the rail (`rail`) is given: nothing; `host.app` lists spaces and navigates. */
export type RailViewProps = Record<string, never>;

/**
 * What a view drawing a space's page tree (`space.sidebar`) is given: the
 * space, and what `host.pages.tree` gives for it. It is drawn again when
 * the tree changes.
 */
export type SpaceSidebarProps = { spaceId: string; tree: TreeEntry[] };

/**
 * What a view drawing the text of a page as read (`page.reader`) is
 * given: the page shown, and its text as shown, after its frontmatter,
 * with what was changed while reading it, such as a task ticked. It is
 * drawn again when they change.
 */
export type PageReaderProps = { page: PageHandle; markdown: string };

/** What a view drawing a space's home (`space.home`) is given: the space. */
export type SpaceHomeProps = { spaceId: string };

/**
 * What a view drawing a folder's page (`folder.view`) is given: the folder,
 * and what is directly in it, as `host.pages.list` gives it. It is drawn
 * again when they change.
 */
export type FolderViewProps = {
  folder: { spaceId: string; folderId: string };
  entries: FolderEntry[];
};

/**
 * What a view drawing the search dialog's results (`search.results`) is
 * given: what was typed, and the app's own results for it, best first, at
 * most 50. It is drawn again as they change. `host.pages.search` searches
 * the same pages, for a view that ranks its own.
 */
export type SearchResultsProps = { query: string; results: SearchResult[] };

/** The info string of a fenced block a plugin claims: `plugin:<id>/<block>`. */
export const blockLanguage = (pluginId: string, type: string) => `plugin:${pluginId}/${type}`;

/** The plugin and block type a fence's info string claims, or null for any other fence. */
export function claimedBlock(language: string): { pluginId: string; type: string } | null {
  const match = /^plugin:([a-z][a-z0-9-]{1,39})\/([a-z][a-z0-9-]{0,39})$/.exec(language);
  return match?.[1] && match[2] ? { pluginId: match[1], type: match[2] } : null;
}

/** A scalar in a page's properties: text, a number, `true` or `false`, or `null` for an empty value. */
export type PropertyScalar = string | number | boolean | null;

/** A property's value: a scalar, or a list of scalars and lists of scalars. */
export type PropertyValue =
  | PropertyScalar
  | readonly (PropertyScalar | readonly PropertyScalar[])[];

/** What a block's view is given. */
export type BlockProps = {
  /** The fence's text, as the page holds it: the block's settings and saved values. */
  source: string;
  /** The page it is in. */
  page: PageRef;
  /**
   * In the visual editor, replace the block's text as the person's own
   * edit, which the draft saves; the view isn't drawn again for it. Null in
   * the reader, where values the person enters stay in the view.
   */
  setSource: ((source: string) => void) | null;
  /**
   * The page's properties, as the page shows them now: each top-level key
   * of its frontmatter, as written, with its value. A value that is
   * neither a scalar nor a list of them, such as a nested map, is its
   * source text. Empty for a page without frontmatter, and null for one
   * whose frontmatter doesn't read as properties. The view is drawn again
   * when they change, except for a change it made itself (`setProperty`).
   * Missing (undefined) in an app older than it: treat that as unknown.
   */
  properties?: Readonly<Record<string, PropertyValue>> | null | undefined;
  /**
   * Set one of the page's properties, changing only that value's
   * characters in its frontmatter: the key as written, else the first key
   * whose name matches it as `` `=key` `` does (case, `_`, `-` and spaces
   * alike), else a new key at the block's end. `key` follows the
   * template-variable rule (a letter or digit, then letters, digits,
   * spaces, `_` and `-`). Each `=key` on the page, and on others as
   * `` `=[[Page]].key` ``, follows it.
   *
   * In the visual editor it is the person's own edit to the draft. In the
   * reader it is for an editor who can publish the page, on its latest
   * publication, while the draft has no changes: shown at once, and
   * published with the page's other changes once they pause (as a task
   * ticked there is), or left out with a note if it no longer applies by
   * then. Null anywhere else. Throws `PluginError` with `invalid` for a key
   * or value that can't be set, or, in the editor, a value that can't be
   * changed in place, such as one on several lines. Call it as a value is
   * committed, on blur or Enter, not on each key. Missing (undefined) in
   * an app older than it, which can't set properties.
   */
  setProperty?: ((key: string, value: PropertyValue) => void) | null | undefined;
};

/**
 * A block a plugin draws in place of a fence it claims (`blocks` in its
 * manifest), in the reader and the visual editor: `plugin:<id>/<type>`,
 * and each bare language its manifest's `fences` gives the type, such as
 * `dataview`. Without the plugin the fence is ordinary code.
 */
export type Block = { type: string; view: View<BlockProps> };

/** What a claimed span's view is given. */
export type InlineProps = {
  /** The span's text after `plugin:<id>/<type> `, as the reader reads it: a line break is a space. */
  text: string;
  /** The page it is in. */
  page: PageRef;
  /**
   * In the visual editor, make `text` the span's text as the person's own
   * edit, which the draft saves; the view isn't drawn again for it. Null in
   * the reader, where a span changes the page's properties only.
   */
  setText: ((text: string) => void) | null;
  /**
   * The page's properties, as a block's (`BlockProps.properties`): the
   * view is drawn again when they change, except for its own change.
   * Missing (undefined) in an app older than it: treat that as unknown.
   */
  properties?: Readonly<Record<string, PropertyValue>> | null | undefined;
  /**
   * Set one of the page's properties, as a block's `setProperty` does and
   * under its rules: the person's own edit in the visual editor; in the
   * reader, for an editor who can publish, while the draft has no changes,
   * published with the page's other changes made while reading. Null
   * anywhere else. Missing (undefined) in an app older than it.
   */
  setProperty?: ((key: string, value: PropertyValue) => void) | null | undefined;
};

/**
 * Inline code a plugin draws in place of a span it claims (`inline` in its
 * manifest), written `` `plugin:<id>/<type> <text>` ``, in the reader and
 * the visual editor. The page's text never changes for it, and without the
 * plugin the span is ordinary inline code.
 */
export type Inline = { type: string; view: View<InlineProps> };

const CLAIMED_INLINE = /^plugin:([a-z][a-z0-9-]{1,39})\/([a-z][a-z0-9-]{0,39})(?: (.*))?$/s;

/**
 * The plugin, type and text an inline code span claims, from its code (as
 * Markdown reads it, between the backticks), or null for any other code.
 */
export function claimedInline(
  code: string,
): { pluginId: string; type: string; text: string } | null {
  const match = CLAIMED_INLINE.exec(code);
  return match?.[1] && match[2]
    ? { pluginId: match[1], type: match[2], text: (match[3] ?? '').replace(/\r\n?|\n/g, ' ') }
    : null;
}

/**
 * The Markdown of a span `pluginId` claims, of `type` holding `text`, with
 * enough backticks around it for the backticks in it: for a page's text,
 * or to insert where the person is typing.
 */
export function inlineSpan(pluginId: string, type: string, text: string): string {
  const one = text.replace(/\r\n?|\n/g, ' ');
  const code = one === '' ? `plugin:${pluginId}/${type}` : `plugin:${pluginId}/${type} ${one}`;
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  // A backtick at the end would close the span early; a space each side is read away.
  const pad = code.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${code}${pad}${fence}`;
}

/*
 * Blocks a script fills in (#260): the script declares fields and outputs,
 * the host draws them as a form, and each output's `calculate` runs in the
 * script's worker. The fence's text holds a `<field>: <value>` line per
 * field; outputs are never stored.
 */

/**
 * A number, entered as text: a value outside `min`–`max`, or not a number,
 * is shown as invalid. With `slider`, it is drawn as a slider from `min` to
 * `max`, which it then needs, moving by `step` (1 if not given, and no
 * more than `max` − `min`), with its value beside it: a value between its
 * steps is shown as invalid, and a `default` must be one of them. An app older than `slider` and `step` refuses a field
 * with either.
 */
export type NumberField = {
  type: 'number';
  label: string;
  /** Used while the fence has no line for the field. Without one, it must be entered. */
  default?: number | undefined;
  min?: number | undefined;
  max?: number | undefined;
  /** Drawn as a slider, which needs `min` below `max`. */
  slider?: boolean | undefined;
  /** How far the slider moves at a time, more than 0: only with `slider`. */
  step?: number | undefined;
  /** A property the field shows and sets (`BoundField`). */
  property?: string | undefined;
};

/** One line of text. */
export type TextField = {
  type: 'text';
  label: string;
  default?: string | undefined;
  /** A property the field shows and sets (`BoundField`). */
  property?: string | undefined;
};

/**
 * A toggle, on or off: written `true` or `false` (in any case), and off
 * while it has no line and no `default`, or an empty value. Its value is a
 * boolean. An app older than it refuses the block.
 */
export type BooleanField = {
  type: 'boolean';
  label: string;
  default?: boolean | undefined;
  /** A property the field shows and sets (`BoundField`), as `true` or `false`. */
  property?: string | undefined;
};

/** One of a choice field's options: `value` is what is written, `label` what the person sees. */
export type ChoiceOption = { value: string; label: string };

/**
 * One of `options`, picked from a menu (1 to 50 of them, each value its
 * own, on one line, with no space at either end). A value that isn't one
 * of them, or none without a `default`, is shown as invalid. Its value is
 * the option's `value`. An app older than it refuses the block.
 */
export type ChoiceField = {
  type: 'choice';
  label: string;
  options: readonly ChoiceOption[];
  /** One of the options' values. */
  default?: string | undefined;
  /** A property the field shows and sets (`BoundField`), as text. */
  property?: string | undefined;
};

/**
 * A day, picked with the browser's date input and written `YYYY-MM-DD`, as
 * a page's date properties are. A value with a time after the day (a
 * property's `2026-11-18T09:30`) keeps its time when the day changes. Its
 * value is the day, `YYYY-MM-DD`; anything else is shown as invalid. An app
 * older than it refuses the block.
 */
export type DateField = {
  type: 'date';
  label: string;
  /** A day, `YYYY-MM-DD`. Without one, it must be entered. */
  default?: string | undefined;
  /** A property the field shows and sets (`BoundField`), as its date text. */
  property?: string | undefined;
};

/*
 * A field with `property` is bound to that page property, named by the
 * template-variable rule, as `setProperty` takes it: it shows the
 * property's value when the page has one, else its fence line or default,
 * and sets the property, never its fence line, once a valid value is
 * committed (blur or Enter; a toggle or choice as it's picked, a slider as
 * it's let go), as a number for a number field and `true` or `false` for a
 * boolean. Where the page can't change (`setProperty` is null), a value
 * entered stays in the form.
 */

export type BlockField = NumberField | TextField | BooleanField | ChoiceField | DateField;

/** What an output shows. Numbers must be finite. */
export type OutputValue = number | string;

/** What a valid field holds: a boolean field's is a boolean, the others' as their outputs. */
export type FieldValue = OutputValue | boolean;

/** The fields' values, typed by their declarations: a choice's is one of its options' values. */
export type FieldValues<Fields extends Record<string, BlockField>> = {
  readonly [Id in keyof Fields]: Fields[Id] extends NumberField
    ? number
    : Fields[Id] extends BooleanField
      ? boolean
      : Fields[Id] extends { type: 'choice'; options: readonly { value: infer Value }[] }
        ? Value
        : Fields[Id] extends TextField | DateField
          ? string
          : // A field of several kinds: a boolean only if one of them is a toggle.
            [Extract<Fields[Id], BooleanField>] extends [never]
            ? OutputValue
            : FieldValue;
};

/**
 * What an output's `calculate` reads: every field, and the other outputs by
 * their IDs. Reading a field that is missing or invalid, or an output that
 * failed, fails this output too; outputs that read each other in a loop
 * show that they do.
 */
export type CalculateValues<Fields extends Record<string, BlockField>> = FieldValues<Fields> &
  // Booleans among them only where a field is one, so other blocks' outputs read as before.
  Readonly<
    Record<
      string,
      [Extract<Fields[keyof Fields], BooleanField>] extends [never] ? OutputValue : FieldValue
    >
  >;

export type BlockOutput<Fields extends Record<string, BlockField>> = {
  label: string;
  /** Given the same values, give the same answer: it runs again whenever they change. One second at most. */
  calculate(
    values: CalculateValues<Fields>,
    context: { page: PageRef },
  ): OutputValue | Promise<OutputValue>;
};

/**
 * A block a script declares (`blocks` in its manifest claims its type).
 * Field and output IDs are `[A-Za-z][A-Za-z0-9_]*`, shared between the
 * two, and name the fence's lines: keep them once pages use them.
 */
export type ScriptBlock<Fields extends Record<string, BlockField>> = {
  type: string;
  fields: Fields;
  outputs: Record<string, BlockOutput<Fields>>;
};

/**
 * A claimed span a script declares (`inline` in its manifest claims its
 * type): one field, drawn by the app in the line of text, bound to a page
 * property. The span's text names the property, such as `reviewed` in
 * `` `plugin:<id>/toggle reviewed` ``; a span with no text is bound to the
 * field's own `property`. The field shows the property's value (its
 * `default` while the page has none) and sets it as a block's bound field
 * does, once a value typed in is committed; where the page can't change,
 * a value entered stays in the field. A span whose text isn't a property
 * name, or that has none and whose field names none, shows as invalid. Its
 * `label` names the control for screen readers, or the property its text
 * names does. An app older than it refuses the script.
 */
export type ScriptInline = { type: string; field: BlockField };

/** What a script gets: `Host`, and blocks and spans it fills in. */
export interface ScriptHost extends Host {
  /** Every page operation: the SDK in the script sends each, `tree` too, whatever the app knows. */
  readonly pages: Required<Pages>;
  /** Its settings: the SDK in the script sends these too, whatever the app knows. */
  readonly settings: PluginSettings;
  readonly blocks: {
    register<const Fields extends Record<string, BlockField>>(block: ScriptBlock<Fields>): Disposer;
  };
  /** A span the app draws as one field bound to a property (`ScriptInline`). */
  readonly inline: { register(inline: ScriptInline): Disposer };
}

/**
 * Where an app plugin's interface can go beside the app's own, each with
 * what it registers there (`id` is unique within the plugin and region).
 * Several plugins in one place show in the order Settings lists them, then
 * in the order each registered. Each place is shown at every window size;
 * `REGIONS` says where each goes on a phone. A plugin's CSS may hide the
 * app's own content through its `data-region`; the regions in
 * `Replacements` can be drawn in its place instead.
 */
export type Regions = {
  /** A sheet beside the page, opened from its toolbar's Plugins menu, like History. */
  'page.panel': { id: string; title: string; view: View<PageViewProps> };
  /** In the page's toolbar, before the Plugins menu: keep it to a button or two. */
  'page.toolbar': { id: string; view: View<PageViewProps> };
  /**
   * In the draft view, in the editor's format toolbar (a bar of its own
   * over the source editor): keep it to a button or two. Its view's
   * `page.editor` is set.
   */
  'editor.toolbar': { id: string; view: View<PageViewProps> };
  /** Above the page's text, under its banner. */
  'page.header': { id: string; view: View<PageViewProps> };
  /** Below the page's text. */
  'page.footer': { id: string; view: View<PageViewProps> };
  /** Beside the page's text, under its contents, where the page is wide enough; below it elsewhere. */
  'page.aside': { id: string; view: View<PageViewProps> };
  /** A page of the plugin's own in the app's main area. */
  'app.view': { id: string; title: string; view: View<AppViewProps> };
  /**
   * A navigation item in the rail, opening the plugin's `app.view` whose
   * `id` is `opens`. `icon` is one or two characters, such as an emoji;
   * without it, the title's first letter.
   */
  rail: { id: string; title: string; icon?: string | undefined; opens: string };
  /** A section of Settings, under Plugins. */
  'settings.section': { id: string; title: string; view: View<SettingsViewProps> };
  /**
   * In the desktop app's titlebar, before its menu: a small button or two,
   * which the view names for screen readers. Not in the browser, which has
   * no titlebar of its own.
   */
  'app.titlebar': { id: string; view: View<TitlebarViewProps> };
};

/**
 * The regions an app plugin can draw in place of the app's own part, with
 * `host.ui.replace(region, { id, view })`, where its manifest's `replaces`
 * names them (ADR 0011). One view draws each: the first installed (folder
 * installs first on the desktop) whose plugin the person hasn't turned
 * back to the app's own there. It
 * draws only where the plugin has page access, the app's own part showing
 * elsewhere. A view that throws, or returns having drawn nothing, gives
 * the region back to the app's own part, with a note naming the plugin.
 * In safe mode every region is the app's own.
 */
export type Replacements = {
  /** The rail of spaces and links, at every size. Safe mode is the way back to Settings. */
  rail: { id: string; view: View<RailViewProps> };
  /**
   * A space's page tree and its filter, at every size (on a phone, in the
   * navigation drawer), in a space the plugin can read all of. The space's
   * name and menu and New page above it stay the app's.
   */
  'space.sidebar': { id: string; view: View<SpaceSidebarProps> };
  /** What a space shows with no page open. */
  'space.home': { id: string; view: View<SpaceHomeProps> };
  /** A folder's page. */
  'folder.view': { id: string; view: View<FolderViewProps> };
  /**
   * The text of a page as read, its published version: the page's card,
   * title, cover, toolbar and properties stay the app's.
   */
  'page.reader': { id: string; view: View<PageReaderProps> };
  /**
   * The search dialog's results, for a word search: its box, and the
   * commands that `>` lists, stay the app's. Open a result with
   * `host.app.navigate`, which closes the dialog.
   */
  'search.results': { id: string; view: View<SearchResultsProps> };
};

/** Every region: one plugins add to (`Regions`), or one they can replace (`Replacements`). */
export type RegionName = keyof Regions | keyof Replacements;

/** What the README's table says of a region. */
export type RegionInfo = {
  /** `add`: plugins' views show beside the app's own. `replace`: one plugin's view can show in its place. */
  policy: 'add' | 'replace';
  /** What `host.ui.register` takes there, as it is written; null where it takes only `host.ui.replace`. */
  registers: string | null;
  /** Where it shows. */
  where: string;
  /** Where it shows on a phone. */
  phone: string;
};

/**
 * Every region, in the README's order, with what its table says of it. The
 * app draws each one through `Place` (`packages/ui/src/plugins/places.tsx`),
 * and a test checks the README against this.
 */
export const REGIONS = {
  rail: {
    policy: 'replace',
    registers: '{ id, title, icon?, opens }',
    where:
      "A rail item opening the plugin's `app.view` named `opens`; replaced, the whole rail, its view getting `{}`",
    phone: 'In the navigation drawer',
  },
  'space.sidebar': {
    policy: 'replace',
    registers: null,
    where:
      "A space's page tree, under its name and New page; its view gets `{ spaceId, tree }`, what `host.pages.tree` gives",
    phone: 'In the navigation drawer',
  },
  'app.view': {
    policy: 'add',
    registers: '{ id, title, view }',
    where: 'A page of its own in the main area; its view gets `openPage(page)`',
    phone: 'The same',
  },
  'space.home': {
    policy: 'replace',
    registers: null,
    where: 'What a space shows with no page open (Pick a page); its view gets `{ spaceId }`',
    phone: 'The same',
  },
  'folder.view': {
    policy: 'replace',
    registers: null,
    where: "A folder's page; its view gets `{ folder, entries }`, what `host.pages.list` gives",
    phone: 'The same',
  },
  'page.reader': {
    policy: 'replace',
    registers: null,
    where:
      'The text of a page as read, under its title and properties; its view gets `{ page, markdown }`',
    phone: 'The same',
  },
  'search.results': {
    policy: 'replace',
    registers: null,
    where:
      "The search dialog's results, under its box, for a word search (not `>`'s commands); its view gets `{ query, results }`, the app's own results",
    phone: 'The same',
  },
  'page.toolbar': {
    policy: 'add',
    registers: '{ id, view }',
    where: "The page's toolbar, before the Plugins menu",
    phone: 'The same; keep it to a button',
  },
  'editor.toolbar': {
    policy: 'add',
    registers: '{ id, view }',
    where:
      "The editor's format toolbar, in the draft view (a bar of its own over the source editor); its view's `page.editor` is set",
    phone: 'The same; keep it to a button',
  },
  'page.header': {
    policy: 'add',
    registers: '{ id, view }',
    where: "Above the page's text, under the banner",
    phone: 'The same',
  },
  'page.footer': {
    policy: 'add',
    registers: '{ id, view }',
    where: "Below the page's text",
    phone: 'The same',
  },
  'page.aside': {
    policy: 'add',
    registers: '{ id, view }',
    where: 'Beside the text, under its contents, where the page card is 960px wide or more',
    phone: 'Below the page',
  },
  'page.panel': {
    policy: 'add',
    registers: '{ id, title, view }',
    where: 'A sheet opened from the Plugins menu',
    phone: 'The same',
  },
  'settings.section': {
    policy: 'add',
    registers: '{ id, title, view }',
    where:
      "In the plugin's settings dialog, opened by **Settings** in its pane in Settings → Installed, after the fields its manifest declares; its view gets `{ settings }`, what `host.settings` gives",
    phone: 'The same',
  },
  'app.titlebar': {
    policy: 'add',
    registers: '{ id, view }',
    where:
      "The desktop app's titlebar, before its menu: a small button or two, which the view names for screen readers",
    phone: 'Not in the browser, which has no titlebar of its own',
  },
} as const satisfies {
  readonly [R in RegionName]: RegionInfo & {
    policy: R extends keyof Replacements ? 'replace' : 'add';
    registers: R extends keyof Regions ? string : null;
  };
};

/**
 * The `data-region` attributes a plugin's CSS can style the app through,
 * each with what it marks, in the README's order. A test checks the README
 * and the app's own attributes against this.
 */
export const DATA_REGIONS = {
  app: 'The whole window',
  titlebar: "The desktop app's titlebar",
  rail: 'The rail',
  topbar: "The phone's top bar",
  main: 'Beside the rail',
  sidebar: "A space's page tree",
  folder: "A folder's page",
  page: 'The page card',
  'page.cover': 'Its banner',
  'page.toolbar': 'Its toolbar',
  'page.body': 'The text and its aside',
  'page.content': "The page's column: header, title, text, footer",
  'page.header': "Plugins' views above the text, only while a plugin fills it",
  'page.footer': "Plugins' views below the text, only while a plugin fills it",
  'page.aside': "The contents and plugins' views beside the text, only while a plugin fills it",
  'editor.toolbar': "Plugins' buttons in the editor's format toolbar, only while a plugin fills it",
  'app.view': "A plugin's page",
  settings: 'Settings',
  workshop: 'The plugin workshop',
  'whats-new': "What's new",
  'safe-mode': 'The safe mode banner',
} as const;

const regionsWhere = (keep: (info: RegionInfo) => boolean) =>
  new Set<string>(
    Object.entries(REGIONS).flatMap(([name, info]: [string, RegionInfo]) =>
      keep(info) ? [name] : [],
    ),
  );
const ADDED = regionsWhere(({ registers }) => registers !== null);
const REPLACEABLE = regionsWhere(({ policy }) => policy === 'replace');

/** Whether `name` is a region plugins add to, for checking what a plugin asks for. */
export const isRegion = (name: string): name is keyof Regions => ADDED.has(name);

/** Whether `name` is a region a plugin can replace. */
export const isReplaceable = (name: string): name is keyof Replacements => REPLACEABLE.has(name);

/** What an app plugin gets beyond `Host`. */
export interface AppHost extends Host {
  /**
   * Its events, and `location.changed`, which an app older than it lacks:
   * it fails there, so call `app.location.subscribe` instead.
   */
  readonly events: {
    on<E extends keyof AppEvents>(
      event: E,
      handler: (event: AppEvents[E]) => void | Promise<void>,
    ): Disposer;
  };
  /** Where the person is, and the way elsewhere. Missing (undefined) in an app older than it. */
  readonly app?: AppAccess | undefined;
  readonly ui: {
    register<R extends keyof Regions>(region: R, contribution: Regions[R]): Disposer;
    /**
     * Draw `region` in place of the app's own part (`Replacements`): one its
     * manifest's `replaces` names, else `invalid`; `unsupported` for one this
     * app can't replace. Registering it again replaces the view before.
     * Missing (undefined) in an app older than it.
     */
    replace?<R extends keyof Replacements>(region: R, replacement: Replacements[R]): Disposer;
  };
  /** Draw a block type the manifest claims; `invalid` for one it doesn't. */
  readonly blocks: { register(block: Block): Disposer };
  /** Draw an inline code type the manifest's `inline` claims; `invalid` for one it doesn't. */
  readonly inline: { register(inline: Inline): Disposer };
}

export type PluginErrorCode =
  /** Outside the plugin's page access, or more than it was given. */
  | 'not-granted'
  /** The person can't do it there, or it would change who can read. */
  | 'forbidden'
  | 'not-found'
  /** Someone saved since the base revision. */
  | 'conflict'
  | 'too-large'
  /** The vault is locked. */
  | 'locked'
  | 'rate-limited'
  | 'timeout'
  /** The plugin was disabled, updated or removed meanwhile. */
  | 'unloaded'
  | 'unsupported'
  | 'invalid'
  | 'failed';

/**
 * A refusal or failure from the host. Each plugin bundles its own copy of
 * the SDK, so `instanceof` goes by its name and code rather than by class:
 * an error from the app's copy is one too.
 */
export class PluginError extends Error {
  readonly code: PluginErrorCode;

  static override [Symbol.hasInstance](value: unknown): boolean {
    return (
      value instanceof Error &&
      value.name === 'PluginError' &&
      'code' in value &&
      typeof value.code === 'string'
    );
  }

  constructor(code: PluginErrorCode, message: string) {
    super(message);
    this.name = 'PluginError';
    this.code = code;
  }
}
