// The desktop app's main process. It serves the built web app to each
// account's pages from an origin of their own (accounts/, #1883), forwards
// that origin's API requests to the account's server with the session only
// it holds, signs in through the system browser, keeps and serves the plugins installed on this computer and copies of those
// approved from the server's library, serves the builds the plugin
// workshop previews, checks for a newer release, and opens its window where
// it was last left. The window has no system frame: the pages draw its
// titlebar, and main answers the old menu's shortcuts. A Mac keeps its menu
// bar (mac-menu.ts) and the system's window buttons.
import {
  DESKTOP_CHANNELS,
  KEPT_ITEM_NAME,
  SECURITY_HEADERS,
  SHOWN_LOOK,
  securityHeadersFor,
  serverOrigin,
  WINDOW_ACTIONS,
  type AccountOpening,
  type DesktopAccount as ListedAccount,
  type DesktopBridge,
  type DesktopResult,
  type ShownLook,
  type WindowAction,
  type WindowState,
} from '@wikistow/contracts';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  protocol,
  safeStorage,
  session,
  shell,
  type IpcMainInvokeEvent,
  type OpenDialogOptions,
  type WebContents,
} from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { FIRST, type DesktopAccount } from './accounts/account.ts';
import { AccountUnread, desktopAccounts, type DesktopAccounts } from './accounts/accounts.ts';
import { accountRequests, signInFirst, whoIs } from './accounts/requests.ts';
import { appFile, appHost, originOf } from './app-files.ts';
import { clipSession, desktopClipping } from './clip/clipping.ts';
import type { ClipDesk } from './clip/desk.ts';
import { contextMenu } from './context-menu.ts';
import { APP_NAMES, desktopApp, windowIcon } from './install.ts';
import { PluginFolderError } from './plugins/folder.ts';
import { macMenu, type MenuAction } from './mac-menu.ts';
import { libraryPlugins } from './plugins/library.ts';
import { desktopPlugins, pluginAddress } from './plugins/plugins.ts';
import { sealedByKeyring, type Cipher } from './secrets.ts';
import { serverFetch } from './server-fetch.ts';
import { shortcut } from './shortcuts.ts';
import {
  checkServer,
  handoffCode,
  linkArgument,
  newVerifier,
  redeem,
  signOutSession,
  SignInError,
} from './sign-in.ts';
import { desktopUpdates } from './updates.ts';
import { windowPlace } from './window-place.ts';
import { ENGLISH, wordsFor } from './words.ts';
import { desktopWorkshop, WorkshopError } from './workshop/workshop.ts';

/** How long a browser sign-in may take before the app stops waiting for it. */
const SIGN_IN_MS = 10 * 60_000;
/** How long quitting waits for the server to end a session nothing kept. */
const QUIT_SIGN_OUT_MS = 3_000;
/** How long quitting waits for a plugin save or removal still running. */
const QUIT_PLUGINS_MS = 5_000;
/** How long one request downloading a library plugin may take. */
const LIBRARY_REQUEST_MS = 60_000;

// Main's `fetch` only goes to the server: the pages' API requests, the
// plugin library's downloads and sign-in (files and update checks use
// Electron's `net.fetch`). Electron's Node `fetch` speaks only HTTP/1.1 and
// closes idle connections after 4 seconds, so this one keeps a long-lived
// HTTP/2 connection to the server instead (#944).
globalThis.fetch = serverFetch();

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true },
  },
]);

// The stable app, or the AUR's beta installed beside it under names of its
// own (install.ts).
const which = desktopApp(app.getAppPath());
const names = APP_NAMES[which];
// The name also keys the keyring: the beta's key is `WikiStow Beta Safe Storage`.
app.setName(names.name);

// The launcher entry the Linux desktop shows for these windows, which also
// claims `wikistow://` links, or the beta's `wikistow-beta://` ones
// (packaging/wikistow-desktop.desktop, wikistow-desktop-beta.desktop). Its
// name is the windows' class too.
if (process.platform === 'linux') app.setDesktopName(names.entry);

// On Windows the app's data would be %APPDATA%\WikiStow, which is the CLI's
// %APPDATA%\wikistow as Windows ignores case, so it gets a folder of its own.
// The beta keeps its own data, apart from the stable app's, and so its own
// single-instance lock. Set before anything reads it, the lock included.
if (!app.commandLine.hasSwitch('user-data-dir')) {
  if (which === 'beta') app.setPath('userData', join(app.getPath('appData'), names.name));
  else if (process.platform === 'win32') {
    app.setPath('userData', join(app.getPath('appData'), 'WikiStow Desktop'));
  }
}

// A second launch, such as the browser opening a `wikistow://` link, hands
// its arguments to this one and quits.
const firstInstance = app.requestSingleInstanceLock();
if (!firstInstance) app.quit();

const mac = process.platform === 'darwin';
/** Main's own text (menus, clip refusals), in the language the pages last said they show. */
let words = ENGLISH;

// The web build sits inside the packed app (`scripts/asar.ts`), or beside it
// in the workspace. It is looked for rather than read off `app.isPackaged`,
// which depends on how Electron was started.
const packedWeb = join(app.getAppPath(), 'web');
const webDist = existsSync(join(packedWeb, 'index.html'))
  ? packedWeb
  : join(app.getAppPath(), '..', 'web', 'dist');

/** The accounts on this computer, once the app is ready: main's own requests and the bridge need them. */
let accounts: DesktopAccounts;
/** The account whose pages the window shows, or the sign-in page's (`accounts.nobody`). */
let open: DesktopAccount;
/** Whether the computer has a secret store worth trusting (`systemCipher`). */
let secure = false;
/** The sessions quitting is ending on their servers, which quitting also waits for. */
let signingOut: Promise<unknown> | null = null;
/** Quitting's wait for plugin saves and removals, at most `QUIT_PLUGINS_MS`. */
let pluginsWaiting: Promise<void> | null = null;
/** Set once that wait ran out with work still running: quitting no longer waits for it. */
let pluginsGivenUp = false;

