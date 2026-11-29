import {
  Catalog,
  CatalogFilesError,
  checkCatalogFiles,
  MAX_BUNDLE_BYTES,
  readCatalogBundle,
  verifyCatalogVersion,
  type CatalogPlugin,
} from '@wikistow/client/plugin-catalog';
import { eq, inArray } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { pluginCatalog, pluginCatalogSkips, plugins, pluginVersions } from '../db/schema/index.ts';
import type { PluginStore } from './store.ts';

/*
 * Following the public plugin catalog (#780, protocol section 19): each
 * run reads `catalog.json`, checks every signature against its author's
 * key, reserves every plugin ID it names so no account can upload one,
 * downloads each version this server lacks and checks its files against
 * its signed hash before adding it to the library, and removes what the
 * catalog pulled. A version is removed only when `removed` names it, never
 * because the catalog stopped listing it, so a catalog served empty or cut
 * short takes nothing away. Catalog plugins have no owner here; people
 * install them as any library plugin, by approving a hash.
 */

/** The catalog servers follow unless `PLUGIN_CATALOG` says otherwise. */
export const DEFAULT_PLUGIN_CATALOG = 'https://skint007.github.io/wikistow-plugins/catalog.json';

/** The most `catalog.json` may be. */
const MAX_CATALOG_BYTES = 32 * 1024 * 1024;
/** How long one download may take, and one run's downloads together. */
const FETCH_MS = 60_000;
const RUN_MS = 10 * 60_000;
/** The most versions one run adds; the rest wait for the next. */
const MAX_IMPORTS = 50;

/** Downloads: GitHub sends release files from another host, so redirects are followed. */
export type CatalogFetch = (url: string, init: RequestInit) => Promise<Response>;
const fetchFollowing: CatalogFetch = (url, init) =>
  globalThis.fetch(url, { ...init, redirect: 'follow' });

/** A catalog that can't be followed; the run changes nothing. */
export class CatalogUnreadable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogUnreadable';
  }
}

