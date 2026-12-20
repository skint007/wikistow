// What managing plugins goes by (#793–#795, #1271), for the web's Settings
// and the phone's You tab alike: which plugins are installed and how each
// stands, where each came from, what the Catalog and This server list, what
// the approval dialog says changes, and what a removal from the library is.
// Pure, with no words: each app says them in its own language. Nothing here
// loads libsodium, so the phone's screens can import it as they load.
import {
  libraryInstall,
  type InstalledPlugin,
  type LibraryProblem,
  type pluginRoutes,
} from '@wikistow/contracts';
import {
  DEVICES,
  trustLevel,
  type Device,
  type Manifest,
  type Platforms,
  type TrustLevel,
} from '@wikistow/plugin-sdk/manifest';
import { isReplaceable } from '@wikistow/plugin-sdk';
import type { PluginApproval } from './plugin-approvals.ts';

/** What a manifest says, for an app that reads the SDK only through this module, as the phone does. */
export {
  platformWarnings,
  trustLevel,
  type Device,
  type Manifest,
  type Platforms,
  type TrustLevel,
} from '@wikistow/plugin-sdk/manifest';

/** A setting's field and the settings a plugin reads, for an app that reads the SDK only through this module. */
export {
  settingFits,
  settingsWithDefaults,
  type SettingField,
} from '@wikistow/plugin-sdk/manifest';
export type { Json, PageAccess } from '@wikistow/plugin-sdk';

/** A plugin's page access and settings, as every app changes them (#1383). */
export * from './plugin-choices.ts';

/** The approvals in a contacts record, and the library versions they name, as the root of the library has them. */
export { approvedPlugins, pluginApprovals, type PluginApproval } from './plugin-approvals.ts';

export type LibraryPlugin = pluginRoutes.LibraryPlugin;
export type LibraryVersion = pluginRoutes.LibraryVersion;
export type CatalogInfo = pluginRoutes.CatalogInfo;

/** A library plugin from the public plugin catalog: its author, repository and signers. */
export type FromCatalog = CatalogInfo['plugins'][number];

/** Which install a change is for: on the desktop one ID can be both a folder install and a library approval. */
export type PluginRef = { id: string; library: boolean };

/**
 * Why a library plugin the person approved can't load here: a desktop's
 * copy's `LibraryProblem`, or, in a browser or on a phone, its version left
 * the library (`gone`).
 */
export type Unavailable = LibraryProblem | 'gone';

/** A plugin that runs here, and what went wrong as it loaded or ran, if anything. */
export type RunningPlugin = { plugin: InstalledPlugin; problem: string | null };

/** Where an installed plugin came from, as far as the app knows now. */
export type InstalledFrom =
  /** The public plugin catalog, with what the server keeps of it there: its author, repository and signers. */
  | { kind: 'catalog'; listed: FromCatalog }
  /** Uploaded to this server by one of its people. */
  | { kind: 'server'; owner: string; mine: boolean; onlyMe: boolean }
  /**
   * The server's library, where no more is known: it hasn't said which of
   * its plugins are the catalog's, or it no longer lists this one.
   */
  | { kind: 'library' }
  /** A folder on this computer, or a development folder read again at each Reload. */
  | { kind: 'folder'; development: string | null };

/**
 * One installed plugin as the Installed list shows it: a folder or
 * development install on this device, or a library plugin the account
 * approved. One ID can be both in the desktop app, and in a browser tab
 * with a development folder loaded: then each is an entry, and the
 * library's is `replaced` here.
 */
export type InstalledEntry = {
  /** `folder:<id>` or `library:<id>`. */
  key: string;
  ref: PluginRef;
  name: string;
  /** What the filter searches: its name and description. */
  text: string;
  /**
   * The install as it shows: what runs here, or the library's version of
   * what was approved, with the account's on/off. Null where the approved
   * version left the library and no copy of it runs here, so it can't load.
   */
  plugin: InstalledPlugin | null;
  from: InstalledFrom;
  /** Why it didn't load, or what went wrong as it ran. */
  problem: string | null;
  /** Why the plugin catalog pulled the version installed, if it did. */
  pulled: string | null;
  /** The library's newest version, where it isn't the one installed. */
  update: LibraryVersion | null;
  /**
   * Another install of its ID runs here instead: a folder install in the
   * desktop app, a development folder in a browser. It has no page access,
   * shortcuts or settings of its own here.
   */
  replaced: boolean;
  /** A library plugin turned off on this device only (#312). */
  offHere: boolean;
  /** The library's record of the plugin, its versions newest first. */
  listing: LibraryPlugin | null;
  /** The version installed, as the library lists it. */
  version: LibraryVersion | null;
};