/** The sign-in waiting for its link back from the browser. */
let pending: {
  origin: string;
  verifier: string;
  /** A link being redeemed now; others are ignored until it settles. */
  redeeming: boolean;
  /** It is for one more account, so the pages that asked stay as they are. */
  adding: boolean;
  /** The document it was asked in, counted by `documents`: with it gone, nobody waits for it. */
  asked: number;
  done: (result: DesktopResult<DesktopAccount>) => void;
} | null = null;
/** Counts sign-ins started and cancelled, so a slow check can tell it was overtaken. */
let signInRun = 0;
/** Counts the documents the window showed. */
let documents = 0;
let window: BrowserWindow | null = null;
const plugins = desktopPlugins(app.getPath('userData'));
const endOnServer = (server: string, cookie: string) => void signOutSession(server, cookie);
const toServer = accountRequests({ endOnServer });

/** What main holds for an account besides its files, made as it is first asked for. */
type Extras = {
  /** Its clips (ADR 0017). */
  desk: ClipDesk;
  /** Copies of the library plugins it approved, downloaded through its session, each request given a minute. */
  library: ReturnType<typeof libraryPlugins>;
  /** The builds its workshop previews. */
  workshop: ReturnType<typeof desktopWorkshop>;
};
const extras = new WeakMap<DesktopAccount, Extras>();
function of(account: DesktopAccount): Extras {
  const made = extras.get(account);
  if (made) return made;
  // The sign-in page has none of these, so nothing is written there.
  const data = account.folder ?? join(app.getPath('userData'), 'accounts', account.slot);
  const now: Extras = {
    // Signed out is known before the window loads: the session is read first.
    desk: clipping.newDesk(() =>
      clipSession(
        !account.gone() && account.server() !== null && account.hasSession(),
        open === account ? (window?.webContents ?? null) : null,
      ),
    ),
    library: libraryPlugins(data, (path, signal) =>
      toServer(account, new Request(`${originOf(account.slot)}${path}`), (url, init) =>
        fetch(url, {
          ...init,
          signal: AbortSignal.any([signal, AbortSignal.timeout(LIBRARY_REQUEST_MS)]),
        }),
      ),
    ),
    workshop: desktopWorkshop(data),
  };
  extras.set(account, now);
  return now;
}
const updates = desktopUpdates(app.getPath('userData'), app.getVersion(), app.getAppPath());
const place = windowPlace(app.getPath('userData'));
// The web clipper's socket and host manifests, and its clips (ADR 0017).
// Main knows whether the page has loaded and whether there is a session;
// the page tells it the vault's state (`setClipState`).
const clipping = desktopClipping({
  which,
  platform: process.platform,
  arch: process.arch,
  env: process.env,
  home: app.getPath('home'),
  userData: app.getPath('userData'),
  ownDataFolder: app.commandLine.hasSwitch('user-data-dir'),
  appPath: app.getAppPath(),
  execPath: process.execPath,
  version: app.getVersion(),
  argv: process.argv,
  desk: () => of(open).desk,
  // Said once there are several, for the extension to show where clips go.
  account: () => {
    const name = open.about()?.name;
    const server = open.server();
    return accounts.all().length > 1 && name && server ? { name, server } : null;
  },
  show: () => bringForward(),
  userAgent: app.userAgentFallback,
  words: () => words.clip,
});

/**
 * The name an account's choices for the plugins on this computer are kept
 * under in `plugins.json`: its ID for the one from before there were
 * several, as an older app reads it, and its slot too for the rest, as a
 * copy of a server has the same IDs.
 */
const pluginsName = ({ slot }: DesktopAccount, accountId: string) =>
  slot === FIRST ? accountId : `${slot}:${accountId}`;

/** Deletes what `account`, signed out of, keeps outside its folder, once its pages are gone. */
async function forgetOutside(account: DesktopAccount) {
  const { slot } = account;
  const id = account.about()?.id;
  await Promise.all([
    session.defaultSession.clearStorageData({ origin: originOf(slot) }),
    of(account).library.end(),
    of(account).workshop.end(),
    plugins.forgetAccounts((name) =>
      slot === FIRST ? name === id : name.startsWith(pluginsName(account, '')),
    ),
  ]);
}

/**
 * No plugins load: asked for with `--safe-mode` or Ctrl+Shift+Alt+P, or
 * after the window crashed with plugins on. Until the person turns them
 * back on, or the app restarts.
 */
let safeMode = process.argv.includes('--safe-mode');

/** A plugin file's response is refused everything a response's policy governs, as the server's library route does. */
const PLUGIN_FILE_CSP = "default-src 'none'";

/** The window is leaving for another account's pages: for good (`forced`), or if its page lets it. */
let moving: { forced: boolean } | null = null;

/** The palette and language the pages last left showed; null until any were (`ShownLook`). */
let look: ShownLook | null = null;
/** How long leaving waits for them. */
const LOOK_MS = 300;
/** Any world but the page's (0) and the preload's (999). */
const LOOK_WORLD = 1_883;

async function noteLook(contents: WebContents) {
  const read = (key: string) => `localStorage.getItem(${JSON.stringify(key)})`;
  // In a world of its own, which a plugin in the page can't change.
  const code = `[${read(SHOWN_LOOK.theme)}, ${read(SHOWN_LOOK.language)}]`;
  const kept: unknown = await Promise.race([
    contents.executeJavaScriptInIsolatedWorld(LOOK_WORLD, [{ code }]),
    new Promise((resolve) => setTimeout(resolve, LOOK_MS, null)),
  ]).catch(() => null);
  const Look = z.tuple([z.string().max(100).nullable(), z.string().max(100).nullable()]);
  const parsed = Look.safeParse(kept);
  if (parsed.success) look = { theme: parsed.data[0], language: parsed.data[1] };
}

