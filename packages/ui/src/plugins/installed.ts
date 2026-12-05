import type { ClientContext, PluginApproval } from '@wikistow/client';
import { libraryInstall, type InstalledPlugin, type pluginRoutes } from '@wikistow/contracts';
import { skipToken, useQuery, type UseQueryOptions } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useEffect } from 'react';
import { desktop } from '../desktop';
import { i18n } from '../i18n';
import { useVault } from '../vault/store';
import { useAppPlugins } from './app-plugins';
import {
  catalogQuery,
  LIBRARY_KEY,
  libraryQuery,
  privatePluginsQuery,
  type LibraryPlugin,
  type LibraryVersion,
} from './library';
import { usePlugins, type PluginStatus } from './runtime';
import { refOf, type PluginRef, type Unavailable } from './store';

/** Where an installed plugin came from, as far as the app knows now. */
export type InstalledFrom =
  /** The public plugin catalog, with what the server keeps of it there: its author, repository and signers. */
  | { kind: 'catalog'; listed: pluginRoutes.CatalogInfo['plugins'][number] }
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
 * One installed plugin as Settings → Installed lists it: a folder or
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
  catalog: pluginRoutes.CatalogInfo | undefined,
  id: string,
  hash: string,
): string | null =>
  catalog?.pulled.find((pull) => pull.id === id && (pull.hash === null || pull.hash === hash))
    ?.reason ?? null;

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
  catalog: pluginRoutes.CatalogInfo | undefined,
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
 * A library plugin shows as what runs here: in a browser the library's
 * version, in the desktop app its copy, which stays when the library drops
 * the version. One whose version left the library, with no copy running,
 * has no `plugin`, and isn't listed at all until the library is (`library`
 * undefined), which says what each approval is.
 */