/**
 * How an installed plugin stands: `attention` when it needs the person,
 * `update` when a newer version waits in the library, else `installed`.
 */
export type Standing = 'installed' | 'update' | 'attention';

/**
 * How an entry stands. This is the one rule for "needs attention", which
 * the Installed list and its notices, a plugin's pane, the Catalog's cards,
 * This server's rows, the plugin dialog and the sidebar's dot all go by: it
 * doesn't load, something went wrong as it loaded or ran, or the catalog
 * pulled its version. A pulled version needs attention even where a copy
 * of it still runs: the newest version left may be an older one, which is
 * no plain update.
 */
export const standingOf = (
  entry: Pick<InstalledEntry, 'plugin' | 'problem' | 'pulled' | 'update'>,
): Standing =>
  entry.plugin === null || entry.problem !== null || entry.pulled !== null
    ? 'attention'
    : entry.update
      ? 'update'
      : 'installed';

/** Whether an entry needs the person (`standingOf`). */
export const needsAttention = (entry: InstalledEntry) => standingOf(entry) === 'attention';

/** Whether an entry runs here now, as far as its switches go. */
export const runsHere = (entry: InstalledEntry) =>
  entry.plugin !== null && entry.plugin.enabled && !entry.offHere && !entry.replaced;

/** Why the catalog pulled version `hash` of plugin `id`, or the whole plugin, if it did. */
export const pulledWhy = (
  catalog: CatalogInfo | undefined,
  id: string,
  hash: string,
): string | null =>
  catalog?.pulled.find((pull) => pull.id === id && (pull.hash === null || pull.hash === hash))
    ?.reason ?? null;

/** Whether the catalog lists plugin `id`: removing it here then keeps the catalog from bringing it back. */
export const fromCatalog = (catalog: CatalogInfo, id: string) =>
  catalog.plugins.some((plugin) => plugin.id === id);

/**
 * Where the library plugin `id` is from: the catalog, where the server
 * lists it there; one of this server's people, where the library lists it
 * (`listing`) and the server has said which plugins are the catalog's, or
 * it is the person's own, which they know before that; else the library,
 * with no more known.
 */
export function libraryFrom(
  id: string,
  listing: LibraryPlugin | null,
  catalog: CatalogInfo | undefined,
  onlyMe: ReadonlySet<string> | undefined,
): InstalledFrom {
  const listed = catalog?.plugins.find((plugin) => plugin.id === id);
  if (listed) return { kind: 'catalog', listed };
  if (listing && (catalog || listing.mine))
    return {
      kind: 'server',
      owner: listing.owner.name,
      mine: listing.mine,
      onlyMe: onlyMe?.has(id) ?? false,
    };
  return { kind: 'library' };
}

/** Whether `text` (a plugin's name and description, say) holds what is searched for. */
export const matches = (query: string, text: string) =>
  text.toLowerCase().includes(query.trim().toLowerCase());

const textOf = (manifest: { name: string; description?: string | undefined }) =>
  `${manifest.name} ${manifest.description ?? ''}`;

/**
 * Every installed plugin, by name: this device's folder and development
 * installs (`running` without the library's), then one for each library
 * plugin the account approved.
 *
 * A library plugin shows as what runs here: in a browser or on a phone the
 * library's version, in the desktop app its copy, which stays when the
 * library drops the version. One whose version left the library, with no
 * copy running, has no `plugin`, and isn't listed at all until the library
 * is (`library` undefined), which says what each approval is.
 * `unavailableText` says why one can't load, in the language shown.
 */