/**
 * Show `account`'s pages, or the sign-in page's, in place of those open: a
 * document of another origin, so nothing in the memory of the last one, or
 * in what it stored, crosses over. Whether it did: a page with something
 * typed since it was last saved keeps the window, unless `forced`, as when
 * its account is signed out of. `open` changes as the document does.
 */
async function show(account: DesktopAccount, forced = false): Promise<boolean> {
  if (!window) return false;
  const mine = { forced };
  moving = mine;
  await noteLook(window.webContents);
  // Refused by the page, or another load took its place: `open` says which shows.
  await window?.loadURL(`${originOf(account.slot)}/`).catch(() => {});
  if (moving === mine) moving = null;
  return open === account;
}

/** The window's document changed: whose it is, from its address. */
function shown(contents: WebContents, address: string) {
  documents += 1;
  // A sign-in the last document waited for, or whose server is still being
  // checked, is given up with it, but for one whose link came already (`linkArrived`).
  if (!pending?.redeeming) cancelSignIn();
  // A workshop's previews last as long as the page that made them.
  for (const account of accounts.all()) void of(account).workshop.clear();
  const next = accounts.at(appHost(address) ?? '');
  // An account signed out of, as by a reload that came just before its pages went.
  if (!next) return void show(accounts.start(), true);
  if (next === open) return;
  of(open).desk.detach();
  open = next;
  of(open).desk.attach(contents);
  accounts.use(open);
  // Going back would show the last account's pages again.
  contents.navigationHistory.clear();
}

/**
 * Sign out of `account` on this computer, once the server ended its
 * session, or when it no longer answers as WikiStow (#257), whose session
 * then stays alive until it expires or is revoked. The sign-in page then
 * starts with `server`, or no address. All it keeps here goes,
 * and nothing of another's; the last used of those signed in opens, or the
 * sign-in page.
 */
async function signOutHere(
  account: DesktopAccount,
  server: string | null = null,
): Promise<boolean> {
  of(account).desk.signedOut();
  const away = async () => {
    if (open === account) await show(accounts.after(account), true);
  };
  return accounts.leave(account, away, server);
}

/** `account` as the pages of `asking` list it. */
async function listed(account: DesktopAccount, asking: DesktopAccount): Promise<ListedAccount> {
  const server = account.server();
  const about = account.about();
  // With no server nobody can sign in to it again either.
  const unread = !server || (account.unread() && !account.cookie());
  return {
    slot: account.slot,
    open: account === asking,
    state: unread ? 'unread' : account.hasSession() ? 'signed-in' : 'signed-out',
    server,
    name: about?.name || null,
    email: about?.email || null,
    notSent: await account.notSent().catch(() => null),
  };
}

/** Show the account in `slot` in place of the pages of `asking`, if they let go, or `anyway`. */
async function openAccount(
  asking: DesktopAccount,
  slot: unknown,
  anyway: unknown,
): Promise<AccountOpening> {
  await accounts.readAgain();
  const next = accounts.at(z.string().parse(slot));
  if (!next?.server()) return 'unread';
  // Asked by pages the window already left.
  if (asking !== open) return 'held';
  return (await show(next, anyway === true)) ? 'opened' : 'held';
}

/** Delete what the account in `slot` keeps here, and end its session on its server. */
async function removeAccount(slot: unknown): Promise<boolean> {
  const account = accounts.at(z.string().parse(slot));
  if (!account || account === accounts.nobody) return true;
  const server = account.server();
  const cookie = account.cookie();
  if (server && cookie) endOnServer(server, cookie);
  return signOutHere(account);
}

async function serve(request: Request): Promise<Response> {
  const url = new URL(request.url);
  // Whose pages ask: an account's own, whichever the window shows by now.
  const account = accounts.at(appHost(request.url) ?? '');
  if (!account) return new Response(null, { status: 404 });
  const origin = originOf(account.slot);
  if (url.pathname.startsWith('/api/')) {
    // No server yet: to the pages that is being signed out, so they ask for one.
    if (!account.server()) return signInFirst();
    // Only the app's own pages may use its session.
    const from = request.headers.get('origin');
    const site = request.headers.get('sec-fetch-site');
    if ((from !== null && from !== origin) || (site !== null && site !== 'same-origin')) {
      return new Response(null, { status: 403 });
    }
    return toServer(account, request).catch(() => Response.error());
  }
  if (url.pathname.startsWith('/plugins/')) {
    // An installed plugin's file, a library plugin's copy, or a workshop build's.
    const address = safeMode ? null : pluginAddress(url.pathname);
    const { library, workshop } = of(account);
    const plugin =
      address && (plugins.file(address) ?? library.file(address) ?? workshop.file(address));
    const found = plugin
      ? await net.fetch(pathToFileURL(plugin.path).href).catch(() => null)
      : null;
    if (!plugin || !found?.ok) return new Response(null, { status: 404 });
    const headers = new Headers(SECURITY_HEADERS);
    headers.set('Content-Security-Policy', PLUGIN_FILE_CSP);
    headers.set('Content-Type', plugin.type);
    return new Response(found.body, { status: 200, headers });
  }
  const file = appFile(webDist, url.pathname);
  const found = file ? await net.fetch(pathToFileURL(file).href).catch(() => null) : null;
  if (!found?.ok) return new Response(null, { status: 404 });
  const headers = new Headers(found.headers);
  // The plugin and diagram host frames' files get the server's exceptions (ADR 0002, 0010).
  for (const [name, value] of Object.entries(securityHeadersFor(url.pathname, origin))) {
    headers.set(name, value);
  }
  return new Response(found.body, { status: 200, headers });
}

