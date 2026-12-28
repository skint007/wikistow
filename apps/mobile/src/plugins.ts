// The person's plugins on the phone (#1270): the library plugins they
// approved, as the web's browser runs them (`browserStore`), with their
// files read from the server with the session, and what they ask of the
// host answered here, with the checks the web's host makes
// (`packages/ui/src/plugins/pages.ts`). Their code runs only in the pages
// that show them (`apps/mobile-editor/src/plugins`), in sandboxed frames
// that reach nothing of the app's: this side holds the session and the
// keys, and gives a plugin only what the web's plugin API gives it.
//
// A plugin whose manifest says it doesn't work on a phone (`platforms`)
// doesn't run here. Its page operations (`host.pages`) are every app's
// (`@wikistow/client/plugin-host`), given the phone's tree, index, editor
// and trash prompt (`PluginPagesTools`).
import type { ClientContext, searchOperations, spaceOperations } from '@wikistow/client';
import type {
  EditingCaller,
  HostPages,
  SearchResultsProps,
  TrashDone,
  TrashPorts,
} from '@wikistow/client/plugin-host';
import type { InstalledPlugin, PluginScope, pluginRoutes } from '@wikistow/contracts';
import { accessNarrows, checkedSettings, offStill } from '@wikistow/client/plugin-manage';
import { themeOptions } from '@wikistow/client/plugin-themes';
import { draftOf } from './plugin-drafts';
import { pageWent } from './withdrawals';
import type { PhoneTheme } from './plugin-theme';
import type { OffHere } from './plugins-off-here';
import { z } from 'zod';

// Loaded as they're needed, as the client library can be only once
// libsodium is ready (`sodium.ts`), after this module is.
const client = () => import('@wikistow/client');
const contracts = () => import('@wikistow/contracts');
const host = () => import('@wikistow/client/plugin-host');

type Tree = Awaited<ReturnType<typeof spaceOperations.loadTree>>;

/** What the record says of an installed plugin, as callers are checked against it. */
type PluginApprovalNow = {
  id: string;
  hash: string;
  enabled: boolean;
  access: readonly PluginScope[];
};

/** A plugin as the phone gives it to a page: approved, turned on, its files read (`PhonePlugin`). */
export type PhonePlugin = {
  plugin: InstalledPlugin;
  access: PluginScope[];
  settings: Record<string, unknown>;
  ui: string | null;
  script: string | null;
  styles: string[];
  /**
   * How many times it read under page access wider than a listing then
   * gave it (#1485): a page runs it afresh when this changes, though the
   * access listed may be what it ran with, as after a widening it read
   * under and a narrowing back. None where nothing restarts it, as the
   * workshop's builds.
   */
  restart?: number;
};

/** What a page runs (`PluginSet`): the plugins, and the frame's runtime they run with. */
export type PluginSet = { runtime: string; plugins: PhonePlugin[] };

/**
 * A theme a running plugin offers, as a listing names it: its stylesheet is
 * read after the listing ends (`#readSheets`, #1474), so no page waits on it.
 */
type ListedTheme = Omit<PhoneTheme, 'css'> & {
  /** The version of the plugin that offers it, as the record must still have it on. */
  version: string;
  /** Its stylesheet's file, as `#file` reads it and `#sheets` keeps it. */
  sheet: { plugin: InstalledPlugin; path: string; key: string };
};

/**
 * One listing of the session's plugins (#1448): what pages run, and the
 * themes those plugins offer, found together, so pages and themes go by the
 * same running set. `complete`: nothing was left out for want of the
 * server, as the library's answer or a plugin's file; one that isn't is
 * listed again once the phone can reach the server (`reachable`).
 */
type Listing = {
  set: PluginSet;
  themes: ListedTheme[];
  complete: boolean;
  /** What of it pages and themes go by, to tell whether a listing changed anything. */
  key: string;
};

/** A plugin's refusal, as its page hands it on: the SDK's codes. */
export class PluginRefusal extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'PluginError';
    this.code = code;
  }
}

/**
 * A plugin file the phone can never use, one over `FILE_LIMIT`: a version's
 * files never change, so it is kept refused for the session, and is never
 * a reason to list again (`reachable`).
 */
class FileRefused extends Error {}

const unsupported = () => new PluginRefusal('unsupported', 'The phone can’t do that yet');
const invalid = () => new PluginRefusal('invalid', 'Invalid arguments or ID');

/** The most a plugin's file may be, as text: more than any the library takes. */
export const FILE_LIMIT = 5 * 1024 * 1024;

/** How long a listing stands before a page asks for it again. */
export const LISTED_MS = 60_000;

/**
 * How long after a listing that left something out it is tried again,
 * while the server can be reached: doubled after each in a row, up to a
 * listing's own minute.
 */
export const RETRY_FIRST_MS = 2_000;

/** Whether a plugin says it works on a phone: one that doesn't say runs, as on the web. */
export const runsOnPhone = (plugin: InstalledPlugin) => plugin.manifest.platforms?.phone !== 'none';

/**
 * What plugins' page operations need of the app beyond the session, as the
 * web's host gives them its sidebar's tree, its index and its prompts.
 */
export type PluginPagesTools = {
  /** A space's tree as the Pages tab shows it, with what waits on this phone. */
  tree: (spaceId: string) => Promise<Tree>;
  /** The session's search index, as up to date as the trees (`PhoneIndex.latest`). */
  index: () => Promise<searchOperations.PageIndex>;
  /** What the tree lists folders and pages by where names decide the order, in the app's words. */
  labels: {
    folder: (folder: Tree['folders'][number]) => string;
    page: (page: Tree['pages'][number]) => string;
  };
  /** A plugin changed a space's tree (a page or folder made, something moved): it shows. */
  changed: (spaceId: string) => void;
  /** The trash's lists, prompt and Delete, as the phone's own (`trashFor`). */
  trash: Pick<TrashPorts, 'spaces' | 'adder' | 'remove'> & {
    /**
     * One move to the trash's trees, which name its pages, and its question,
     * which goes by what the phone trusted as those were read (#1479).
     */
    asking: () => Pick<TrashPorts, 'tree' | 'ask'>;
    /** How it went, once anything was tried: the trees show it, and a notice says so, with Undo. */
    after: (plugin: string, done: TrashDone) => void;
  };
};

/** What the plugins need of the session. */
export type PluginTools = {
  ctx: ClientContext;
  /** The signed-in server's origin, which plugin files are served from. */
  server: string;
  /** `fetch` with the session, as its requests are sent. */
  fetch: typeof fetch;
  /** What their page operations need of the app. */
  pages: PluginPagesTools;
  /** The plugins turned off on this phone only (#1383), which don't run here. */
  offHere?: OffHere;
};

/**
 * Who asks: a plugin by its ID and the version that runs in the page that
 * asks (its installed hash), or `''` for both in a page's own call (#1394).
 */
export type CallFrom = { pluginId: string; version: string };