export function installedEntries({
  running,
  approvals,
  library,
  catalog,
  onlyMe,
  unavailable,
  offHere,
}: {
  running: readonly PluginStatus[];
  approvals: readonly PluginApproval[];
  library: readonly LibraryPlugin[] | undefined;
  /** Undefined until the server has said which plugins are the catalog's. */
  catalog: pluginRoutes.CatalogInfo | undefined;
  /** The person's own Only me plugins, once known. */
  onlyMe: ReadonlySet<string> | undefined;
  unavailable: Readonly<Record<string, Unavailable>>;
  offHere: readonly string[];
}): InstalledEntry[] {
  const folder = running
    .filter(({ plugin }) => !plugin.library)
    .map(({ plugin, problem }): InstalledEntry => {
      const { manifest } = plugin;
      return {
        key: `folder:${manifest.id}`,
        ref: refOf(plugin),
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

/**
 * The library plugin `plugin` as the person installed it, or null where
 * they haven't: the entry Settings → Installed lists for it, read from the
 * same things, for a card, a row or the dialog that shows the plugin where
 * it isn't the Installed list. `standingOf` says how it stands.
 */
export function installedOf(
  plugin: LibraryPlugin,
  known: {
    running: readonly PluginStatus[];
    approvals: readonly PluginApproval[];
    /** Undefined until the server has said which plugins are the catalog's. */
    catalog: pluginRoutes.CatalogInfo | undefined;
    onlyMe?: ReadonlySet<string> | undefined;
    unavailable: Readonly<Record<string, Unavailable>>;
    offHere?: readonly string[];
  },
): InstalledEntry | null {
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

/** Why a library plugin can't load here (`Unavailable`), in the language shown. */
export function unavailableText(why: Unavailable): string {
  const say = i18n.getFixedT(null, 'plugins', 'library');
  switch (why) {
    case 'gone':
      return say('gone');
    case 'not-listed':
      return say('notHere');
    case 'mismatch':
      return say('mismatch');
    case 'not-downloaded':
      return say('notDownloaded');
  }
}

/** An entry's one line of where it came from, as the list says it. */
export function fromLine(
  t: TFunction<'plugins'>,
  { from, replaced, offHere, plugin }: InstalledEntry,
) {
  const parts: string[] = [];
  if (from.kind === 'catalog')
    parts.push(
      t('from.catalog'),
      ...(from.listed.author ? [t('from.by', { name: from.listed.author.name })] : []),
    );
  else if (from.kind === 'server')
    parts.push(from.onlyMe ? t('from.serverOnlyYou') : t('from.server'));
  else if (from.kind === 'library') parts.push(t('from.library'));
  else if (from.development)
    parts.push(desktop ? t('from.developmentComputer') : t('from.developmentTab'));
  else parts.push(t('from.folder'));
  if (replaced) parts.push(desktop ? t('from.replacedByFolder') : t('from.replacedByDevelopment'));
  if (offHere && plugin?.enabled)
    parts.push(desktop ? t('from.offComputer') : t('from.offBrowser'));
  return parts.join(' · ');
}

/**
 * The entry `/settings/installed/<pluginId>` shows, and the other install
 * of the same ID on this device, if there is one. Without `from`, it is
 * the one that runs here: the folder or development install where one
 * replaces the library's. `from: 'library'` asks for the library's, and
 * for nothing else: where that one isn't listed, as while the vault is
 * locked, the folder's never stands in for it under the library's address.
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

/** The search that names an entry's pane, beside its ID: only the replaced library install needs one. */
export const paneSearch = (entry: InstalledEntry): { from?: 'library' } =>
  entry.replaced ? { from: 'library' } : {};

const NONE: readonly PluginStatus[] = [];

/** The library, not asked for while the vault is locked: which plugins are installed is encrypted. */
const lockedLibrary: LibraryOptions = { queryKey: [...LIBRARY_KEY, 'locked'], queryFn: skipToken };

type LibraryOptions = UseQueryOptions<LibraryPlugin[], Error, LibraryPlugin[], string[]>;

/**
 * What Settings → Installed lists (`installedEntries`), read from the
 * running plugins, the account's approvals, the server's library and what
 * it says of the public plugin catalog. Library plugins are known only
 * while the vault is open.
 */
export function useInstalled() {
  const { store, runtime } = useAppPlugins();
  const vault = useVault();
  const ctx: ClientContext | null = vault.status === 'unlocked' ? vault.ctx : null;
  // Its problems, and drawn again as each change lands.
  const { plugins, listed, unavailable, offHere, safeMode } = usePlugins();
  // A browser shows nothing of its plugins while the vault is locked, a
  // development folder loaded in this tab included, though the runtime may
  // take a moment to forget it. The desktop app's folder installs stay.
  const running = ctx || store.folders ? plugins : NONE;
  const asked: LibraryOptions = ctx ? libraryQuery(ctx) : lockedLibrary;
  const listing = useQuery(asked);
  // Not the last account's listing, kept as a placeholder, once locked.
  const library = ctx ? listing.data : undefined;
  const { data: onlyMe } = useQuery({ ...privatePluginsQuery, enabled: ctx !== null });
  const { data: catalog, isError: catalogUnknown } = useQuery({
    ...catalogQuery,
    enabled: ctx !== null,
  });
  // The runtime lists the library at unlock; if that failed, the library
  // shown here means the server answers again.
  useEffect(() => {
    if (library && !listed) void runtime.refresh();
  }, [library, listed, runtime]);
  const approvals = ctx ? store.approvals() : [];
  const entries = installedEntries({
    running,
    approvals,
    library,
    catalog: ctx ? catalog : undefined,
    onlyMe: ctx ? onlyMe : undefined,
    unavailable,
    offHere,
  });
  // Approved, but not listed above: the library, which says what each is, hasn't answered.
  const shown = new Set(entries.filter(({ ref }) => ref.library).map(({ ref }) => ref.id));
  const unknown = new Set(approvals.map(({ id }) => id).filter((id) => !shown.has(id)));
  return {
    entries,
    /** The open vault's session, or null while it is locked. */
    ctx,
    /**
     * The approved library plugins `entries` leaves out, by ID, as the
     * library hasn't said what they are: still on its way, or it failed
     * (`listError`). They are installed all the same.
     */
    unknown,
    /** Rows wait for the library, which says what each approval is, and for the plugins to be listed. */
    loading: ctx !== null && (unknown.size > 0 || !listed) && !listing.error,
    listError: ctx ? listing.error : null,
    /** Whether the server has said which plugins are the catalog's, is yet to, or couldn't. */
    provenance:
      ctx && catalog
        ? ('known' as const)
        : ctx && catalogUnknown
          ? ('unavailable' as const)
          : ('checking' as const),
    safeMode,
  };
}

export type Installed = ReturnType<typeof useInstalled>;
