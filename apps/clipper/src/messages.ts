// What the popup and the background say to each other, over the port the
// popup opens (`api.runtime.connect({ name: POPUP_PORT })`). The popup
// calls; the background answers each call by its `id`, and tells every
// open popup how the app and the clip are as they change.
import type { AppState, ErrorCode, Folder, HostKey, Saved, TextMode } from './protocol.ts';

export const POPUP_PORT = 'popup';

/** How the app is, as the popup shows it (ADR 0017, decision 7). */
export type View =
  | { app: 'missing' }
  | { app: 'version'; update: 'app' | 'extension' }
  | {
      app: AppState;
      offline: boolean;
      host: HostKey;
      /** Whose account a clip goes to, once the app has several. */
      account: { name: string; server: string } | null;
    };

/** Why a clip wasn't saved: the app's codes, and the extension's own. */
export type Failure = ErrorCode | 'too-long' | 'capture' | 'missing' | 'closed';

/**
 * What the popup offers: the modes the content script captures, and two
 * screenshots, of the visible area or of an area the person drags out,
 * each sent as `screenshot` mode.
 */
export type FormMode = TextMode | 'visible' | 'area';

/** How the clip last sent is going. */
export type ClipView =
  | { phase: 'choosing' }
  | { phase: 'sending' }
  | { phase: 'waiting'; waits: 'starting' | 'unlock' }
  /** What it waited for when the extension stopped waiting, if anything. */
  | { phase: 'still-waiting'; waits: 'starting' | 'unlock' | null }
  | { phase: 'saved'; saved: Saved }
  | { phase: 'failed'; code: Failure; message: string };

/** What the person filled in. */
export type Form = {
  mode: FormMode;
  title: string;
  note: string;
  tags: string[];
  folder: Folder;
};

/**
 * The tab, as the popup offers to clip it. `selection` is null where no
 * script may run. `frameId` is the frame it's in: the page's own (0), or
 * one embedded in it, which a selection clip is taken from.
 */
export type Probe = { url: string; title: string; selection: string | null; frameId: number };

export type Folders =
  | { recent: Folder[]; matches: Folder[] }
  | { error: ErrorCode | 'missing' | 'closed' };

/** Each call: what it takes, and its answer. */
export type Calls = {
  status: { args: object; result: View };
  /**
   * Open the app, or bring it forward; `view` pushes follow as it changes.
   * `failed` says why it couldn't be opened.
   */
  open: { args: object; result: { view: View; failed: string | null } };
  folders: { args: { query: string }; result: Folders };
  probe: { args: { tabId: number }; result: Probe };
  /**
   * Answered once sent; how it goes comes as `clip` pushes. A selection,
   * or a link's selected text, comes from the frame `frameId`, as probed.
   */
  save: { args: { tabId: number; form: Form; frameId: number }; result: null };
  show: { args: { spaceId: string; pageId: string }; result: { shown: boolean } };
};
export type CallName = keyof Calls;

export type Call = {
  [K in CallName]: { id: number; call: K } & Calls[K]['args'];
}[CallName];

export type FromBackground =
  | { id: number; result: unknown }
  | { push: 'view'; view: View }
  | { push: 'clip'; clip: ClipView | null };

/** What the extension keeps in `storage.session`: memory only, gone when the browser closes. */
export type SessionState = {
  /** The folder the last clip went to, which the context menu and shortcut send to. */
  lastFolder?: Folder;
  /** How the last clip went, for a popup opened afterwards. */
  clip?: ClipView;
  /** What the person typed for a page, kept if the popup closes before it's sent. */
  draft?: Draft;
  /** An area being chosen on a page, which its overlay names by `nonce` once dragged out. */
  choosing?: Choosing;
};

export type Choosing = { nonce: string; tabId: number; form: Form; until: number };

export type Draft = { url: string; mode: FormMode; title: string; note: string; tags: string };

/** What it keeps in `storage.local`, on disk: settings only, never a folder's name. */
export type LocalState = { host?: HostKey | 'auto' };