export function installedEntries({
  running,
  approvals,
  library,
  catalog,
  onlyMe,
  unavailable,
  unavailableText,
  offHere,
}: {
  running: readonly RunningPlugin[];
  approvals: readonly PluginApproval[];
  library: readonly LibraryPlugin[] | undefined;
  /** Undefined until the server has said which plugins are the catalog's. */
  catalog: CatalogInfo | undefined;
  /** The person's own Only me plugins, once known. */
  onlyMe: ReadonlySet<string> | undefined;
  unavailable: Readonly<Record<string, Unavailable>>;
  unavailableText: (why: Unavailable) => string;
  offHere: readonly string[];
}): InstalledEntry[] {
  const folder = running
    .filter(({ plugin }) => !plugin.library)
    .map(({ plugin, problem }): InstalledEntry => {
      const { manifest } = plugin;
      return {
        key: `folder:${manifest.id}`,
        ref: { id: manifest.id, library: false },
        name: manifest.name,
        text: textOf(manifest),
        plugin,
        from: { kind: 'folder', development: plugin.development },
        problem,
        pulled: null,
        update: null,
        replaced: false,
        offHere: false,
        listing: null,
        version: null,
      };
    });

  const approved = approvals.flatMap((approval): InstalledEntry[] => {
    const listing = library?.find((plugin) => plugin.id === approval.id) ?? null;
    const version = listing?.versions.find((each) => each.hash === approval.hash) ?? null;
    const newest = listing?.versions[0] ?? null;
    const status = running.find(({ plugin }) => plugin.manifest.id === approval.id);
    // What runs: in a browser the library's version, in the desktop app its copy.
    const runs = status?.plugin.library && status.plugin.key === approval.hash ? status : null;
    // In the desktop app a folder install of the same ID runs instead, in a
    // browser a development folder.
    const replaced = status !== undefined && !status.plugin.library;
    const shown =
      runs?.plugin ?? (version ? libraryInstall(version.manifest, version.hash, true) : null);
    const base = {
      key: `library:${approval.id}`,
      ref: { id: approval.id, library: true },
      from: libraryFrom(approval.id, listing, catalog, onlyMe),
      pulled: pulledWhy(catalog, approval.id, approval.hash),
      replaced,
      listing,
      version,
    };
    if (!shown) {
      // Not known yet: the library says what the approval is.
      if (!library) return [];
      return [
        {
          ...base,
          name: newest?.manifest.name ?? approval.id,
          text: newest ? textOf(newest.manifest) : approval.id,
          plugin: null,
          problem: null,
          // The newest version, to install in its place.
          update: newest,
          offHere: false,
        },
      ];
    }
    return [
      {
        ...base,
        name: shown.manifest.name,
        text: textOf(shown.manifest),
        // The account's choice, whichever device this is: off here is said beside it.
        plugin: { ...shown, enabled: approval.enabled },
        // Its own entry alone: an ID can be a name every object has, such as `constructor`.
        problem:
          runs?.problem ??
          (Object.hasOwn(unavailable, approval.id)
            ? unavailableText(unavailable[approval.id]!)
            : null) ??
          null,
        update: newest && newest.hash !== approval.hash ? newest : null,
        offHere: !replaced && offHere.includes(approval.id),
      },
    ];
  });

  return [...folder, ...approved].toSorted(
    (a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key),
  );
}

/** What `installedOf` reads besides the plugin. */
export type InstalledKnown = {
  running: readonly RunningPlugin[];
  approvals: readonly PluginApproval[];
  /** Undefined until the server has said which plugins are the catalog's. */
  catalog: CatalogInfo | undefined;
  onlyMe?: ReadonlySet<string> | undefined;
  unavailable: Readonly<Record<string, Unavailable>>;
  unavailableText: (why: Unavailable) => string;
  offHere?: readonly string[];
};

/**
 * The library plugin `plugin` as the person installed it, or null where
 * they haven't: the entry the Installed list shows for it, read from the
 * same things, for a card, a row or the dialog that shows the plugin where
 * it isn't the Installed list. `standingOf` says how it stands.
 */
export function installedOf(plugin: LibraryPlugin, known: InstalledKnown): InstalledEntry | null {
  const approval = known.approvals.find((each) => each.id === plugin.id);
  if (!approval) return null;
  return (
    installedEntries({
      ...known,
      approvals: [approval],
      library: [plugin],
      onlyMe: known.onlyMe,
      offHere: known.offHere ?? [],
    }).find((entry) => entry.ref.library) ?? null
  );
}

/**
 * The entry a plugin's pane shows, and the other install of the same ID on
 * this device, if there is one. Without `from`, it is the one that runs
 * here: the folder or development install where one replaces the
 * library's. `from: 'library'` asks for the library's, and for nothing
 * else: where that one isn't listed, as while the vault is locked, the
 * folder's never stands in for it.
 */
