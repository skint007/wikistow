// What the Catalog section lists (#794): the library's plugins that come
// from the public plugin catalog, searched, narrowed by kind and device,
// counted and sorted. Kept apart from what draws it, so a catalog of
// hundreds is filtered from text prepared once, not read again at each key.
import type { PluginApproval } from '@wikistow/client';
import type { pluginRoutes } from '@wikistow/contracts';
import {
  trustLevel,
  type Device,
  type Manifest,
  type TrustLevel,
} from '@wikistow/plugin-sdk/manifest';
import type { FromCatalog } from './catalog-note';
import { deviceTags, worksOn } from './devices';
import type { LibraryPlugin, LibraryVersion } from './library';
import type { PluginStatus } from './runtime';

/** The kinds the grid narrows to: every one, or one trust level. */
export type CatalogKind = 'all' | TrustLevel;

export type CatalogSort = 'updated' | 'name';

/** What the person chose above the grid. */
export type CatalogView = {
  query: string;
  kind: CatalogKind;
  /** Only the plugins that say they work on the device in use. */
  here: boolean;
  sort: CatalogSort;
};

/** One catalog plugin as the grid shows it, with what it is searched and sorted by. */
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

const byName = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/**
 * The library's plugins that are the catalog's, in the library's order. A
 * plugin people on this server uploaded is in none of `catalog`'s plugins,
 * and so isn't here.
 */
export function catalogEntries(
  library: readonly LibraryPlugin[],
  catalog: pluginRoutes.CatalogInfo,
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

/**
 * The entries the grid shows for `view`, in its order, and how many each
 * kind would show: every word searched for is in the name, the author or
 * the description, and with `here`, the plugin says it works on `device`.
 * The counts follow the search and the device, not the kind chosen, so
 * each says what choosing it shows.
 */
export function shownEntries(
  entries: readonly CatalogEntry[],
  view: CatalogView,
  device: Device,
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
    byName.compare(a.newest.manifest.name, b.newest.manifest.name) ||
    (a.plugin.id < b.plugin.id ? -1 : 1);
  shown.sort(view.sort === 'name' ? named : (a, b) => b.updated - a.updated || named(a, b));
  return { shown, counts };
}

const DAY_MS = 24 * 60 * 60_000;

const dayOf = (time: number) => {
  const date = new Date(time);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
};

/**
 * How long ago `time` was, by the calendar's days where the person is:
 * "today", "yesterday", "5 days ago", then weeks, months and years. A time
 * ahead of this device's clock is today.
 */
export function daysAgo(time: number, now: number): string {
  const days = Math.round((dayOf(now) - dayOf(time)) / DAY_MS);
  if (!(days > 0)) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  if (days < 365) return `${Math.round(days / 30)} months ago`;
  const years = Math.floor(days / 365);
  return years === 1 ? '1 year ago' : `${years} years ago`;
}

/**
 * The devices a plugin is for, where it says it doesn't work on `device`,
 * as the card's label adds them: "Desktop app only". Null where it works
 * here, or doesn't say.
 */
export const forOtherDevices = (manifest: Manifest, device: Device): string | null =>
  manifest.platforms?.[device] === 'none' ? deviceTags(manifest.platforms).join(', ') : null;

/**
 * How a library plugin the person installed stands: `attention` when what
 * they installed doesn't load, or the catalog pulled it, `update` when
 * another version is the newest, else `installed`.
 */
export type Standing = 'installed' | 'update' | 'attention';

/** What is known of a library plugin the person installed. */
export type Installed = {
  standing: Standing;
  approval: PluginApproval;
  /** The manifest of what they installed, or null where its version is gone and no copy runs. */
  manifest: Manifest | null;
  /** The newest version, where it isn't the one installed. */
  update: LibraryVersion | null;
  /** Why it doesn't load, where the runtime says. */
  problem: string | null;
  /** Why the catalog pulled the version installed, if it did. */
  pulled: string | null;
};

/**
 * How `plugin` stands for the person, or null where they haven't installed
 * it. What they installed is the version of the approved hash: the copy
 * that runs (in the desktop app, kept once the library drops the version),
 * or else the library's. With neither, it can't load. A version the
 * catalog pulled needs attention even where a copy of it still runs: the
 * newest version left may be an older one, which is no plain update.
 */
export function installedOf(
  plugin: LibraryPlugin,
  approvals: readonly PluginApproval[],
  running: readonly PluginStatus[],
  unavailable: Readonly<Record<string, string>>,
  catalog: pluginRoutes.CatalogInfo | undefined,
): Installed | null {
  const approval = approvals.find((each) => each.id === plugin.id);
  if (!approval) return null;
  const status = running.find((each) => each.plugin.manifest.id === plugin.id);
  const runs = status?.plugin.library && status.plugin.key === approval.hash ? status : null;
  const version = plugin.versions.find((each) => each.hash === approval.hash);
  const manifest = runs?.plugin.manifest ?? version?.manifest ?? null;
  const [newest] = plugin.versions;
  const update = newest && newest.hash !== approval.hash ? newest : null;
  // Its own entry only: a plugin may be called `constructor`.
  const problem =
    runs?.problem ??
    (Object.hasOwn(unavailable, plugin.id) ? unavailable[plugin.id] : null) ??
    null;
  const pulled = pulledWhy(catalog, plugin.id, approval.hash);
  const standing =
    manifest === null || problem !== null || pulled !== null
      ? 'attention'
      : update
        ? 'update'
        : 'installed';
  return { standing, approval, manifest, update, problem, pulled };
}

/** Why the catalog pulled version `hash` of plugin `id`, or the whole plugin, if it did. */
export const pulledWhy = (
  catalog: pluginRoutes.CatalogInfo | undefined,
  id: string,
  hash: string,
): string | null =>
  catalog?.pulled.find((pull) => pull.id === id && (pull.hash === null || pull.hash === hash))
    ?.reason ?? null;