/** The bytes at `url`, https only, at most `max`, within `ms`. */
async function download(fetch: CatalogFetch, url: string, max: number, ms: number) {
  if (new URL(url).protocol !== 'https:')
    throw new CatalogFilesError('It isn’t at an https address.');
  const response = await fetch(url, { signal: AbortSignal.timeout(Math.max(1, Math.floor(ms))) });
  if (!response.ok || !response.body) {
    throw new CatalogFilesError(`Downloading it answered ${response.status}.`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new CatalogFilesError(`It is over ${max} bytes.`);
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}

/**
 * `json` as a catalog this server follows: `catalog.json`'s shape, every
 * plugin's author listed, and every version signed by its author's key.
 * Anything else refuses the whole catalog: its CI checked all of it, so a
 * bad signature means the catalog isn't what its CI made.
 */
export function checkCatalog(json: unknown): Catalog {
  const parsed = Catalog.safeParse(json);
  if (!parsed.success) throw new CatalogUnreadable('It isn’t a catalog this server reads.');
  const catalog = parsed.data;
  const ids = new Set<string>();
  for (const plugin of catalog.plugins) {
    if (ids.has(plugin.id)) throw new CatalogUnreadable(`It lists ${plugin.id} twice.`);
    ids.add(plugin.id);
    const author = Object.hasOwn(catalog.authors, plugin.author)
      ? catalog.authors[plugin.author]
      : undefined;
    if (!author) throw new CatalogUnreadable(`${plugin.id}’s author isn’t listed.`);
    for (const version of plugin.versions) {
      if (!verifyCatalogVersion(author.key, plugin.id, version.hash, version.signature)) {
        throw new CatalogUnreadable(`${plugin.id} ${version.version} isn’t signed by its author.`);
      }
    }
  }
  return catalog;
}

/** Remove `hashes` of catalog plugins from the library: their rows, then their files. */
async function removeVersions(db: Database, store: PluginStore, hashes: readonly string[]) {
  if (hashes.length === 0) return 0;
  const gone = await db
    .delete(pluginVersions)
    .where(inArray(pluginVersions.hash, [...hashes]))
    .returning({ hash: pluginVersions.hash });
  for (const { hash } of gone) await store.delete(hash);
  return gone.length;
}

/**
 * Follow the catalog at `url` once. Counts of what changed: versions
 * `imported`, versions `pulled`, versions that `failed` their download or
 * check (tried again next run), versions `waiting` for a later run, and
 * catalog IDs this server's own library already has (`conflicts`), which
 * aren't followed here.
 */
export async function followCatalog(
  db: Database,
  store: PluginStore,
  { url, fetch = fetchFollowing }: { url: string; fetch?: CatalogFetch },
) {
  const started = performance.now();
  let json: unknown;
  try {
    json = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        await download(fetch, url, MAX_CATALOG_BYTES, FETCH_MS),
      ),
    );
  } catch (error) {
    throw new CatalogUnreadable(
      error instanceof CatalogFilesError ? error.message : 'It isn’t UTF-8 JSON.',
    );
  }
  const catalog = checkCatalog(json);
  const counts = { imported: 0, pulled: 0, failed: 0, waiting: 0, conflicts: 0 };

  // Every ID it names is the catalog's here, pulled ones included, so a
  // version of another account's can never arrive as an update of one.
  const named = [
    ...new Set([
      ...catalog.plugins.map(({ id }) => id),
      ...catalog.removed.plugins.map(({ id }) => id),
      ...catalog.removed.versions.map(({ id }) => id),
    ]),
  ];
  if (named.length > 0) {
    await db
      .insert(plugins)
      .values(named.map((id) => ({ id, fromCatalog: true })))
      .onConflictDoNothing();
  }
  const rows =
    named.length === 0
      ? []
      : await db
          .select({ id: plugins.id, fromCatalog: plugins.fromCatalog })
          .from(plugins)
          .where(inArray(plugins.id, named));
  const ours = new Set(rows.filter((row) => row.fromCatalog).map((row) => row.id));
  counts.conflicts = rows.filter((row) => !row.fromCatalog).length;

  // What it pulled, of catalog plugins only.
  const pulledIds = catalog.removed.plugins.map(({ id }) => id).filter((id) => ours.has(id));
  const held =
    ours.size === 0
      ? []
      : await db
          .select({ hash: pluginVersions.hash, pluginId: pluginVersions.pluginId })
          .from(pluginVersions)
          .where(inArray(pluginVersions.pluginId, [...ours]));
  const pulled = new Set(pulledIds);
  const pulledVersions = new Set(catalog.removed.versions.map(({ id, hash }) => `${id} ${hash}`));
  counts.pulled = await removeVersions(
    db,
    store,
    held
      .filter(
        ({ hash, pluginId }) => pulled.has(pluginId) || pulledVersions.has(`${pluginId} ${hash}`),
      )
      .map(({ hash }) => hash),
  );

  // What an administrator removed here stays removed.
  const skips = await db.select().from(pluginCatalogSkips);
  const skipped = (id: string, hash: string) =>
    skips.some((skip) => skip.pluginId === id && (skip.hash === null || skip.hash === hash));
  const have = new Set(
    (await db.select({ hash: pluginVersions.hash }).from(pluginVersions)).map(({ hash }) => hash),
  );
  const wanted: { plugin: CatalogPlugin; version: CatalogPlugin['versions'][number] }[] = [];
  for (const plugin of catalog.plugins) {
    if (!ours.has(plugin.id) || pulled.has(plugin.id)) continue;
    // Oldest first, so the library lists them in their order.
    for (const version of [...plugin.versions].reverse()) {
      if (have.has(version.hash) || skipped(plugin.id, version.hash)) continue;
      if (pulledVersions.has(`${plugin.id} ${version.hash}`)) continue;
      wanted.push({ plugin, version });
    }
  }
  for (const { plugin, version } of wanted) {
    const left = RUN_MS - (performance.now() - started);
    if (counts.imported + counts.failed >= MAX_IMPORTS || left < 1000) {
      counts.waiting += 1;
      continue;
    }
    try {
      const files = readCatalogBundle(
        await download(fetch, version.url, MAX_BUNDLE_BYTES, Math.min(FETCH_MS, left)),
      );
      const checked = await checkCatalogFiles(files, { id: plugin.id, ...version });
      await store.put(version.hash, files);
      const size = [...files.values()].reduce((total, data) => total + data.length, 0);
      const [added] = await db
        .insert(pluginVersions)
        .values({
          hash: version.hash,
          pluginId: plugin.id,
          manifest: checked.manifest,
          files: checked.files,
          size,
          uploadedBy: null,
        })
        .onConflictDoNothing()
        .returning({ hash: pluginVersions.hash });
      if (added) counts.imported += 1;
    } catch {
      // Tried again next run; its files, if any were stored, the sweep removes.
      counts.failed += 1;
    }
  }

  await db
    .insert(pluginCatalog)
    .values({ id: 1, url, catalog, fetchedAt: new Date() })
    .onConflictDoUpdate({ target: pluginCatalog.id, set: { url, catalog, fetchedAt: new Date() } });
  return counts;
}

/**
 * Remember that an administrator removed catalog plugin `pluginId`, or
 * its version `hash`, here, so following the catalog doesn't bring it back.
 */
export async function skipCatalogPlugin(
  db: Pick<Database, 'insert'>,
  { pluginId, hash }: { pluginId: string; hash: string | null },
) {
  await db.insert(pluginCatalogSkips).values({ pluginId, hash }).onConflictDoNothing();
}

/** Each catalog plugin's author's name, by plugin ID, from the catalog last followed. */
export async function catalogAuthors(db: Database): Promise<Map<string, string>> {
  const [row] = await db
    .select({ catalog: pluginCatalog.catalog })
    .from(pluginCatalog)
    .where(eq(pluginCatalog.id, 1));
  const names = new Map<string, string>();
  const authors = row?.catalog.authors ?? {};
  for (const plugin of row?.catalog.plugins ?? []) {
    const author = Object.hasOwn(authors, plugin.author) ? authors[plugin.author] : undefined;
    if (author) names.set(plugin.id, author.name);
  }
  return names;
}