export function entryFor(
  entries: readonly InstalledEntry[],
  pluginId: string,
  from?: 'library',
): { entry: InstalledEntry | null; other: InstalledEntry | null } {
  const mine = entries.filter((each) => each.ref.id === pluginId);
  const library = mine.find((each) => each.ref.library) ?? null;
  const folder = mine.find((each) => !each.ref.library) ?? null;
  return from === 'library'
    ? { entry: library, other: folder }
    : { entry: folder ?? library, other: folder && library };
}

/**
 * What the approval dialog asks about for a library version: an install,
 * or for `installed`, the version approved now, if given, an update of it,
 * saying what changes.
 */
export type LibraryRequest = {
  id: string;
  hash: string;
  manifest: Manifest;
  level: TrustLevel;
  development: string | null;
  replaces: { version: string; level: TrustLevel; access: Manifest['access'] } | null;
};

/** What the approval dialog asks about for a library version, as an update of `installed`, if given. */
export const libraryRequest = (
  { manifest, hash }: { manifest: Manifest; hash: string },
  installed: Manifest | null = null,
): LibraryRequest => ({
  id: manifest.id,
  hash,
  manifest,
  level: trustLevel(manifest),
  development: null,
  replaces: installed && {
    version: installed.version,
    level: trustLevel(installed),
    access: installed.access,
  },
});

/** What changes as an update replaces the version installed: its trust level, its page access, or neither. */
export function updateChanges(request: {
  level: TrustLevel;
  manifest: Pick<Manifest, 'access'>;
  replaces: { level: TrustLevel; access: Manifest['access'] } | null;
}): {
  level: { from: TrustLevel; to: TrustLevel } | null;
  access: { from: Manifest['access']; to: Manifest['access'] } | null;
} | null {
  const { replaces } = request;
  if (!replaces) return null;
  return {
    level: replaces.level !== request.level ? { from: replaces.level, to: request.level } : null,
    access:
      replaces.access !== request.manifest.access
        ? { from: replaces.access, to: request.manifest.access }
        : null,
  };
}

/** The parts of the app a manifest replaces, of those this app knows, in its order. */
export const replacedRegions = (manifest: Pick<Manifest, 'replaces'>) =>
  (manifest.replaces ?? []).filter(isReplaceable);

/** The bare fence languages a manifest claims (`fences`), in its order. */
export const fencesOf = (manifest: Pick<Manifest, 'fences'>) => Object.keys(manifest.fences ?? {});

// The catalog's grid (#794).

/** The kinds the catalog narrows to: every one, or one trust level. */
export type CatalogKind = 'all' | TrustLevel;

export type CatalogSort = 'updated' | 'name';

/** What the person chose above the catalog. */
export type CatalogView = {
  query: string;
  kind: CatalogKind;
  /** Only the plugins that say they work on the device in use. */
  here: boolean;
  sort: CatalogSort;
};

/** One catalog plugin as the catalog shows it, with what it is searched and sorted by. */
export type CatalogEntry = {
  plugin: LibraryPlugin;
  newest: LibraryVersion;
  from: FromCatalog;
  kind: TrustLevel;
  /** When this server received the newest version, the card's "Updated". */
  updated: number;
  /** Its name, author and description, in lower case. */
  text: string;
};

/**
 * The library's plugins that are the catalog's, in the library's order. A
 * plugin people on this server uploaded is in none of `catalog`'s plugins,
 * and so isn't here.
 */
export function catalogEntries(
  library: readonly LibraryPlugin[],
  catalog: CatalogInfo,
): CatalogEntry[] {
  const listed = new Map(catalog.plugins.map((plugin) => [plugin.id, plugin]));
  return library.flatMap((plugin): CatalogEntry[] => {
    const from = listed.get(plugin.id);
    const [newest] = plugin.versions;
    if (!from || !newest) return [];
    const { manifest } = newest;
    return [
      {
        plugin,
        newest,
        from,
        kind: trustLevel(manifest),
        updated: Date.parse(newest.uploadedAt),
        // The login as From shows it, "@junovale", which holds the bare one too.
        text: [
          manifest.name,
          from.author?.name,
          from.author?.login && `@${from.author.login}`,
          manifest.description,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase(),
      },
    ];
  });
}

/** Names compared as people read them, numbers by their value. */
export type NameOrder = (a: string, b: string) => number;

const plainOrder: NameOrder = (a, b) =>
  a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });

