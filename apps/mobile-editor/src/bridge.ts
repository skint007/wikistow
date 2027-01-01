import type {
  QuoteText,
  AttachmentRef,
  IndexedLink,
  LinkablePage,
  PagePayload,
  PropertyData,
} from '@wikistow/client';
import type { Theirs } from '@/page/merge/merge-model';
import type { PluginSet } from './plugins/phone-runtime';
import { AppPicker } from './app-picker';

/**
 * The pages of the page's space as the phone's search index holds them, as
 * this person may see them now, which the editor's query tables and
 * references to other pages read; and the space's folders, which a query's
 * `from` names; and each page's headings, which `[[Page#` offers. Only
 * what those read: no page's text.
 */
export type IndexOpening = {
  pages: {
    pageId: string;
    revisionId: string;
    parentId: string | null;
    folderIds: string[];
    path: (string | null)[];
    draft: boolean;
    restored?: boolean;
    unpublished: boolean;
    title: string;
    properties: PropertyData[];
    links: IndexedLink[];
    updated: string | null;
    /**
     * Its headings, as the reader names them (`PageIndex.headings`), for
     * `[[Page#` (#1355); null while the app hasn't read them yet, as it
     * reads them after the index is built, and sends the index again then.
     */
    headingNames: string[] | null;
  }[];
  /** The space's folders, or null when the app couldn't load its tree. */
  folders: { id: string; parentId: string | null; name: string | null }[] | null;
};

/** What the app opens the editor on. */
export type Opening = {
  page: { spaceId: string; pageId: string };
  /** The draft's title, as typed if it was. */
  title: string;
  markdown: string;
  attachments: AttachmentRef[];
  /**
   * The draft's cover as saved (its `wikistow.cover` extension), whose
   * files (its banner, its icon) the Attachments panel leaves out, as the
   * web's draft view does (`coverOf`).
   */
  cover: unknown;
  /** The pages a wikilink may name, or null until the app has them. */
  pages: LinkablePage[] | null;
  /** The page's link table, key → page. */
  table: [string, string][];
  /** The pages a link here may name, as the draft is titled (`draftLinkTargets`), or null until the app has them. */
  targets: string[] | null;
  /** Whether a page can be made here for a link to one that doesn't exist. */
  canCreate: boolean;
  /**
   * The folder the page is in as the space's tree has it (null at the top),
   * whose pages' keys Add property suggests; absent while the tree doesn't list it.
   */
  parentId?: string | null | undefined;
  /** The language the app shows, as the web names it. */
  language: string;
  /** The draft revision opened, which plugins are told is shown (#1270). */
  revision?: string | undefined;
  /** The palette the app shows (`data-theme`), as the web names it (#1263). */
  palette: string;
  /** A plugin theme's stylesheet over it (#1270), after the editor's styles. */
  theme?: string;
};