/** Where a call came from, which answers what only it can: the page shown. */
export type CallPlace = {
  /** The page shown there, which a handle's calls name only; null on a plugin's own page. */
  page: { spaceId: string; pageId: string } | null;
  /**
   * What a handle's `read` gives: the draft as typed and saved, or the
   * version shown; in the reader, the version the handle was made for
   * (`shown`, as the page said it), if the page showed it. As `from`, the
   * plugin and version the call names, reads it.
   */
  read: (from: CallFrom, shown?: unknown) => Promise<unknown>;
  /** Open a page, in the version named if one is, as `host.app.navigate` goes to one. */
  open: (page: { spaceId: string; pageId: string; version?: 'draft' | 'published' }) => void;
  /** A plugin moved `page` to the trash: the place leaves it if it shows it. */
  left?: (page: { spaceId: string; pageId: string }) => void;
  /**
   * Open one of a plugin's own pages (`app.view`), as `host.app.navigate`
   * goes to one, for `why` (`NavigateWhy`): true if it opened, false if
   * the place couldn't now (not in front); a `PluginRefusal` where the
   * place opens none for that reason.
   */
  openView?: (view: { pluginId: string; viewId: string }, why: NavigateWhy) => boolean;
};

/**
 * Why a plugin navigates to one of its own pages (#1401), as its page says:
 * the person just tapped in the frame that asked (`activated`), or a frame
 * asked as it runs the plugin's `activate` (`starting`), its home (`home`)
 * or a view's. Neither, as a view drawn afresh asking by itself later,
 * opens nothing but from the plugin's own command, in its home.
 */
export type NavigateWhy = { activated: boolean; starting: boolean; home: boolean };

/** Each part on its own: one a page doesn't say is false, never the rest with it. */
const NavigateWhy = z
  .object({
    activated: z.boolean().catch(false),
    starting: z.boolean().catch(false),
    home: z.boolean().catch(false),
  })
  .catch({ activated: false, starting: false, home: false });

/** The person's own navigation (a tap, a command), or the plugin's start: what may open a plugin's page. */
export const mayOpenView = (why: NavigateWhy) => why.activated || why.starting;

/** Refused where a plugin's page opens only on what the person did. */
export const notOpened = () =>
  new PluginRefusal('unsupported', 'A plugin’s page opens on a tap, its command, or as it starts');