/** A folder the person chooses in a native dialog, or null if they cancel. */
async function chooseFolder(options: OpenDialogOptions) {
  const chosen = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options);
  const [folder] = chosen.filePaths;
  return chosen.canceled || !folder ? null : folder;
}

/**
 * The account whose pages call the bridge, by the frame that called, which
 * stays its own even once the window shows another's: null for any page
 * but the app's own, and for an account signed out of.
 */
const callerOf = (event: IpcMainInvokeEvent) =>
  accounts.at(appHost(event.senderFrame?.url ?? '') ?? '');

/** Answer `channel` with `run`, given the account whose pages asked. */
function handle<K extends keyof DesktopBridge>(
  channel: K,
  run: (
    account: DesktopAccount,
    ...args: unknown[]
  ) => Promise<Awaited<ReturnType<DesktopBridge[K]>>>,
) {
  ipcMain.handle(DESKTOP_CHANNELS[channel], async (event, ...args) => {
    const account = callerOf(event);
    if (!account) return { ok: false, message: 'Refused' } satisfies DesktopResult<never>;
    try {
      return { ok: true, value: await run(account, ...args) };
    } catch (error) {
      const shown =
        error instanceof SignInError ||
        error instanceof PluginFolderError ||
        error instanceof WorkshopError;
      const message = shown ? error.message : 'Something went wrong.';
      return { ok: false, message };
    }
  });
}

/** Stop waiting for the browser; a link that comes back later is ignored. */
function cancelSignIn() {
  signInRun += 1;
  pending?.done({ ok: false, message: 'Signing in was canceled.' });
}

/** A browser sign-in, and the account it was to. Settles when its link comes back, or it times out. */
async function signIn(input: unknown, adding = false): Promise<DesktopAccount> {
  const origin = typeof input === 'string' ? serverOrigin(input) : null;
  if (!origin) {
    throw new SignInError('Enter the server’s address, such as https://wiki.example.com.');
  }
  const run = ++signInRun;
  const asked = documents;
  await checkServer(origin);
  if (run !== signInRun) throw new SignInError('Signing in was canceled.');
  const { verifier, challenge } = newVerifier();
  pending?.done({ ok: false, message: 'Another sign-in started.' });
  const result = new Promise<DesktopResult<DesktopAccount>>((resolve) => {
    const waiting = {
      origin,
      verifier,
      redeeming: false,
      adding,
      asked,
      done: (outcome: DesktopResult<DesktopAccount>) => {
        clearTimeout(timer);
        if (pending === waiting) pending = null;
        resolve(outcome);
      },
    };
    const timer = setTimeout(
      () => waiting.done({ ok: false, message: 'Signing in took too long. Try again.' }),
      SIGN_IN_MS,
    );
    pending = waiting;
  });
  const asBeta = which === 'beta' ? '&app=beta' : '';
  await shell
    .openExternal(`${origin}/desktop-sign-in?challenge=${challenge}${asBeta}`)
    .catch(() => {
      pending?.done({ ok: false, message: 'Couldn’t open your browser.' });
    });
  const outcome = await result;
  if (!outcome.ok) throw new SignInError(outcome.message);
  return outcome.value;
}

/**
 * A `wikistow://` link arrived. Only the sign-in this app started can use
 * it. A link that fails to redeem, whatever the reason, is ignored, so no
 * program sending links can end a sign-in waiting for its own; the person
 * can cancel it instead.
 */
async function linkArrived(link: string) {
  const code = handoffCode(link, which);
  const waiting = pending;
  if (!code || !waiting || waiting.redeeming) return;
  waiting.redeeming = true;
  const redeemed = await redeem(waiting.origin, code, waiting.verifier).catch(() => null);
  if (!redeemed) return void (waiting.redeeming = false);
  const { origin } = waiting;
  // Its server says whose it is before anything is kept, so it goes to that account and no other.
  const who = pending === waiting ? await whoIs(origin, redeemed) : null;
  // Given up on meanwhile, or nobody's: the session goes unused, so end it.
  if (pending !== waiting) return endOnServer(origin, redeemed);
  const failed = (message: string) => {
    endOnServer(origin, redeemed);
    waiting.done({ ok: false, message });
  };
  if (!who) return failed(`Couldn’t reach ${origin} to finish signing in.`);
  try {
    const cookies = [redeemed, ...who.cookies];
    const { adding } = waiting;
    const account = await accounts.place(
      { server: origin, cookies, about: who.about },
      open,
      // Signed in to again as its own pages show, with its vault open: it goes on.
      (placed) => adding && placed === open,
    );
    // The page that asked goes on as this account's, or this account's pages
    // open, unless the person left it for another's meanwhile. For one more,
    // the pages save first (`openAccount`).
    const waits = waiting.asked === documents;
    if (account !== open && !adding && waits) await show(account, true);
    waiting.done({ ok: true, value: account });
  } catch (error) {
    failed(error instanceof AccountUnread ? words.accounts.unread : 'Something went wrong.');
  }
}