/** From the app. */
export type ToEditor =
  | { type: 'open'; opening: Opening }
  /** The app's palette changed while the editor is open. */
  | { type: 'look'; palette: string; theme?: string }
  /** An image the editor asked for, as a `data:` address, or null if it can't be shown. */
  | { type: 'attachment'; id: string; url: string | null }
  /** Say the text as it is now (`text`), as before leaving: an edit may not have been said yet. */
  /**
   * `settled`: work under way goes in first, files being added too; or with
   * `pastes`, only a long paste still being checked, as whatever saves or
   * keeps all of the text reads it: leaving, Lock, Sign out and recovery.
   */
  | { type: 'read'; id: number; settled?: boolean | 'pastes' }
  /** Take no edits while `on`, as while leaving saves what was said. */
  | { type: 'hold'; on: boolean }
  /** A file the editor gave (`upload`), added to the page, or null if it couldn't be. */
  | { type: 'uploaded'; id: number; ref: AttachmentRef | null }
  /** What links may name now, and the table the next save starts from, as after a page was made or a link picked. */
  | {
      type: 'links';
      pages: LinkablePage[] | null;
      targets: string[] | null;
      table: [string, string][];
      canCreate: boolean;
      parentId?: string | null | undefined;
    }
  /** A diagram the editor asked for (`drawInApp`): its SVG, or why it didn't draw. */
  | { type: 'diagram'; id: number; svg: string }
  | { type: 'diagram'; id: number; error: string }
  /** The pages of the space as the phone's index holds them, for queries and references (`IndexOpening`). */
  | { type: 'index'; index: IndexOpening | null; failed?: boolean }
  /**
   * Merge the person's own (`yours`, its text as the editor holds it once
   * this comes) with `theirs`, a draft saved meanwhile, from `base`, the
   * draft the text is based on (ADR 0013, decision 2): shown in place of
   * the editor until saved (`merged`) or cancelled (`mergeCancelled`).
   * `who` saved theirs.
   */
  | {
      type: 'merge';
      base: PagePayload;
      yours: PagePayload;
      theirs: PagePayload;
      who: Theirs;
    }
  /**
   * Show only a merge, with no editor (#1274): an assistant's approved edit
   * (`yours`, named `assistant`) merged onto the draft saved since
   * (`theirs`, saved by `who`), from `base`, the draft it was made on, as
   * the web's chat opens **Merge…**. Answered with `merged`, or
   * `mergeCancelled` when the person cancels.
   */
  | {
      type: 'mergeOnly';
      base: PagePayload;
      yours: PagePayload;
      theirs: PagePayload;
      who: Theirs;
      assistant: string;
      attachments: AttachmentRef[];
      language: string;
      palette: string;
      theme?: string;
    }
  /**
   * Whether files are chosen in the app's picker (`choose`), not the page's
   * own, whose choice goes with the page as the vault locks (#1891).
   */
  | { type: 'appPicker'; on: boolean }
  /**
   * Files chosen in the app's picker, by the app's keys: for the `choose`
   * it answers, none if none were chosen; with no `id`, chosen before the
   * vault locked, for the end of the page. The app counts them as being
   * added from here, until the page's `adding` with `on` false.
   */
  | { type: 'chosen'; id: number | null; keys: number[] }
  /** Open Find on page over the editor, as the web's page menu does. */
  | { type: 'find' }
  /**
   * Whether the toolbar offers **Comment** on what's selected (#1259): for
   * an editor online, as the web's draft view offers it.
   */
  | { type: 'commentable'; on: boolean }
  /** The app has taken a `comment`: the toolbar's Comment may be pressed again. */
  | { type: 'commented'; id: number }
  /** The plugins to run, or null for none (#1270): approved, turned on, their files read. */
  | { type: 'plugins'; set: PluginSet | null }
  /** The app's answer to a plugin's call (`plugin`), or its refusal. */
  | { type: 'pluginAnswer'; id: number; value: unknown }
  | { type: 'pluginAnswer'; id: number; error: { code: string; message: string } }
  /**
   * The cover as changed in the app's cover sheet (#1244), its
   * `wikistow.cover` extension: the files it shows leave the Attachments
   * panel, and one it no longer shows comes back to it. `added` is the
   * image uploaded for it (#1363), one of the draft's files from now on.
   */
  | { type: 'cover'; cover: unknown; added?: AttachmentRef[] }
  /**
   * A plugin's change to the draft (#1270), which the app saves as the
   * person's next edit, once the editor took it (`revised`): only while the
   * text is still `from`, as the app read it, with no paste still being
   * checked; then shown in place, and said back as an edit, so it is the
   * last the app hears of the text.
   */
  | { type: 'revise'; id: number; from: string; title?: string; markdown?: string };