/**
 * The entries the catalog shows for `view`, in its order, and how many each
 * kind would show: every word searched for is in the name, the author or
 * the description, and with `here`, the plugin says it works on `device`.
 * The counts follow the search and the device, not the kind chosen, so
 * each says what choosing it shows. `byName` compares names in the
 * language shown.
 */
export function shownEntries(
  entries: readonly CatalogEntry[],
  view: CatalogView,
  device: Device,
  byName: NameOrder = plainOrder,
): { shown: CatalogEntry[]; counts: Record<CatalogKind, number> } {
  const words = view.query.toLowerCase().split(/\s+/).filter(Boolean);
  const counts: Record<CatalogKind, number> = { all: 0, theme: 0, script: 0, app: 0 };
  const shown: CatalogEntry[] = [];
  for (const entry of entries) {
    if (!words.every((word) => entry.text.includes(word))) continue;
    if (view.here && !worksOn(entry.newest.manifest.platforms, device)) continue;
    counts.all += 1;
    counts[entry.kind] += 1;
    if (view.kind === 'all' || view.kind === entry.kind) shown.push(entry);
  }
  const named = (a: CatalogEntry, b: CatalogEntry) =>
    byName(a.newest.manifest.name, b.newest.manifest.name) || (a.plugin.id < b.plugin.id ? -1 : 1);
  shown.sort(view.sort === 'name' ? named : (a, b) => b.updated - a.updated || named(a, b));
  return { shown, counts };
}

/** How long ago something was, as `ago` reckons it, for each app to word. */
export type Ago =
  | { unit: 'today' | 'yesterday' }
  | { unit: 'days' | 'weeks' | 'months' | 'years'; count: number };

const DAY_MS = 24 * 60 * 60_000;

const dayOf = (time: number) => {
  const date = new Date(time);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
};

/**
 * How long ago `time` was, by the calendar's days where the person is:
 * today, yesterday, so many days, then weeks, months and years. A time
 * ahead of this device's clock is today.
 */
export function ago(time: number, now: number): Ago {
  const days = Math.round((dayOf(now) - dayOf(time)) / DAY_MS);
  if (!(days > 0)) return { unit: 'today' };
  if (days === 1) return { unit: 'yesterday' };
  if (days < 14) return { unit: 'days', count: days };
  if (days < 60) return { unit: 'weeks', count: Math.round(days / 7) };
  if (days < 365) return { unit: 'months', count: Math.round(days / 30) };
  return { unit: 'years', count: Math.floor(days / 365) };
}

// The devices a plugin is for (#405).

/** Whether a plugin says it works on `device`, fully or partly. Not stated isn't. */
export const worksOn = (platforms: Platforms | undefined, device: Device) =>
  platforms !== undefined && platforms[device] !== 'none';

/**
 * A device tag, for each app to word: devices not stated, all of them,
 * none, or one device: the only one (`only`), or one of several.
 */
export type DeviceTag =
  | { kind: 'notStated' }
  | { kind: 'all' }
  | { kind: 'none' }
  | { kind: 'only'; device: Device; partial: boolean }
  | { kind: 'one'; device: Device; partial: boolean };

/**
 * `platforms` as tags: Devices not stated; All devices; one device
 * alone, as Desktop app only; or each device it works on, as Desktop
 * app or Phone partial. A device it doesn't work on gets no tag.
 */
export function deviceTags(platforms: Platforms | undefined): DeviceTag[] {
  if (!platforms) return [{ kind: 'notStated' }];
  const on = DEVICES.filter((device) => platforms[device] !== 'none');
  if (on.length === DEVICES.length && on.every((device) => platforms[device] === 'full'))
    return [{ kind: 'all' }];
  const partial = (device: Device) => platforms[device] === 'partial';
  const [only] = on;
  if (on.length === 1 && only) return [{ kind: 'only', device: only, partial: partial(only) }];
  if (on.length === 0) return [{ kind: 'none' }];
  return on.map((device) => ({ kind: 'one', device, partial: partial(device) }));
}

/** How a plugin says it works on one device. */
export type WorksHow = 'fully' | 'partly' | 'not';