function openWindow() {
  const kept = place.read();
  window = new BrowserWindow({
    ...kept.bounds,
    title: names.name,
    icon: windowIcon(app.getAppPath(), which),
    // The page's titlebar stands in for the frame (shell/titlebar.tsx). Its
    // empty part moves the window and double-clicking it maximizes; the
    // window still resizes from a few pixels inside each edge. A Mac's
    // window buttons stay, drawn by the system over its left end, centred
    // in its 36 pixels.
    ...(mac
      ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: 11 } }
      : { frame: false }),
    show: false,
    webPreferences: {
      preload: join(import.meta.dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  place.track(window);
  // Maximizing shows the window too.
  window.once('ready-to-show', () => (kept.maximized ? window?.maximize() : window?.show()));
  // The titlebar shows the maximize button as restore while the window fills the screen.
  const tellState = () => {
    if (window) window.webContents.send(DESKTOP_CHANNELS.onWindowState, windowState(window));
  };
  window.on('maximize', tellState);
  window.on('unmaximize', tellState);
  window.on('enter-full-screen', tellState);
  window.on('leave-full-screen', tellState);
  // Main sees these keys before the page does, so this works however a
  // plugin left the page.
  window.webContents.on('before-input-event', (event, input) => {
    if (
      input.type === 'keyDown' &&
      input.control &&
      input.shift &&
      input.alt &&
      input.code === 'KeyP'
    ) {
      event.preventDefault();
      setSafeMode(true);
      return;
    }
    const action = shortcut(input);
    if (!action) return;
    event.preventDefault();
    act(action);
  });
  // Right-click on the app's own page; plugin frames get no menu. The
  // spellchecker uses the system's language, as Electron does by default.
  window.webContents.on('context-menu', (_event, params) => {
    if (!window || params.frame?.parent !== null) return;
    const { webContents } = window;
    const items = contextMenu(
      params,
      {
        replace: (word) => webContents.replaceMisspelling(word),
        learn: (word) => webContents.session.addWordToSpellCheckerDictionary(word),
      },
      words,
    );
    if (items.length > 0) Menu.buildFromTemplate(items).popup({ window });
  });
  window.webContents.on('did-finish-load', () => {
    switching = null;
    reloading = false;
    clearTimeout(stuck);
  });
  // Emitted before the page's beforeunload, so the handler below can tell
  // a close from a reload. A clip still to save asks first (ADR 0017).
  window.on('close', (event) => {
    if (window && !keepClips(window)) return event.preventDefault();
    closing = true;
  });
  const { webContents } = window;
  of(open).desk.attach(webContents);
  accounts.use(open);
  // A draft with changes still to save asks before it is left. Electron
  // refuses that silently, so main asks the person instead: for a close,
  // whether to close once they're saved, and for a reload, whether to lose
  // them. One for safe mode leaves the mode as it was if they stay.
  window.webContents.on('will-prevent-unload', (event) => {
    const closed = closing;
    const reloaded = reloading;
    closing = false;
    reloading = false;
    if (!window) return;
    // Its account is signed out of, so nothing typed there can be kept;
    // otherwise the page stays, and with it what was typed.
    if (moving) return moving.forced ? event.preventDefault() : undefined;
    if (closed && !switching) return askToClose(window, event);
    if (!switching && !reloaded) return;
    // The page answered, so it isn't stuck; the person decides.
    clearTimeout(stuck);
    const answer = dialog.showMessageBoxSync(window, {
      type: 'question',
      buttons: [switching ? 'Restart' : 'Reload', 'Stay'],
      defaultId: 0,
      cancelId: 1,
      message: !switching
        ? 'Reload WikiStow?'
        : safeMode
          ? 'Restart without plugins?'
          : 'Restart with plugins?',
      detail: 'What you typed in the last few seconds isn’t saved yet and would be lost.',
    });
    if (answer === 0) {
      event.preventDefault();
      if (switching) watchReload();
      return;
    }
    if (!switching) return;
    safeMode = switching.before;
    switching = null;
  });
  // A new document committed; a navigation `will-navigate` refuses is none.
  webContents.on('did-navigate', (_event, address) => shown(webContents, address));
  window.webContents.on('render-process-gone', (_event, details) => {
    clearTimeout(stuck);
    // A workshop's preview runs plugin code too.
    const { workshop } = of(open);
    const previewing = workshop.previewing();
    void workshop.clear();
    const forced = ended;
    ended = false;
    if (switching) {
      // Gone while reloading for a change of mode. Ended by main, or on the
      // way into safe mode: load it again, in the mode asked for. Crashing
      // as plugins come back on: they still break it, so stay without them.
      if (forced || safeMode) return window?.webContents.reload();
      switching = null;
      return setSafeMode(true);
    }
    if (details.reason === 'clean-exit') return;
    if (safeMode || !(plugins.anyEnabled() || previewing)) return void askAfterCrash();
    setSafeMode(true);
  });
  window.on('closed', () => {
    clearInterval(closeRetry);
    window = null;
  });
  void window.loadURL(`${originOf(open.slot)}/`);
}

/**
 * The page stopped with no plugin to blame. The window has no frame, so
 * without its page nothing would close it: ask whether to load it again,
 * or close.
 */
async function askAfterCrash() {
  if (!window) return;
  const { response } = await dialog.showMessageBox(window, {
    type: 'error',
    buttons: ['Reload', 'Close'],
    defaultId: 0,
    cancelId: 0,
    message: 'WikiStow stopped working',
    detail: 'Its page closed unexpectedly. Reload to open it again.',
  });
  if (response === 0) window?.webContents.reload();
  else window?.close();
}

/** The clips the person chose to close without, so the close's retries don't ask again. */
const clipsLetGo = new Set<string>();

/** Whether to close with clips still to save, which only memory holds: true unless the person stays. */
function keepClips(window: BrowserWindow) {
  // Every account's: those not open wait in memory too.
  const held = accounts.all().flatMap((account) => of(account).desk.holding());
  if (held.every((id) => clipsLetGo.has(id))) return true;
  const count = held.length;
  const answer = dialog.showMessageBoxSync(window, {
    type: 'question',
    buttons: ['Close', 'Stay'],
    defaultId: 1,
    cancelId: 1,
    message: count === 1 ? 'A clip isn’t saved yet' : `${count} clips aren’t saved yet`,
    detail: 'It came from your browser and is kept only until it’s saved. Closing now loses it.',
  });
  if (answer !== 0) {
    // Staying is staying: a "Close when saved" waiting to close again stops too.
    clearInterval(closeRetry);
    closeBy = null;
    return false;
  }
  for (const id of held) clipsLetGo.add(id);
  return true;
}

/** How long "Close when saved" waits for the save before asking again. */
const CLOSE_WAIT_MS = 10_000;
/** The window is closing, for the page's beforeunload that follows. */
let closing = false;
/** The person asked for a reload (Ctrl+R, or the titlebar's menu), for the beforeunload that follows. */
let reloading = false;

const windowState = (window: BrowserWindow): WindowState => ({
  maximized: window.isMaximized(),
  fullScreen: window.isFullScreen(),
});

/** What a shortcut or a Mac's menu asks for: quitting, Find on page, or `windowAction`. */
function act(action: MenuAction) {
  if (action === 'quit') app.quit();
  else if (action === 'find') window?.webContents.send(DESKTOP_CHANNELS.onFind);
  else windowAction(action);
}

/**
 * What the titlebar or a shortcut asks of the window. Maximize and restore go
 * through `maximize()` and `unmaximize()` so `place` keeps the state, and
 * closing through `close()`, as the window manager's close does.
 */
function windowAction(action: WindowAction) {
  if (!window) return;
  const { webContents } = window;
  switch (action) {
    case 'minimize':
      return window.minimize();
    case 'toggle-maximize':
      if (window.isFullScreen()) return window.setFullScreen(false);
      return window.isMaximized() ? window.unmaximize() : window.maximize();
    case 'close':
      return window.close();
    case 'reload':
      reloading = true;
      return webContents.reload();
    // The steps the default menu's zoom took.
    case 'zoom-in':
      return webContents.setZoomLevel(webContents.getZoomLevel() + 0.5);
    case 'zoom-out':
      return webContents.setZoomLevel(webContents.getZoomLevel() - 0.5);
    case 'zoom-reset':
      return webContents.setZoomLevel(0);
    case 'toggle-full-screen':
      return window.setFullScreen(!window.isFullScreen());
    case 'toggle-developer-tools':
      return webContents.toggleDevTools();
  }
}
/** Waiting to close once the changes are saved: when to give up and ask again. */
let closeBy: number | null = null;
let closeRetry: ReturnType<typeof setInterval> | undefined;

/**
 * The page held a close for changes not yet saved (typing, or a file still
 * uploading). Ask whether to close once they're saved, close now and lose
 * them, or stay. Closing once saved tries the
 * close again every half second, which the page lets through as soon as the
 * save is answered; a save that hasn't come (a conflict, or no connection)
 * asks again after `CLOSE_WAIT_MS`.
 */
function askToClose(window: BrowserWindow, event: { preventDefault(): void }) {
  if (closeBy !== null && Date.now() < closeBy) return;
  const waited = closeBy !== null;
  clearInterval(closeRetry);
  closeBy = null;
  const answer = dialog.showMessageBoxSync(window, {
    type: 'question',
    buttons: ['Close when saved', 'Close now', 'Stay'],
    defaultId: 0,
    cancelId: 2,
    message: waited ? 'Your changes still aren’t saved' : 'Close WikiStow?',
    detail: waited
      ? 'The page shows why. Closing now loses them.'
      : 'Your latest changes to this page aren’t saved yet. They save in a moment.',
  });
  if (answer === 1) return event.preventDefault();
  // Staying: clips the person let go for this close are theirs to be asked about again.
  if (answer !== 0) return clipsLetGo.clear();
  closeBy = Date.now() + CLOSE_WAIT_MS;
  closeRetry = setInterval(() => window.close(), 500);
}

/** How long a reload for safe mode may take before the page is taken as stuck and ended. */
const STUCK_MS = 5_000;
/** Safe mode was changed and the window is reloading for it: the mode it had before, for a reload refused. */
let switching: { before: boolean } | null = null;
let stuck: ReturnType<typeof setTimeout> | undefined;
/** Main ended the page itself, for a reload it held up. */
let ended = false;

/** End the page if the reload hasn't got through by then, as a plugin stuck in a loop never lets it. */
function watchReload() {
  clearTimeout(stuck);
  stuck = setTimeout(() => {
    if (!switching || window?.webContents.isCrashed()) return;
    ended = true;
    window?.webContents.forcefullyCrashRenderer();
  }, STUCK_MS);
}

/**
 * Turn safe mode on or off and reload the window for it. A page that
 * doesn't let the reload through is ended, and loads again once it is
 * gone (`render-process-gone`).
 */
function setSafeMode(on: boolean) {
  switching ??= { before: safeMode };
  safeMode = on;
  window?.webContents.reload();
  watchReload();
}

// On a Mac, links come to the running app as this event instead, from the
// scheme its Info.plist claims (scripts/macos-app.sh).
app.on('open-url', (event, url) => {
  event.preventDefault();
  window?.focus();
  void linkArrived(url);
});

/** Show the window in front, as the web clipper's `open` asks (ADR 0017, decision 1). */
function bringForward() {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  if (mac) app.focus({ steal: true });
}

app.on('second-instance', (_event, argv) => {
  if (window?.isMinimized()) window.restore();
  window?.focus();
  const link = linkArgument(argv, which);
  if (link) void linkArrived(link);
  // Asked for while a plugin holds the window: this launch only hands it over.
  if (argv.includes('--safe-mode') && !safeMode) setSafeMode(true);
});

// Pages never leave the app, nor go to another account's by themselves:
// other links open in the system browser.
app.on('web-contents-created', (_event, contents) => {
  const stayInApp = (event: { preventDefault(): void }, url: string) => {
    if (!url.startsWith(`${originOf(open.slot)}/`)) event.preventDefault();
  };
  contents.on('will-navigate', stayInApp);
  contents.on('will-redirect', stayInApp);
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
});

// The helper then finds the app closed, rather than a socket nobody
// answers: from the window's closing, as quitting may wait on writes after.
app.on('window-all-closed', () => {
  clipping.stopNow();
  app.quit();
});
app.on('will-quit', () => clipping.stopNow());

// Quitting (Ctrl+Q) closes the window first, as its close button
// does, so a draft with changes still to save can ask while the session
// still works; closing the last window quits again.
// A forget written as the app quits (lock, then close) must land first, or
// the next launch would unlock with the key the person asked to forget. So
// must the server chosen, and a plugin change or removal half done, for a
// few seconds at most (`QUIT_PLUGINS_MS`).
// Without a trusted store nothing keeps the sessions, so no later launch can
// use them: each ends on its server, as signing out does. That is best effort,
// so a server that doesn't answer never holds the app open. A second quit
// meanwhile waits for it too.
app.on('before-quit', (event) => {
  if (window) {
    event.preventDefault();
    window.close();
    return;
  }
  // Quit before it was ready, as a second launch is.
  if (!accounts) return;
  if (!secure) {
    const signal = AbortSignal.timeout(QUIT_SIGN_OUT_MS);
    const ending = accounts.all().flatMap((account) => {
      const server = account.server();
      const cookie = account.takeSession();
      return server && cookie ? [signOutSession(server, cookie, signal)] : [];
    });
    if (ending.length > 0) {
      const ended = Promise.all([signingOut, ...ending]).finally(() => {
        // Not one started since, for a sign-in that landed meanwhile.
        if (signingOut === ended) signingOut = null;
      });
      signingOut = ended;
    }
  }
  // Once the wait ran out, the next quit (the one it calls) must not wait
  // again for the same stalled work, or the app would never close.
  const pluginsBusy = plugins.busy() && !pluginsGivenUp;
  if (!accounts.busy() && !signingOut && !pluginsBusy) return;
  event.preventDefault();
  if (pluginsBusy)
    pluginsWaiting ??= plugins.settled(QUIT_PLUGINS_MS).then(() => {
      pluginsGivenUp = plugins.busy();
      pluginsWaiting = null;
    });
  void Promise.all([accounts.settled(), signingOut, pluginsWaiting]).then(() => app.quit());
});

/**
 * The system's secret store, if it is one worth trusting. On Windows
 * (DPAPI) and macOS (the Keychain) the key is the person's own, or there is
 * none. On Linux, without a keyring, Electron seals with a key every program
 * knows; then nothing secret is kept and each launch signs in again. The
 * async API keeps its key in the keyring under the app's name: on KWallet
 * `WikiStow Safe Storage` in `WikiStow Keys`, where the sync API uses the
 * entry every Chromium-based app shares.
 */
async function systemCipher(): Promise<Cipher | null> {
  if (!(await safeStorage.isAsyncEncryptionAvailable().catch(() => false))) return null;
  // Electron picks its key once, so one sealed value shows which it is.
  const probe = await safeStorage.encryptStringAsync('probe').catch(() => null);
  if (!probe || (process.platform === 'linux' && !sealedByKeyring(probe))) return null;
  return {
    encrypt: (text) => safeStorage.encryptStringAsync(text),
    decrypt: async (sealed) => (await safeStorage.decryptStringAsync(sealed)).result,
  };
}

const VaultKey = z.instanceof(Uint8Array).refine((key) => key.length === 32);
const Bytes = z.instanceof(Uint8Array);
const AccountId = z.string().min(1).max(100);
const KeptName = z.string().regex(KEPT_ITEM_NAME);

void app.whenReady().then(async () => {
  // A second launch only hands over its arguments: the files are the first one's.
  if (!firstInstance) return;
  await plugins.load();
  const cipher = await systemCipher();
  secure = cipher !== null;
  accounts = await desktopAccounts({
    userData: app.getPath('userData'),
    cipher,
    forgetOutside,
    endOnServer,
  });
  open = accounts.start();
  // Copying a command or a recovery key is the one thing pages may ask for.
  session.defaultSession.setPermissionRequestHandler((_contents, permission, allow) =>
    allow(permission === 'clipboard-sanitized-write'),
  );
  session.defaultSession.setPermissionCheckHandler(
    (_contents, permission) => permission === 'clipboard-sanitized-write',
  );
  protocol.handle('app', serve);
  // No menu bar, and none of its shortcuts: `shortcut` keeps the useful ones.
  // A Mac's menu bar is never empty, so it has the app's own.
  Menu.setApplicationMenu(mac ? Menu.buildFromTemplate(macMenu(act, words)) : null);
  updates.start();
  handle('update', () => updates.state());
  // Every page's own document asks, before any of its scripts run, and waits:
  // its storage needs that too (preload.ts).
  ipcMain.on(SHOWN_LOOK.channel, (event) => (event.returnValue = look));
  handle('server', async (account) =>
    account === accounts.nobody ? accounts.lastServer() : account.server(),
  );
  handle('signIn', async (_account, origin) => void (await signIn(origin)));
  handle('accounts', async (account) => {
    await accounts.readAgain();
    return Promise.all(accounts.all().map((each) => listed(each, account)));
  });
  handle('openAccount', openAccount);
  handle('addAccount', async (account, origin) => listed(await signIn(origin, true), account));
  handle('removeAccount', (_account, slot) => removeAccount(slot));
  handle('cancelSignIn', async () => cancelSignIn());
  // Each settles once other pages show, if they were the account's own.
  handle('signedOut', async (account) => {
    await signOutHere(account, account.server());
  });
  handle('signOutHere', async (account) => {
    await signOutHere(account);
  });
  handle('secureStorage', async () => secure);
  // The pages only offer this with a trusted store.
  handle('rememberVault', (account, accountId, key) =>
    account.rememberVault(AccountId.parse(accountId), VaultKey.parse(key)),
  );
  handle('rememberedVault', async (account, accountId) => account.rememberedVault(accountId));
  handle('forgetVault', (account) => account.forgetVault());
  handle('searchIndex', (account) => account.searchIndex.read());
  handle('keepSearchIndex', (account, sealed) => account.searchIndex.write(Bytes.parse(sealed)));
  handle('dropSearchIndex', (account) => account.searchIndex.remove());
  // One that can't be read fails, so the pages don't write over it (ADR 0016).
  handle('meaningIndex', (account) => account.meaningIndex.readIfThere());
  handle('keepMeaningIndex', (account, sealed) => account.meaningIndex.write(Bytes.parse(sealed)));
  handle('dropMeaningIndex', (account) => account.meaningIndex.remove());
  handle('trustMarks', (account) => account.trustMarks.read());
  handle('keepTrustMarks', (account, sealed) => account.trustMarks.write(Bytes.parse(sealed)));
  handle('keptItems', async (account, folder) => (await account.kept(folder)?.list()) ?? []);
  handle('keptItem', async (account, folder, name) => {
    const parsed = KeptName.parse(name);
    return (await account.kept(folder)?.read(parsed)) ?? null;
  });
  handle('keepItem', async (account, folder, name, sealed) => {
    const parsed = { name: KeptName.parse(name), sealed: Bytes.parse(sealed) };
    await account.keptToWrite(folder)?.write(parsed.name, parsed.sealed);
  });
  handle('dropKeptItems', async (account, folder, names) => {
    await account.kept(folder)?.remove(z.array(KeptName).parse(names));
  });
  handle('keptAccount', (account) => account.keptAccount());
  handle('keepKeptAccount', (account, whose) => account.keepKeptAccount(whose));
  handle('plugins', async () => plugins.list(safeMode));
  handle('pickPlugin', async (_account, kind) => {
    const development = kind === 'development';
    const folder = await chooseFolder({
      title: development ? 'Load a plugin folder for development' : 'Install a plugin',
      buttonLabel: development ? 'Load' : 'Choose',
      properties: ['openDirectory'],
    });
    return folder === null ? null : plugins.pick(folder, development);
  });
  handle('approvePlugin', (_account, token) => plugins.approve(token));
  handle('setPluginEnabled', (_account, id, enabled) => plugins.setEnabled(id, enabled));
  handle('setPluginOwnParts', (_account, id, regions) => plugins.setOwnParts(id, regions));
  handle('reloadPlugin', (_account, id) => plugins.reload(id));
  handle('removePlugin', (_account, id) => plugins.remove(id));
  // Plugins installed from a folder are the computer's; what each may do is an account's.
  const named = (account: DesktopAccount, accountId: unknown) =>
    pluginsName(account, AccountId.parse(accountId));
  handle('pluginAccess', async (account, id) => plugins.access(named(account, id)));
  handle('setPluginAccess', (account, id, pluginId, scopes) =>
    plugins.setAccess(named(account, id), pluginId, scopes),
  );
  handle('pluginSettings', async (account, id) => plugins.settings(named(account, id)));
  handle('setPluginSettings', (account, id, pluginId, settings) =>
    plugins.setSettings(named(account, id), pluginId, settings),
  );
  handle('pluginsOffHere', async (account, id) => plugins.offHere(named(account, id)));
  handle('setPluginsOffHere', (account, id, pluginIds) =>
    plugins.setOffHere(named(account, id), pluginIds),
  );
  handle('libraryPlugins', (account, approved) => of(account).library.sync(approved));
  handle('pluginUpload', (_account, id) => plugins.uploadFiles(id));
  handle('setSafeMode', async (_account, on) => setSafeMode(on === true));
  handle('windowAction', async (_account, action) =>
    windowAction(z.enum(WINDOW_ACTIONS).parse(action)),
  );
  handle('setLanguage', async (_account, language) => {
    const next = wordsFor(z.string().max(35).parse(language));
    if (JSON.stringify(next) === JSON.stringify(words)) return;
    words = next;
    if (mac) Menu.setApplicationMenu(Menu.buildFromTemplate(macMenu(act, words)));
  });
  handle('windowState', async () =>
    window ? windowState(window) : { maximized: false, fullScreen: false },
  );
  // One that can't be, as a folder nobody may read, stops no other: nothing serves what it holds.
  for (const account of accounts.all())
    await of(account)
      .workshop.load()
      .catch(() => {});
  handle('workshopPreview', (account, files) => of(account).workshop.preview(files));
  handle('workshopExport', (account, files, hash) =>
    of(account).workshop.exportTo(files, hash, () =>
      chooseFolder({
        title: 'Export the plugin into a folder',
        buttonLabel: 'Export here',
        properties: ['openDirectory', 'createDirectory'],
      }),
    ),
  );
  handle('clipping', (account) => clipping.state(of(account).desk));
  handle('setClipping', (account, on) => clipping.set(z.boolean().parse(on), of(account).desk));
  handle('setClipState', async (account, state) => of(account).desk.setPageState(state));
  handle('waitingClips', async (account) => of(account).desk.waiting());
  handle('clipMade', async (account, clipId, page) => of(account).desk.made(clipId, page));
  handle('clipDone', async (account, clipId, outcome) => of(account).desk.done(clipId, outcome));
  handle('clipFolders', async (account, requestId, folders) =>
    of(account).desk.answerFolders(requestId, folders),
  );
  handle('clipImage', (account, clipId, url) => of(account).desk.image(clipId, url));
  // Listening before the window loads, as a helper may be waiting to connect.
  await clipping.start();
  openWindow();
});