/** To the app. */
export type FromEditor =
  | { type: 'ready' }
  /** `plugin`: a plugin's change said back (`revise`), not the person's typing. */
  | { type: 'changed'; markdown: string; plugin?: boolean }
  /** The title as typed, said with each change, as the web's title field saves it. */
  | { type: 'title'; title: string; plugin?: boolean }
  /** Take this file out of the page's list (the Attachments panel's Remove). */
  | { type: 'remove'; id: string }
  /** The space's pages are wanted, as for Add property's key suggestions (`PropertyKeys.load`). */
  | { type: 'wantIndex' }
  /**
   * A link waits for the page's headings: the index is wanted, and the
   * page's are read before the rest the app is still reading (#1355).
   */
  | { type: 'wantHeadings'; pageId: string }
  | { type: 'attachment'; id: string }
  /**
   * The text as it is now, for the app's `read`, with the title as typed,
   * and what was typed in an open merge's Edit… (`typedPlaces`), which
   * only the editor's page holds until the merge is saved (#1290).
   */
  | {
      type: 'text';
      id: number;
      markdown: string;
      title: string;
      places: { place: string; text: string }[];
    }
  /** Whether the editor took a plugin's change (`revise`): false if its text moved meanwhile. */
  | { type: 'revised'; id: number; ok: boolean }
  /** A file the person chose, to add to the page (`uploaded`); its bytes in base64. */
  | { type: 'upload'; id: number; name: string; mediaType: string; data: string }
  /** One chosen in the app's picker, which the app reads itself (`chosen`). */
  | { type: 'upload'; id: number; key: number }
  /** Open the app's picker for files to add to the page (`appPicker`), answered with `chosen`. */
  | { type: 'choose'; id: number }
  /** A file the person chose that isn't sent: too large (`tooLarge`), or not now, as one that couldn't be read. */
  | { type: 'fileRefused'; name: string; tooLarge: boolean }
  /** Files being added (`on`), until their links are in and said (`off`), which leaving waits for. */
  | { type: 'adding'; on: boolean }
  /** Links written `key` mean this page (`LinkAssist.pick`, or the chooser). */
  | { type: 'pick'; key: string; pageId: string }
  /** Make a page with this title, next to this one, for a link to it (`LinkAssist.create`). */
  | { type: 'create'; title: string }
  /** Draw a Mermaid diagram in the app's diagram frame, in `look`'s colours (`drawInApp`). */
  | { type: 'diagram'; id: number; source: string; look: unknown }
  /** The person typed in a merge shown on its own (`mergeOnly`): someone using the app, for locking when idle. */
  | { type: 'activity' }
  /** The merge the person reviewed, to save on top of theirs: the editor holds its text now. */
  | { type: 'merged'; payload: PagePayload }
  /**
   * The merge was cancelled, couldn't be worked out (`failed`), or files
   * were still going into the editor (`changed`): the editor is back as it was.
   */
  | { type: 'mergeCancelled'; why: 'failed' | 'changed' | null }
  /**
   * **Save merged draft** saved nothing: the editor's text changed beneath
   * the merge. The merge stays as it is, to copy from or cancel.
   */
  | { type: 'mergeRefused' }
  /**
   * **Comment** in the toolbar, on what the selection quotes (`onComment`):
   * the app saves the draft, so the version the quote names holds its text,
   * and opens the page's comments with it (`commented` once done).
   */
  | { type: 'comment'; id: number; quote: QuoteText }
  /**
   * A plugin asks the host for `call` with `args` (#1270), as the page's
   * runtime asks for it, never the plugin's own frame: answered with
   * `pluginAnswer`, checked against its page access there.
   */
  | {
      type: 'plugin';
      id: number;
      pluginId: string;
      version: string;
      call: string;
      args: unknown[];
    };

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(text: string): void };
    /** The app calls this with each message, as JSON (`post` in its `EditScreen`). */
    wikistowReceive?: (text: string) => void;
  }
}

export function send(message: FromEditor) {
  window.ReactNativeWebView?.postMessage(JSON.stringify(message));
}

const listeners = new Set<(message: ToEditor) => void>();
window.wikistowReceive = (text) => {
  const message = JSON.parse(text) as ToEditor;
  for (const listener of listeners) listener(message);
};

export function listen(take: (message: ToEditor) => void): () => void {
  listeners.add(take);
  return () => {
    listeners.delete(take);
  };
}

/** Each image asked for once, answered by the app. */
const images = new Map<string, Promise<string | null>>();
const answers = new Map<string, (url: string | null) => void>();
listen((message) => {
  if (message.type !== 'attachment') return;
  answers.get(message.id)?.(message.url);
  answers.delete(message.id);
});

export function imageUrl(id: string): Promise<string | null> {
  let found = images.get(id);
  if (!found) {
    found = new Promise((resolve) => answers.set(id, resolve));
    images.set(id, found);
    send({ type: 'attachment', id });
  }
  return found;
}