/** `platforms` as a sentence (`devicesSaid`), for each app to word. */
export type DevicesSaid =
  | { kind: 'unstated' }
  | { kind: 'allFull' }
  | { kind: 'list'; parts: { device: Device; how: WorksHow }[] };

/**
 * `platforms` as a sentence, for each app to word: unstated, fully on
 * every device, or how it works on each device, in `DEVICES`' order.
 */
export function devicesSaid(platforms: Platforms | undefined): DevicesSaid {
  if (!platforms) return { kind: 'unstated' };
  if (DEVICES.every((device) => platforms[device] === 'full')) return { kind: 'allFull' };
  const HOW = { full: 'fully', partial: 'partly', none: 'not' } as const;
  return {
    kind: 'list',
    parts: DEVICES.map((device) => ({ device, how: HOW[platforms[device]] })),
  };
}

// This server's list (#795).

/**
 * How much later than the catalog's answer the library's listing may have
 * come and still be of the same asking: the two are read together, and
 * either may come first.
 */
export const SAME_ASKING_MS = 10_000;

/**
 * Whether the catalog's answer places every plugin the library lists now:
 * only if it is no older than that listing, as a plugin listed since may
 * be one the server has just taken from the catalog. One asking reads
 * both, in either order, so a listing a little newer still counts, unless
 * the catalog's last asking failed, which leaves its answer from an
 * earlier one. A listing shown while another is read (`listedBefore`), as
 * after an install, has no time of its own: it places nothing more.
 */
export const catalogPlaces = ({
  catalogAt,
  listedAt,
  listedBefore,
  catalogFailed,
}: {
  /** When the catalog's answer came, or null where none has. */
  catalogAt: number | null;
  listedAt: number;
  listedBefore: boolean;
  catalogFailed: boolean;
}) =>
  catalogAt !== null &&
  !listedBefore &&
  catalogAt >= listedAt - (catalogFailed ? 0 : SAME_ASKING_MS);

/**
 * The plugins people on this server uploaded, as This server lists them:
 * whatever the catalog doesn't list. Until the server has said which those
 * are (`catalog` undefined), only the person's own are sure to be uploads,
 * so only those. `sure` says whether a plugin the catalog doesn't list can
 * be called an upload now (`catalogPlaces`, or placed by an earlier answer);
 * `withheld` is whether one can't yet, which waits for a newer answer.
 * Sorted by name, by `byName`.
 */
export function serverUploads(
  library: readonly LibraryPlugin[],
  catalog: CatalogInfo | undefined,
  sure: (plugin: LibraryPlugin) => boolean,
  byName: NameOrder = plainOrder,
): { uploads: LibraryPlugin[]; withheld: boolean } {
  const catalogs = catalog && new Set(catalog.plugins.map((plugin) => plugin.id));
  const theirs = library.filter((plugin) => (catalogs ? !catalogs.has(plugin.id) : plugin.mine));
  const uploads = theirs
    .filter((plugin) => !catalogs || plugin.mine || sure(plugin))
    .toSorted(
      (a, b) =>
        byName(a.versions[0]?.manifest.name ?? a.id, b.versions[0]?.manifest.name ?? b.id) ||
        (a.id < b.id ? -1 : 1),
    );
  const withheld = catalogs !== undefined && theirs.some((plugin) => !plugin.mine && !sure(plugin));
  return { uploads, withheld };
}

/**
 * Whether the person may remove `plugin` from the library: their own, or
 * any as an administrator, once the app knows where it is from (`from`
 * isn't the bare library), as a plugin not their own is neither called an
 * upload nor offered for removal before.
 */
export const removable = (plugin: LibraryPlugin, from: InstalledFrom, admin: boolean) =>
  (plugin.mine || admin) && from.kind !== 'library';

/** What a removal from the library takes away, as its confirmation names it. */
export const removalKind = ({
  version,
  catalog,
}: {
  version: LibraryVersion | null;
  catalog: boolean;
}): 'version' | 'fromServer' | 'fromLibrary' =>
  version ? 'version' : catalog ? 'fromServer' : 'fromLibrary';

/** The README a version carries: at its top, or in its source; null if none. */
export const readmeOf = (version: Pick<LibraryVersion, 'files'>) =>
  ['README.md', 'source/README.md'].find((path) => version.files.includes(path)) ?? null;