/** The session's plugins: listed, their files read, kept for the session. */
export class PhonePlugins {
  readonly #tools: () => PluginTools;
  readonly #runtime: () => Promise<string>;
  /** Each file read, by plugin, version and path: a version's files never change. */
  readonly #files = new Map<string, Promise<string>>();
  #listed: { at: number; listing: Promise<Listing> } | null = null;
  /** The last listing that ended, which themes are read from (`themesNow`). */
  #last: Listing | null = null;
  /** The newest listing asked for failed, with or without one standing before it. */
  #failed = false;
  /** Listings asked for and not ended yet. */
  #listing = 0;
  /**
   * The next listing was told of before it was asked (`changed`): what
   * hears of changes asks for it then, so its end tells nobody again.
   */
  #toldAhead = false;
  /** Whether the phone can reach the server now: online, the session confirmed (`reachable`). */
  #reachable = false;
  #retry: { timer: ReturnType<typeof setTimeout> | null; pause: number } = {
    timer: null,
    pause: RETRY_FIRST_MS,
  };
  /** What decides what runs, as last told (`#goesBy`, `recordChanged`). */
  #heardRecord: string | null = null;
  /** The client library's plugin operations, once loaded: what reads the record now. */
  #operations: Awaited<ReturnType<typeof client>>['pluginOperations'] | null = null;
  /**
   * A newer version of the account's record than the session holds, heard
   * of from the server and checked (`observe`, #1442): what the phone runs
   * goes by its plugin approvals until the session holds one as new.
   */
  #observed: { version: number; book: ClientContext['contacts']['book'] } | null = null;
  /** The themes last given (`themesNow`), kept while the same, so what draws them keeps its own. */
  #themesGiven: readonly PhoneTheme[] = [];
  /**
   * Each theme stylesheet read, by its file (#1474): read after the listing
   * that names it ends, outside the listings' turns, so a slow one holds up
   * no page; a theme shows once its stylesheet is here.
   */
  readonly #sheets = new Map<string, string>();
  /** The last listing's stylesheets being read: how that went is said once they are. */
  #sheetsFor: Listing | null = null;
  /** The last listing's stylesheets were read and one couldn't be, for want of the server. */
  #sheetsShort = false;
  /** Told as a theme's stylesheet comes in (`subscribeThemes`). */
  readonly #themeListeners = new Set<() => void>();
  /** The library as last listed in this session, for when the server is away. */
  #library: pluginRoutes.LibraryPlugin[] | null = null;
  readonly #listeners = new Set<() => void>();
  /** How many times the plugins changed in this session, for what draws them (`changes`). */
  #changes = 0;
  /**
   * The plugins, by version, that opened one of their pages as they
   * started, once a session (#1401): each page on the phone starts them
   * again, where the web starts them once, so a page opened that way that
   * starts them again opens nothing more.
   */
  readonly #openedAtStart = new Set<string>();
  /** The page access a listing was last renewed for, as the record had it (`searchResultsFor`). */
  #renewedFor: string | null = null;
  #ended = false;
  /**
   * Listings one at a time, each after the one before: a listing never
   * ends after a newer one, so the last that ended is what holds.
   */
  #listingQueue: Promise<unknown> = Promise.resolve();
  /**
   * What the last listing that ended runs, by plugin and version: a call
   * answered from an older set never starts one it left out.
   */
  #running: ReadonlyMap<string, string> | null = null;
  /**
   * Each running plugin's writes this minute and its unloading, as the web's
   * runtime keeps them for a loaded plugin: aborted once it no longer runs,
   * or once its page access narrows (#1470), so what it asked under the
   * access before is never answered. `access`: the widest it has had since.
   */
  readonly #callers = new Map<
    string,
    {
      key: string;
      access: readonly PluginScope[];
      write: () => void;
      stop: AbortController;
      /**
       * The start of it, by its page's number for it, that makes the
       * writes it makes as it starts (#1469), once a session at its
       * version: the first to ask (`start.writes`). Kept across a
       * narrowing, as its writes this minute are: the web starts it once.
       */
      starts: { writer: string | null };
    }
  >();
  /**
   * The page access each plugin was answered under since a listing last
   * gave it (#1485), by its ID: kept however its callers go, as it is
   * turned off and on or its version changes, so a read under access
   * since narrowed is never forgotten before a listing looks at it.
   */
  readonly #answered = new Map<string, PluginScope[]>();
  /** Each plugin's restarts this session (`PhonePlugin.restart`). */
  readonly #restarts = new Map<string, number>();

  constructor(tools: () => PluginTools, runtime: () => Promise<string>) {
    this.#tools = tools;
    this.#runtime = runtime;
  }

  /**
   * Told when the plugins change: one turned on or off, its page access or
   * settings changed, here or on another device (`recordChanged`), and when
   * a listing ends that changed what runs or the themes, as the first that
   * works after an offline start. Pages and themes ask again.
   */
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /** How many times the plugins changed in this session: what You's plugin screens draw again by. */
  changes = () => this.#changes;

  /**
   * Told as the themes may have changed (`themesNow`): whenever the plugins
   * change (`subscribe`), and as a theme's stylesheet comes in after its
   * listing (#1474), which tells the pages nothing.
   */
  subscribeThemes = (listener: () => void) => {
    this.#themeListeners.add(listener);
    const stop = this.subscribe(listener);
    return () => {
      this.#themeListeners.delete(listener);
      stop();
    };
  };

  /**
   * What a page runs now: listed again once the listing is a minute old. A
   * listing that fails while one before it stands keeps that one, as the
   * web keeps what runs while the server is away.
   */
  set(): Promise<PluginSet> {
    return this.#current().then(({ set }) => set);
  }

  /** The listing standing, or a new one once it is a minute old. */
  #current(): Promise<Listing> {
    const now = Date.now();
    if (this.#listed && now - this.#listed.at < LISTED_MS) return this.#listed.listing;
    const before = this.#listed?.listing;
    const toldAhead = this.#toldAhead;
    this.#toldAhead = false;
    this.#listing += 1;
    // A try waiting is this one: its end says whether another is needed.
    if (this.#retry.timer) clearTimeout(this.#retry.timer);
    this.#retry.timer = null;
    const asked = this.#listingQueue.then(() => this.#list());
    const listing = asked.catch((error: unknown) => {
      if (before) return before;
      throw error;
    });
    this.#listingQueue = listing.catch(() => {});
    this.#listed = { at: now, listing };
    void asked.then(
      (ended) => this.#listingEnded(ended, toldAhead),
      () => {
        // One that fails isn't kept: the next page asks again.
        if (this.#listed?.listing === listing && !before) this.#listed = null;
        this.#failedListing();
      },
    );
    return listing;
  }

  /**
   * A listing ended: it holds, and what goes by it is told if it changed
   * anything, unless it was told of before it was asked (`changed`). The
   * first, after none failed, tells nobody: all that asked wait for it.
   */
  #listingEnded(listing: Listing, toldAhead: boolean) {
    this.#listing -= 1;
    if (this.#ended) return;
    const before = this.#last;
    const failedBefore = this.#failed;
    this.#last = listing;
    this.#failed = false;
    if (listing.complete && listing.themes.every(({ sheet }) => this.#sheets.has(sheet.key)))
      this.#retry.pause = RETRY_FIRST_MS;
    const changed = before ? before.key !== listing.key : failedBefore;
    if (changed && !toldAhead) this.#tell();
    this.#readSheets(listing);
    this.#retryIfShort();
  }

  /**
   * Read the stylesheets of the themes `listing` offers, after it ended
   * (#1474): each read once a session, as a version's files never change.
   * The themes are told as each comes in; one that can't be read, for want
   * of the server, is read again with the next listing (`reachable`).
   */
  #readSheets(listing: Listing) {
    const owed = listing.themes.filter(({ sheet }) => !this.#sheets.has(sheet.key));
    this.#sheetsFor = owed.length > 0 ? listing : null;
    this.#sheetsShort = false;
    if (owed.length === 0) return;
    let short = false;
    void Promise.all(
      owed.map(async ({ sheet }) => {
        try {
          const css = await this.#file(sheet.plugin, sheet.path);
          if (this.#ended) return;
          this.#sheets.set(sheet.key, css);
          if (this.#last === listing) for (const listener of [...this.#themeListeners]) listener();
        } catch (error) {
          if (!(error instanceof FileRefused)) short = true;
        }
      }),
    ).then(() => {
      // A newer listing's own reads say how it went.
      if (this.#ended || this.#sheetsFor !== listing) return;
      this.#sheetsFor = null;
      this.#sheetsShort = short;
      if (!short && listing.complete) this.#retry.pause = RETRY_FIRST_MS;
      this.#retryIfShort();
    });
  }

  #failedListing() {
    this.#listing -= 1;
    if (this.#ended) return;
    this.#failed = true;
    this.#retryIfShort();
  }

  /** Tell what draws the plugins that they changed: they ask again. */
  #tell() {
    this.#changes += 1;
    for (const listener of [...this.#listeners]) listener();
  }

  /**
   * Whether the phone can reach the server now: online, and the session
   * confirmed, so the record it lists by is the server's (#1448). While it
   * can, a listing that failed or left something out is asked again, at
   * once as it comes back, then after a pause that doubles each time.
   */
  reachable(on: boolean) {
    if (this.#ended) return;
    const was = this.#reachable;
    this.#reachable = on;
    if (!on) {
      if (this.#retry.timer) clearTimeout(this.#retry.timer);
      this.#retry = { timer: null, pause: RETRY_FIRST_MS };
      return;
    }
    if (!was) this.#retryIfShort(true);
  }

  /** List again if the last listing failed or left something out, while the server can be reached. */
  #retryIfShort(now = false) {
    if (this.#ended || !this.#reachable || this.#retry.timer) return;
    // One under way says how it went as it ends.
    if (this.#listing > 0) return;
    const listed = !this.#failed && this.#last?.complete;
    // Its stylesheets being read say how they went as they end; a listing
    // that left a plugin out is asked again meanwhile, never after them.
    if (listed && (this.#sheetsFor || !this.#sheetsShort)) return;
    const pause = now ? 0 : this.#retry.pause;
    if (!now) this.#retry.pause = Math.min(this.#retry.pause * 2, LISTED_MS);
    this.#retry.timer = setTimeout(() => {
      this.#retry.timer = null;
      // One asked meanwhile says how it went as it ends.
      if (this.#ended || !this.#reachable || this.#listing > 0) return;
      this.#listed = null;
      void this.#current().catch(() => {});
    }, pause);
  }

  /**
   * List what runs now. The files of the versions the record names as it
   * begins are read first, with the frame's runtime; what runs, with its
   * access and settings, is then read from the record and this phone's
   * choices as they are once all of that is in, and nothing read before
   * the waits is given: one turned off, here or for the account, changed or
   * replaced meanwhile runs as it is now, or not at all. One approved
   * meanwhile waits for the next listing, which its change asks for.
   */
  async #list(): Promise<Listing> {
    const { ctx } = this.#tools();
    const { approvedPlugins, pluginOperations } = await client();
    this.#operations = pluginOperations;
    const { pluginRoutes } = await contracts();
    const approvals = this.#approvalsIn(pluginOperations)(ctx);
    // As it was as they were read: the session may be confirmed before this ends.
    const waits = ctx.trust.byOwnOnly;
    this.#heardRecord ??= this.#goesBy(pluginOperations);
    const runtime = this.#runtime();
    if (approvals.length === 0) {
      const text = await runtime;
      this.#reconcile(this.#approvalsIn(pluginOperations), []);
      // Those that wait for the record (`#approvalsIn`) are listed again once it is confirmed.
      return listingOf({ runtime: text, plugins: [] }, [], !waits);
    }
    // Left out for want of the server: listed again once it answers.
    let complete = true;
    let library: pluginRoutes.LibraryPlugin[];
    try {
      library = (
        await ctx.api.call(pluginRoutes.listPlugins, {
          query: {
            have: pluginRoutes.haveQuery(approvals.map(({ hash }) => hash)),
            manifest: pluginRoutes.MANIFEST_READ,
          },
        })
      ).plugins;
      this.#library = library;
    } catch (error) {
      if (!this.#library) throw error;
      library = this.#library;
      complete = false;
    }
    /** Which plugins may run, as the record and this phone's choices are when asked. */
    const runnable = () => {
      const now = this.#approvalsIn(pluginOperations)(ctx);
      const off = this.#offHere(now);
      return approvedPlugins(library, now).flatMap((plugin) => {
        const approval = now.find(({ id }) => id === plugin.manifest.id);
        return approval && plugin.enabled && runsOnPhone(plugin) && !off.includes(approval.id)
          ? [{ plugin, approval }]
          : [];
      });
    };
    // Each one's files by version: a version's files never change. One
    // whose files can't be read now doesn't run, and is read again with the
    // next listing. Its themes' stylesheets are read once this ends
    // (`#readSheets`, #1474), so no page waits on them.
    const read = new Map<string, Pick<PhonePlugin, 'ui' | 'script' | 'styles'> | null>();
    const [text] = await Promise.all([
      runtime,
      Promise.all(
        runnable().map(async ({ plugin }) => {
          const { manifest } = plugin;
          const files = await Promise.all([
            manifest.ui ? this.#file(plugin, manifest.ui) : null,
            manifest.script ? this.#file(plugin, manifest.script) : null,
            Promise.all(manifest.styles.map((file) => this.#file(plugin, file))),
          ]).then(
            ([ui, script, styles]) => ({ ui, script, styles }),
            (error: unknown) => {
              // Left out for want of the server, unless it never can run here.
              if (!(error instanceof FileRefused)) complete = false;
              return null;
            },
          );
          read.set(`${manifest.id}/${plugin.key}`, files);
        }),
      ),
    ]);
    // What runs, read after every wait, from the record as it is now: one
    // turned off or narrowed meanwhile is listed as it is now, or not at all.
    const runs = runnable().flatMap(({ plugin, approval }) => {
      const files = read.get(`${plugin.manifest.id}/${plugin.key}`);
      const themes = themeOptions([plugin]).map(({ stylesheet, ...option }): ListedTheme => ({
        ...option,
        version: plugin.key,
        sheet: { plugin, path: stylesheet, key: fileKey(plugin, stylesheet) },
      }));
      return files ? [{ plugin, approval, files, themes }] : [];
    });
    const listed = runs.map(({ plugin, approval, files }): PhonePlugin => ({
      plugin,
      access: approval.access,
      settings: approval.settings,
      ...files,
      restart: this.#restartFor(plugin.manifest.id, approval.access),
    }));
    // The themes those it runs offer, in plugin order.
    const themes = runs.flatMap((each) => each.themes);
    this.#reconcile(
      this.#approvalsIn(pluginOperations),
      listed.map(({ plugin }) => plugin),
    );
    return listingOf({ runtime: text, plugins: listed }, themes, complete);
  }

  /**
   * Unload every caller whose plugin the account's record, as it is now,
   * no longer has turned on at the version it runs, or the last listing
   * that ended doesn't run, as a version taken out of the library: what it
   * does from now on fails, as the web unloads a plugin turned off, removed
   * or replaced. `running`: what a listing that just ended runs, which
   * holds from now on.
   */
  #reconcile(
    approvalsOf: (ctx: ClientContext) => readonly PluginApprovalNow[],
    running?: readonly InstalledPlugin[],
  ) {
    if (this.#ended) return;
    if (running) this.#running = new Map(running.map((plugin) => [plugin.manifest.id, plugin.key]));
    const approvals = approvalsOf(this.#tools().ctx);
    const off = this.#offHere(approvals);
    for (const [id, caller] of this.#callers) {
      const approval = approvals.find((each) => each.id === id);
      const approved = approval?.enabled && approval.hash === caller.key && !off.includes(id);
      if (approved && (!this.#running || this.#running.get(id) === caller.key)) {
        // Narrowed (#1470): what it asked before fails, and its writes this
        // minute still count, as in `#callerOf`.
        if (accessNarrows(caller.access, approval.access)) {
          caller.stop.abort();
          this.#callers.set(id, { ...caller, stop: new AbortController() });
        }
        this.#callers.get(id)!.access = approval.access;
        continue;
      }
      caller.stop.abort();
      this.#callers.delete(id);
    }
  }

  /**
   * `id` was answered under `access`, as the record had it when a call of
   * its read it (#1485): noted beside what it was answered under before.
   */
  #noteAnswered(id: string, access: readonly PluginScope[]) {
    const before = this.#answered.get(id) ?? [];
    const key = (scope: PluginScope) => JSON.stringify(scope);
    const known = new Set(before.map(key));
    const added = access.filter((scope) => !known.has(key(scope)));
    if (added.length > 0 || !this.#answered.has(id)) this.#answered.set(id, [...before, ...added]);
  }

  /**
   * `id`'s restarts, as a listing gives it `access` (#1485): one more when
   * it was answered under access this doesn't keep since a listing last
   * gave it, which a page that never heard of the wider access would miss.
   * From then on it is as answered under `access`.
   */
  #restartFor(id: string, access: readonly PluginScope[]): number {
    const answered = this.#answered.get(id);
    if (answered && accessNarrows(answered, access))
      this.#restarts.set(id, (this.#restarts.get(id) ?? 0) + 1);
    this.#answered.set(id, [...access]);
    return this.#restarts.get(id) ?? 0;
  }

  /**
   * Each plugin answered under page access the record as it is now doesn't
   * keep runs afresh (#1485), as `#restartFor` counts it: true if any. The
   * record may have narrowed back to what a listing gave, its key as
   * before, but what drew from the wider read must go. Counted once: from
   * then on it is as answered under the access now.
   */
  #restartNarrowed(approvals: readonly PluginApprovalNow[]): boolean {
    let any = false;
    for (const [id, answered] of this.#answered) {
      const approval = approvals.find((each) => each.id === id);
      if (!approval || !accessNarrows(answered, approval.access)) continue;
      this.#restartFor(id, approval.access);
      any = true;
    }
    return any;
  }

  /**
   * The plugins off on this phone that the account still approves:
   * `approvals`, as the phone goes by them now (`#approvalsIn`). One the
   * session's own record no longer approves is forgotten for good, so a
   * later install starts on, as on the web; a removal seen only in a newer
   * version heard of (`observe`) leaves it kept until the session's record
   * has it too, as the session may still go by one that approves it.
   */
  #offHere(approvals: readonly { id: string }[]): readonly string[] {
    const offHere = this.#tools().offHere;
    if (!offHere) return [];
    const kept = offHere.get();
    const operations = this.#operations;
    if (operations && !this.#tools().ctx.trust.byOwnOnly) {
      const still = offStill(kept, operations.listPluginApprovals(this.#tools().ctx));
      if (still.length < kept.length) offHere.set(still);
      return offStill(still, approvals);
    }
    return offStill(kept, approvals);
  }

  /**
   * Everything that decides what runs, as one key: the approvals the phone
   * goes by now (`#approvalsIn`) and the plugins off on this phone, as the
   * session's own record leaves them (`#offHere`, which forgets those it no
   * longer approves). Whatever changes either, a record taken, one heard
   * of, a choice forgotten by another read, changes this.
   */
  #goesBy(operations: Awaited<ReturnType<typeof client>>['pluginOperations']): string {
    const approvals = this.#approvalsIn(operations)(this.#tools().ctx);
    return JSON.stringify([recordKey(approvals), this.#offHere(approvals)]);
  }

  /** A plugin's file, as text, read once in the session. */
  #file(plugin: InstalledPlugin, path: string): Promise<string> {
    const key = fileKey(plugin, path);
    let read = this.#files.get(key);
    if (!read) {
      const { server, fetch: send } = this.#tools();
      read = (async () => {
        const { pluginRoutes } = await contracts();
        const url = `${server}${pluginRoutes.fileUrl(plugin.manifest.id, plugin.key, path)}`;
        const answer = await send(url, { signal: AbortSignal.timeout(30_000) });
        if (!answer.ok) throw new Error(`${path} answered ${answer.status}`);
        const text = await answer.text();
        if (text.length > FILE_LIMIT) throw new FileRefused(`${path} is too large`);
        return text;
      })();
      this.#files.set(key, read);
      // One that fails is read again next time, unless it never can be.
      read.catch((error: unknown) => {
        if (error instanceof FileRefused) return;
        if (this.#files.get(key) === read) this.#files.delete(key);
      });
    }
    return read;
  }

  /**
   * The themes the running plugins offer (#1270), from the last listing
   * that ended (#1448), in plugin order, each once its stylesheet is read
   * (#1474): only those whose plugin the record, as it is now, still has
   * turned on at the version listed, and this phone doesn't keep off, so
   * one turned off goes at once, while the plugins are listed again. The
   * same list while nothing changed.
   */
  themesNow(): readonly PhoneTheme[] {
    const last = this.#last;
    const operations = this.#operations;
    if (!last || !operations || this.#ended) return this.#given([]);
    const approvals = this.#approvalsIn(operations)(this.#tools().ctx);
    const off = this.#offHere(approvals);
    const running = this.#running;
    return this.#given(
      last.themes.flatMap(({ version, sheet, ...theme }) => {
        const approval = approvals.find(({ id }) => id === theme.pluginId);
        const css = this.#sheets.get(sheet.key);
        const on =
          css !== undefined &&
          approval?.enabled &&
          approval.hash === version &&
          !off.includes(theme.pluginId) &&
          (!running || running.get(theme.pluginId) === version);
        return on ? [{ ...theme, css }] : [];
      }),
    );
  }

  /** `themes`, as the same list given last if nothing in it changed, field by field. */
  #given(themes: PhoneTheme[]): readonly PhoneTheme[] {
    const was = this.#themesGiven;
    const same =
      was.length === themes.length &&
      themes.every((theme, at) => {
        const before = was[at]!;
        return (
          before.pluginId === theme.pluginId &&
          before.pluginName === theme.pluginName &&
          before.id === theme.id &&
          before.name === theme.name &&
          before.base === theme.base &&
          before.css === theme.css
        );
      });
    if (!same) this.#themesGiven = themes;
    return this.#themesGiven;
  }

  /**
   * The person's plugins changed, as under You's Installed (#1271): listed
   * afresh at the next page, and every page told now.
   */
  changed() {
    if (this.#ended) return;
    // One turned off, removed or replaced is unloaded at once, as the web
    // unloads it, whether or not a page lists them again.
    // The record as it is now is told of: a write of this phone's, told of
    // by its screen, isn't told of again as the record it took (`recordChanged`).
    // So is a restart it owes (#1485): the look at the record this write
    // took then finds none left, and tells nobody again.
    if (this.#operations) {
      this.#heardRecord = this.#goesBy(this.#operations);
      this.#restartNarrowed(this.#approvalsIn(this.#operations)(this.#tools().ctx));
    }
    void client()
      .then(({ pluginOperations }) => this.#reconcile(this.#approvalsIn(pluginOperations)))
      .catch(() => {});
    this.#listed = null;
    // What hears of it asks for the next listing now.
    this.#toldAhead = true;
    this.#tell();
  }

  /**
   * The record's plugin approvals as the phone goes by them: the session's,
   * or those of a newer version heard of from the server (`observe`) while
   * the session holds none as new. None while the record kept here is out
   * of date (`byOwnOnly`, #1560): one may have been turned off since.
   */
  #approvalsIn(operations: Awaited<ReturnType<typeof client>>['pluginOperations']) {
    return (ctx: ClientContext) => {
      if (ctx.trust.byOwnOnly) return [];
      const observed = this.#observed;
      const held = ctx.contacts.book.mark?.version ?? 0;
      if (!observed || observed.version <= held) return operations.listPluginApprovals(ctx);
      return operations.listPluginApprovals({
        ...ctx,
        contacts: { ...ctx.contacts, book: observed.book },
      });
    };
  }

  /**
   * A newer version of the account's record, written on another device and
   * read and checked as the server said it changed (`readNewerContacts`,
   * #1442). The session doesn't take it; the phone's plugins go by its
   * approvals until the session holds a version as new (its next write
   * merges it), so one turned off or narrowed there stops drawing here.
   */
  observe(book: ClientContext['contacts']['book']) {
    if (this.#ended || !book.mark) return;
    if (this.#observed && book.mark.version <= this.#observed.version) return;
    this.#observed = { version: book.mark.version, book };
    this.recordChanged();
  }

  /**
   * The session took a newer contacts record (`watchContacts`): one written
   * on another device, heard from the server (#1442), or merged by a write
   * of this phone's. If it changed what the person approved of plugins, on
   * or off, their version, page access, own parts or settings, it is as
   * after a change under You: what runs is unloaded or listed again, and
   * every place told, so none draws what the old listing allowed.
   */
  recordChanged() {
    if (this.#ended) return;
    // Looked at once what took the record is done, as a screen under You
    // telling of its own write (`changed`), which then needs no more.
    void new Promise((resolve) => setTimeout(resolve, 0))
      .then(client)
      .then(({ pluginOperations }) => {
        if (this.#ended) return;
        this.#operations = pluginOperations;
        // Everything that decides what runs, the choices off here as the
        // session's record now leaves them included: told if any changed.
        // So is a plugin that read under page access the record no longer
        // gives, though the record is as before for it, as after a widening
        // and a narrowing back between two of these looks (#1485).
        const key = this.#goesBy(pluginOperations);
        const restarted = this.#restartNarrowed(
          this.#approvalsIn(pluginOperations)(this.#tools().ctx),
        );
        if (key === this.#heardRecord && !restarted) return;
        this.#heardRecord = key;
        this.changed();
      })
      .catch(() => {});
  }

  /**
   * Answer `call` for `pluginId` as the web's host answers it, or refuse
   * it: the plugin must be one the phone runs, and every page it reads is
   * checked against its page access as the person set it now, capped by
   * its manifest. It is answered as the version the page runs (`from`),
   * and refused once that no longer runs, as while a page still runs the
   * version before an update (#1394). `place` is the page that asked, for
   * the page shown there.
   */
  async answer(from: CallFrom, call: string, args: unknown[], place: CallPlace): Promise<unknown> {
    if (this.#ended) throw new PluginRefusal('unloaded', 'The plugin was turned off');
    const { pluginId, version } = from;
    const set = await this.set();
    const plugin = set.plugins.find((each) => each.plugin.manifest.id === pluginId)?.plugin;
    // A page's own call (`app.navigate` from its location) names no plugin.
    if (!plugin && call !== 'app.navigate')
      throw new PluginRefusal('unloaded', 'The plugin isn’t running');
    // Another version runs now: what the page runs is unloaded once it hears.
    if (plugin && plugin.key !== version)
      throw new PluginRefusal('unloaded', 'That version of the plugin no longer runs');
    const { ctx } = this.#tools();
    const [first] = args;
    const { pluginFailure, pluginOperations } = await client();
    const { PageId, SpaceId } = await contracts();
    const Ref = z.object({ spaceId: SpaceId, pageId: PageId });
    try {
      // As the record has it now, whatever the listing it was found in: a
      // version replaced or turned off since that listing began is refused.
      const asked = plugin ? await this.#callerOf(plugin) : null;
      /**
       * What a read found, unless the plugin stopped running meanwhile, or
       * its page access narrowed (#1470), as `pagesFor` checks.
       */
      const still = async <T>(found: T): Promise<T> => {
        if (plugin && (await this.#callerOf(plugin)).stop !== asked?.stop)
          throw new PluginRefusal('unloaded', 'The plugin’s page access changed');
        return found;
      };
      if (call.startsWith('pages.')) {
        if (!plugin) throw invalid();
        const pages = await this.#pages(plugin, place);
        const name = call.slice('pages.'.length) as keyof HostPages;
        if (!Object.hasOwn(pages, name)) throw unsupported();
        const run = pages[name] as (...given: unknown[]) => Promise<unknown>;
        return await run(...args);
      }
      switch (call) {
        case 'handle.read': {
          const ref = Ref.parse(first);
          if (!place.page || ref.spaceId !== place.page.spaceId || ref.pageId !== place.page.pageId)
            throw invalid();
          return await still(await place.read(from, args[1]));
        }
        case 'app.spaces':
          if (!plugin) throw invalid();
          return await still(await this.#spaces(plugin));
        case 'app.navigate': {
          // A page, or one of the plugin's own pages; one named wrongly is
          // invalid, as the SDK says.
          const kind =
            typeof first === 'object' && first !== null && 'kind' in first ? first.kind : null;
          if (kind === 'plugin') {
            // As the page's runtime names it (`createLocation`): the plugin
            // whose page it is, which must be one running.
            const view = z
              .object({
                kind: z.literal('plugin'),
                pluginId: z.string(),
                viewId: z.string().min(1),
              })
              .safeParse(first);
            if (!view.success) throw invalid();
            if (!place.openView) throw unsupported();
            const named = view.data.pluginId;
            const running = set.plugins.find((each) => each.plugin.manifest.id === named);
            if (!running) throw new PluginRefusal('unloaded', 'The plugin isn’t running');
            // As the record has it now, as its page operations are checked.
            await this.#callerOf(running.plugin);
            const why = NavigateWhy.parse(args[1]);
            // Its start opens one page a session; the person's own taps any.
            const started = `${named}/${running.plugin.key}`;
            const atStart = why.starting && !why.activated;
            // Started again on another page or frame, it is answered as done,
            // as the web answers once: a plugin waiting on it starts.
            if (atStart && this.#openedAtStart.has(started)) return null;
            const opened = place.openView({ pluginId: named, viewId: view.data.viewId }, why);
            if (opened && atStart) this.#openedAtStart.add(started);
            return null;
          }
          if (kind !== 'page') throw unsupported();
          const to = z
            .object({
              kind: z.literal('page'),
              spaceId: SpaceId,
              pageId: PageId,
              version: z.enum(['draft', 'published']).optional(),
            })
            .safeParse(first);
          if (!to.success) throw invalid();
          const { spaceId, pageId, version } = to.data;
          place.open({ spaceId, pageId, ...(version && { version }) });
          return null;
        }
        case 'settings.set':
          if (!plugin) throw invalid();
          // One of its writes this minute, as its page writes are (`writeLimit`).
          (await this.#callerOf(plugin)).write();
          // Checked against the version's own fields, as the web's runtime checks them.
          await pluginOperations.setPluginSettings(
            ctx,
            pluginId,
            checkedSettings(plugin.manifest.settings, {}, () => first),
          );
          // Every page running it hears of it, as the web's other windows do.
          this.changed();
          return null;
        case 'start.writes': {
          // Whether this start of it makes the writes it makes as it starts
          // (#1469): the first to ask, of its version, while it runs.
          if (!plugin || !asked || typeof first !== 'string' || first === '' || first.length > 100)
            throw invalid();
          asked.starts.writer ??= first;
          return asked.starts.writer === first;
        }
        case 'enable':
          if (!plugin || typeof first !== 'boolean') throw invalid();
          await pluginOperations.setPluginEnabled(ctx, pluginId, first);
          // Turned off: unloaded at once, as the web unloads it.
          if (!first) {
            this.#callers.get(pluginId)?.stop.abort();
            this.#callers.delete(pluginId);
          }
          this.changed();
          return null;
      }
    } catch (error) {
      if (error instanceof PluginRefusal) throw error;
      const refused = pluginFailure(error);
      throw new PluginRefusal(refused.code, refused.message);
    }
    throw unsupported();
  }

  /**
   * `plugin`'s caller, made once it runs: its writes this minute, which its
   * page operations and its settings share, as the web counts them, and its
   * unloading. Refused `unloaded` unless the account's record has it on at
   * the version it runs, and the last listing that ended runs it.
   */
  async #callerOf(plugin: InstalledPlugin) {
    const h = await host();
    const { pluginOperations } = await client();
    const { manifest } = plugin;
    // As the record has it now: a listing made before it was turned off,
    // removed or replaced never starts it again.
    const approval = this.#approvalsIn(pluginOperations)(this.#tools().ctx).find(
      ({ id }) => id === manifest.id,
    );
    if (
      !approval?.enabled ||
      approval.hash !== plugin.key ||
      this.#offHere(this.#approvalsIn(pluginOperations)(this.#tools().ctx)).includes(manifest.id)
    ) {
      // What it still has under way stops too, as a trash it is asking.
      this.#reconcile(this.#approvalsIn(pluginOperations));
      throw new PluginRefusal('unloaded', 'The plugin was turned off');
    }
    // Answered from a set older than the last listing that ended, which left it out.
    if (this.#running && this.#running.get(manifest.id) !== plugin.key)
      throw new PluginRefusal('unloaded', 'The plugin isn’t running');
    let own = this.#callers.get(manifest.id);
    if (own && own.key !== plugin.key) {
      // Another version: the one before is unloaded.
      own.stop.abort();
      own = undefined;
    } else if (own && accessNarrows(own.access, approval.access)) {
      // Its page access narrowed (#1470): what it asked before fails, and
      // its writes this minute still count.
      own.stop.abort();
      own = { ...own, stop: new AbortController() };
      this.#callers.set(manifest.id, own);
    }
    if (!own) {
      own = {
        key: plugin.key,
        access: [],
        write: h.writeLimit(),
        stop: new AbortController(),
        starts: { writer: null },
      };
      this.#callers.set(manifest.id, own);
    }
    own.access = approval.access;
    this.#noteAnswered(manifest.id, approval.access);
    return own;
  }

  /**
   * `plugin`'s page operations, as the web's host gives them (`pagesFor`):
   * each checked against its page access as the person set it now, capped
   * by its manifest, at most 30 writes a minute, and failing once it no
   * longer runs. A draft open in the phone's editor changes through it
   * (`draftOf`), and `place` leaves a page the plugin moved to the trash.
   */
  async #pages(plugin: InstalledPlugin, place: CallPlace): Promise<HostPages> {
    const h = await host();
    const { pluginFailure, pluginOperations } = await client();
    const { manifest } = plugin;
    const own = await this.#callerOf(plugin);
    const { write, stop } = own;
    const tools = () => this.#tools();
    // What the phone's own refusals say, as the SDK's.
    const failure = (error: unknown) =>
      error instanceof PluginRefusal
        ? new h.PluginError(error.code as never, error.message)
        : pluginFailure(error);
    const caller: EditingCaller = {
      id: manifest.id,
      version: plugin.key,
      name: manifest.name,
      signal: stop.signal,
      access: manifest.access,
      // Each check as the record has it then, noted as what it was answered under (#1485).
      scopes: () => {
        const access =
          this.#approvalsIn(pluginOperations)(tools().ctx).find(({ id }) => id === manifest.id)
            ?.access ?? [];
        this.#noteAnswered(manifest.id, access);
        return access;
      },
      // Still running as the record has it now, whoever changed it: turned
      // off on another device, and heard in any later read, it is unloaded.
      live: () => {
        if (this.#ended || stop.signal.aborted) return false;
        this.#reconcile(this.#approvalsIn(pluginOperations));
        return !stop.signal.aborted;
      },
      write,
      // Events aren't told to plugins on the phone yet: what it saved shows at once.
      wrote: (page) => tools().pages.changed(page.spaceId),
      changed: (spaceId) => tools().pages.changed(spaceId),
      async open(page, base, change) {
        const draft = draftOf(page.pageId);
        if (!draft || draft.page.spaceId !== page.spaceId) return null;
        // Refused before the editor gets it, which would hold a draft it can't save.
        const text = (value: unknown) => value === undefined || typeof value === 'string';
        if (!text(change.title) || !text(change.markdown))
          throw new PluginRefusal('invalid', 'Invalid arguments or ID');
        const revision = await draft.revise(base, h.payloadChanges(caller, change), caller.live);
        tools().pages.changed(page.spaceId);
        return h.readShown(caller, tools().ctx, page, { version: 'draft', revision });
      },
      tree: (_ctx, spaceId) => tools().pages.tree(spaceId),
      index: () => tools().pages.index(),
      flush: async (page) => {
        await draftOf(page.pageId)?.flush();
      },
      trash: (ctx, pages, mayStill) => {
        const { trash } = tools().pages;
        return h.trashFor(
          caller,
          ctx,
          pages,
          mayStill,
          {
            ...trash,
            ...trash.asking(),
            // What an editor of it holds is saved first, and goes with it;
            // the editor then learns its page is gone (`pageWent`), as when
            // the server refuses it, keeping what was typed after to copy:
            // one still opening too, which no `draftOf` finds yet (#1395).
            flush: caller.flush,
            went: (page) => {
              pageWent(tools().ctx, page.pageId);
              place.left?.(page);
            },
          },
          (done) => trash.after(manifest.name, done),
          failure,
        );
      },
    };
    return h.pagesFor(caller, {
      session: () => tools().ctx,
      failure,
      labels: tools().pages.labels,
    });
  }

  /** `plugin`'s page access as the open account's record holds it now. */
  async #scopes(plugin: InstalledPlugin): Promise<readonly PluginScope[]> {
    const { ctx } = this.#tools();
    const { pluginOperations } = await client();
    const access =
      this.#approvalsIn(pluginOperations)(ctx).find(({ id }) => id === plugin.manifest.id)
        ?.access ?? [];
    // What it is answered under (#1485).
    this.#noteAnswered(plugin.manifest.id, access);
    return access;
  }

  /** The spaces the person can open where `plugin` has page access, as `host.app.spaces` lists them. */
  async #spaces(plugin: InstalledPlugin) {
    if (plugin.manifest.access === 'none') return [];
    const { searchOperations, spaceOperations } = await client();
    const granted = new Set((await this.#scopes(plugin)).map((scope) => scope.spaceId));
    const spaces = await spaceOperations.loadSpaces(this.#tools().ctx);
    return spaces
      .filter((space) => granted.has(space.id))
      .map(({ id, metadata }) => ({
        spaceId: id,
        name: searchOperations.nameOf(metadata),
        icon: (metadata?.opened.kind === 'current' && metadata.opened.metadata.emoji) || null,
      }));
  }

  /**
   * What `pluginId`, replacing Search's results (`search.results`), may be
   * given for `inputs`, as the web works it out (`searchResultsProps`): the
   * query and every result, only where it runs, replaces them, unless the
   * person keeps the app's own there, and can read every result as its page
   * access is set now, through the calls it would make itself; null
   * otherwise. `binding`: the version and page access of the plugin it was
   * checked for, as the set it runs in lists them (`bindingOf`), which a
   * page draws it only with.
   */
  async searchResultsFor(
    pluginId: string,
    inputs: SearchResultsProps,
  ): Promise<{ props: SearchResultsProps; binding: string } | null> {
    const set = await this.set();
    const entry = set.plugins.find((each) => each.plugin.manifest.id === pluginId);
    const running = entry?.plugin;
    if (!entry || !running || !replaces(running, 'search.results')) return null;
    // As the record has it now, which a listing up to a minute old may not:
    // turned off, replaced, or the app's own kept there on another device.
    const { pluginOperations } = await client();
    // The record's say for it, as it is now: turned on at the version it
    // runs, its page access, and the person's choice of part.
    const recordNow = async () => {
      const approval = this.#approvalsIn(pluginOperations)(this.#tools().ctx).find(
        ({ id }) => id === pluginId,
      );
      if (!approval || approval.ownParts?.includes('search.results')) return null;
      try {
        await this.#callerOf(running);
      } catch {
        return null;
      }
      return JSON.stringify([approval.enabled, approval.hash, approval.access, approval.ownParts]);
    };
    const before = await recordNow();
    if (before === null) return null;
    // The listing older than the record, as its page access changed on
    // another device: listed again, and every place told (once for each
    // change), so a draw is bound to the access checked; nothing till then.
    const access = JSON.stringify(
      this.#approvalsIn(pluginOperations)(this.#tools().ctx).find(({ id }) => id === pluginId)
        ?.access ?? [],
    );
    if (access !== JSON.stringify(entry.access)) {
      const renew = `${pluginId}/${running.key}/${access}`;
      if (this.#renewedFor !== renew) {
        this.#renewedFor = renew;
        this.changed();
      }
      return null;
    }
    const { searchResultsProps } = await host();
    // No page is shown where it draws.
    const place: CallPlace = {
      page: null,
      read: () => Promise.reject(invalid()),
      open: () => {},
    };
    // Asked for the version listed, so an update meanwhile refuses them (#1394).
    const from = { pluginId, version: running.key };
    const props = await searchResultsProps(
      {
        pages: {
          tree: (spaceId) => this.answer(from, 'pages.tree', [spaceId], place) as never,
        },
        spaces: () => this.answer(from, 'app.spaces', [], place) as never,
      },
      inputs,
    ).catch(() => null);
    // The record changed while its results were checked, as on another
    // device, heard in a write meanwhile: nothing, until checked again.
    if (!props || (await recordNow()) !== before) return null;
    return { props, binding: bindingOf(entry) };
  }

  /** `page`'s `version` at `revision`, as `from`'s plugin reads it through a page handle (`readShown`). */
  async readVersion(
    { pluginId }: Pick<CallFrom, 'pluginId'>,
    page: { spaceId: string; pageId: string },
    version: 'draft' | 'published',
    revision: string,
  ) {
    const { readShownPage } = await client();
    try {
      return await readShownPage(pluginId, this.#tools().ctx, page, { version, revision });
    } catch (error) {
      if (error instanceof PluginRefusal) throw error;
      const { pluginFailure } = await client();
      const refused = pluginFailure(error);
      throw new PluginRefusal(refused.code, refused.message);
    }
  }

  /** The session ended: nothing more is answered. */
  end() {
    this.#ended = true;
    if (this.#retry.timer) clearTimeout(this.#retry.timer);
    this.#retry.timer = null;
    this.#last = null;
    for (const caller of this.#callers.values()) caller.stop.abort();
    this.#callers.clear();
    this.#files.clear();
    this.#sheets.clear();
    this.#sheetsFor = null;
    this.#listed = null;
    this.#listeners.clear();
    this.#themeListeners.clear();
  }
}

/** What of the record's plugin approvals a change to tells the places (`recordChanged`). */
const recordKey = (
  approvals: readonly {
    id: string;
    hash: string;
    enabled: boolean;
    access: readonly unknown[];
    ownParts?: readonly string[];
    settings?: unknown;
  }[],
) =>
  JSON.stringify(
    approvals.map(({ id, hash, enabled, access, ownParts, settings }) => [
      id,
      hash,
      enabled,
      access,
      ownParts ?? [],
      settings ?? {},
    ]),
  );

/** A plugin file's key, by plugin, version and path. */
const fileKey = (plugin: InstalledPlugin, path: string) =>
  `${plugin.manifest.id}/${plugin.key}/${path}`;

/** A listing of `set` and `themes`, with what of it changes what pages and themes show. */
function listingOf(set: PluginSet, themes: Listing['themes'], complete: boolean): Listing {
  const key = JSON.stringify([
    set.runtime.length,
    set.plugins.map(({ plugin, access, settings, ui, script, styles, restart }) => [
      plugin.manifest.id,
      plugin.key,
      plugin.enabled,
      plugin.ownParts,
      access,
      restart ?? 0,
      settings,
      ui !== null,
      script !== null,
      styles.length,
    ]),
    themes.map(({ pluginId, id, version }) => [pluginId, id, version]),
  ]);
  return { set, themes, complete, key };
}

/**
 * Whether a plugin in `set` has code, which may draw a page's blocks or
 * spans, or register commands for its menu: only then does a reader page
 * get the reader's plugins.
 */
export const runsCode = (set: PluginSet): boolean =>
  set.plugins.some(({ ui, script }) => ui !== null || script !== null);

/** A refusal as a page hands it to the plugin: its code and message. */
export const refusalOf = (error: unknown): { code: string; message: string } =>
  error instanceof PluginRefusal
    ? { code: error.code, message: error.message }
    : { code: 'failed', message: error instanceof Error ? error.message : 'Something went wrong' };

/** A command a page's plugins registered, as its menu lists it. */
export type PluginCommand = { pluginId: string; id: string; title: string; name: string };

/** A panel the page's plugins registered (`page.panel`), as the page's menu lists it: as a command is. */
export type PluginPanel = PluginCommand;

/** The panels in what the page said, if they are well formed: each as a command is. */
export const panelsOf = (value: unknown): PluginPanel[] | null => commandsOf(value);

/** The commands in what the page said, if they are well formed. */
export function commandsOf(value: unknown): PluginCommand[] | null {
  if (!Array.isArray(value)) return null;
  const list: PluginCommand[] = [];
  for (const each of value) {
    if (typeof each !== 'object' || each === null) return null;
    const { pluginId, id, title, name } = each as Record<string, unknown>;
    if (
      typeof pluginId !== 'string' ||
      typeof id !== 'string' ||
      typeof title !== 'string' ||
      typeof name !== 'string'
    )
      return null;
    list.push({ pluginId, id, title, name });
  }
  return list;
}

/**
 * The plugin in `set` that replaces `region` (its manifest's `replaces`),
 * in the order the plugins run, unless the person keeps the app's own part
 * there (`ownParts`), as the web's runtime picks one: null for none.
 */
export function replacerOf(set: PluginSet, region: string): InstalledPlugin | null {
  for (const { plugin } of set.plugins) if (replaces(plugin, region)) return plugin;
  return null;
}

/**
 * A plugin's version and page access as a set lists them: what a draw the
 * app checked for it is bound to, which a page compares with its own set
 * (`reader-plugins.ts`, written alike).
 */
export const bindingOf = (entry: PhonePlugin) => JSON.stringify([entry.plugin.key, entry.access]);

/** Whether `plugin` may replace `region`: its manifest says so, and the person doesn't keep the app's own there. */
const replaces = (plugin: InstalledPlugin, region: string) =>
  !!plugin.manifest.replaces?.includes(region as never) && !plugin.ownParts.includes(region);