const uploads = new Map<number, (ref: AttachmentRef | null) => void>();
let uploadsAsked = 0;
listen((message) => {
  if (message.type !== 'uploaded') return;
  uploads.get(message.id)?.(message.ref);
  uploads.delete(message.id);
});

/** `bytes` as base64, in slices, as a large file would overflow one call. */
function base64(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

/**
 * The largest file added, as the app takes it: a public link's file
 * (25 MB, `MAX_FILE_BYTES`) less what sealing it adds.
 */
export const FILE_LIMIT = 25 * 1024 * 1024 - 40;

/** The files chosen in the app's picker (#1891). */
export const appPicker = new AppPicker(send);
listen((message) => {
  if (message.type === 'chosen') appPicker.chosen(message);
});

/**
 * Add `file` to the page through the app, which seals and uploads it; null
 * if it couldn't be. One too large isn't read at all, and one that can't
 * be read is said to the app, which tells the person.
 */
export async function upload(file: File): Promise<AttachmentRef | null> {
  const key = appPicker.keyOf(file);
  if (key !== undefined) {
    const id = (uploadsAsked += 1);
    const answered = new Promise<AttachmentRef | null>((resolve) => uploads.set(id, resolve));
    send({ type: 'upload', id, key });
    return answered;
  }
  if (file.size > FILE_LIMIT) {
    send({ type: 'fileRefused', name: file.name, tooLarge: true });
    return null;
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    send({ type: 'fileRefused', name: file.name, tooLarge: false });
    return null;
  }
  const id = (uploadsAsked += 1);
  const answered = new Promise<AttachmentRef | null>((resolve) => uploads.set(id, resolve));
  send({
    type: 'upload',
    id,
    name: file.name,
    mediaType: file.type || 'application/octet-stream',
    data: base64(bytes),
  });
  return answered;
}

const drawings = new Map<
  number,
  { resolve: (svg: string) => void; reject: (error: Error) => void }
>();
let drawingsAsked = 0;
listen((message) => {
  if (message.type !== 'diagram') return;
  const waiting = drawings.get(message.id);
  drawings.delete(message.id);
  if ('svg' in message) waiting?.resolve(message.svg);
  else waiting?.reject(new Error(message.error));
});

/**
 * A Mermaid diagram drawn in the app's diagram frame, which the reader's
 * share: its SVG text, or an error saying why not, Mermaid's reason or one
 * of the frame's (`notLoaded`, `tooLong`, `failed`, `locked`).
 */
export function drawInApp(source: string, look: unknown): Promise<string> {
  const id = (drawingsAsked += 1);
  const drawn = new Promise<string>((resolve, reject) => drawings.set(id, { resolve, reject }));
  send({ type: 'diagram', id, source, look });
  return drawn;
}

const pluginCalls = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();
let pluginCallsAsked = 0;
listen((message) => {
  if (message.type !== 'pluginAnswer') return;
  const waiting = pluginCalls.get(message.id);
  pluginCalls.delete(message.id);
  if (!waiting) return;
  if ('error' in message) {
    const error = new Error(message.error.message);
    // As the SDK's `PluginError`, which goes by its name and code (`hasInstance`).
    error.name = 'PluginError';
    Object.assign(error, { code: message.error.code });
    waiting.reject(error);
  } else waiting.resolve(message.value);
});

/**
 * Ask the app to do `call` for the plugin `from` names, at the version that
 * runs here (#1270, #1394): its answer, or its refusal as a `PluginError`.
 * Null is the page's own call.
 */
export function askApp(
  from: { id: string; version: string } | null,
  call: string,
  args: unknown[],
): Promise<unknown> {
  const id = (pluginCallsAsked += 1);
  const answered = new Promise<unknown>((resolve, reject) =>
    pluginCalls.set(id, { resolve, reject }),
  );
  try {
    send({
      type: 'plugin',
      id,
      pluginId: from?.id ?? '',
      version: from?.version ?? '',
      call,
      args,
    });
  } catch {
    // What no message can carry, as a cycle: nothing a host call takes.
    pluginCalls.delete(id);
    const error = Object.assign(new Error('Invalid arguments or ID'), { code: 'invalid' });
    error.name = 'PluginError';
    return Promise.reject(error);
  }
  return answered;
}
