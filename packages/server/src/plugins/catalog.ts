import {
  Catalog,
  CatalogFilesError,
  checkCatalogFiles,
  MAX_BUNDLE_BYTES,
  readCatalogBundle,
  verifyCatalogVersion,
  type CatalogPlugin,
} from '@wikistow/client/plugin-catalog';
import { and, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { randomInt, randomUUID } from 'node:crypto';
import type { Database } from '../db/client.ts';
import { pluginCatalog, pluginCatalogSkips, plugins, pluginVersions } from '../db/schema/index.ts';
import type { PluginStore } from './store.ts';
import { deleteUnlistedVersion, storeVersion } from './versions.ts';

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

/**
 * How the follower fetches: one request, redirects not followed, so each
 * hop can be held to https (`download`). Tests pass their own.
 */
export type CatalogFetch = (url: string, init: RequestInit) => Promise<Response>;
const fetchOnce: CatalogFetch = (url, init) =>
  globalThis.fetch(url, { ...init, redirect: 'manual' });

/** The most redirects a download follows: GitHub sends release files from another host. */
const MAX_REDIRECTS = 5;

/** A catalog that can't be followed; the run changes nothing. */
export class CatalogUnreadable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogUnreadable';
  }
}

/** The bytes at `url`, at most `max`, within `ms`, every hop of it https. */
async function download(fetch: CatalogFetch, url: string, max: number, ms: number) {
  const signal = AbortSignal.timeout(Math.max(1, Math.floor(ms)));
  let at = url;
  let response: Response;
  for (let hops = 0; ; hops += 1) {
    if (new URL(at).protocol !== 'https:') {
      throw new CatalogFilesError('It isn’t at an https address.');
    }
    response = await fetch(at, { signal, redirect: 'manual' });
    const location = response.headers.get('location');
    if (response.status < 300 || response.status > 399 || location === null) break;
    await response.body?.cancel();
    if (hops >= MAX_REDIRECTS) throw new CatalogFilesError('It redirects too many times.');
    at = new URL(location, at).href;
  }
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
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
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
/**
 * Remove what the catalog pulled of catalog plugin `pluginId`: every
 * version if `all`, else those of `hashes`. Under the plugin's row lock,
 * as an administrator's removal takes it, one plugin at a time; then each
 * version's files, under its hash's lock, still holding the lease.
 */
async function pullVersions(
  db: Database,
  store: PluginStore,
  token: string,
  pluginId: string,
  { all, hashes }: { all: boolean; hashes: readonly string[] },
) {
  if (!all && hashes.length === 0) return 0;
  const gone = await db.transaction(async (tx) => {
    await holdLease(tx, token);
    await tx
      .select({ id: plugins.id })
      .from(plugins)
      .where(and(eq(plugins.id, pluginId), eq(plugins.fromCatalog, true)))
      .for('update');
    // Again, as the row lock may have waited past the lease's end.
    await holdLease(tx, token);
    return tx
      .delete(pluginVersions)
      .where(
        and(
          eq(pluginVersions.pluginId, pluginId),
          all ? undefined : inArray(pluginVersions.hash, [...hashes]),
        ),
      )
      .returning({ hash: pluginVersions.hash });
  });
  // After the delete commits: another run or an upload may have named the
  // same files since, which the hash's lock and its row check see.
  for (const { hash } of gone) {
    await deleteUnlistedVersion(db, store, hash, { check: (tx) => holdLease(tx, token) });
  }
  return gone.length;
}

/** A run whose lease another run took; it stops, having changed only what it held the lease for. */
class LeaseLost extends Error {
  constructor() {
    super('Another run took over following the catalog');
    this.name = 'LeaseLost';
  }
}

/**
 * Check, in `tx`, that run `token` still holds the lease, and keep it
 * from being taken until `tx` ends: every write a run makes does this
 * first, so a run that outlived its lease changes nothing more.
 */
async function holdLease(tx: Pick<Database, 'select'>, token: string) {
  const [held] = await tx
    .select({ id: pluginCatalog.id })
    .from(pluginCatalog)
    .where(
      and(
        eq(pluginCatalog.id, 1),
        eq(pluginCatalog.leaseToken, token),
        // The time now, not the transaction's start, which may be before a lock wait.
        gt(pluginCatalog.leaseUntil, sql`clock_timestamp()`),
      ),
    )
    .for('share');
  if (!held) throw new LeaseLost();
}

/** `items` in groups of at most `size`, for statements with fewer binds than Postgres's limit. */
const chunks = <T>(items: readonly T[], size = 1000) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );

/** How long a run may hold the catalog: its time, with room to save. */
const LEASE_MS = RUN_MS + 5 * 60_000;

const EMPTY: Catalog = {
  format: 1,
  authors: {},
  plugins: [],
  removed: { plugins: [], versions: [] },
};

/** `items` in a random order, so no few of them always go first. */
const shuffled = <T>(items: readonly T[]) => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
};

/**
 * Follow the catalog at `url` once, if no other run, here or on another
 * server sharing the database, is following it (`busy` 1, changing
 * nothing). Counts of what changed: versions `imported`, versions
 * `pulled`, versions that `failed` their download or check (tried again
 * next run), versions `waiting` for a later run, and catalog IDs this
 * server's own library already has (`conflicts`), which aren't followed
 * here.
 */
export async function followCatalog(
  db: Database,
  store: PluginStore,
  { url, fetch = fetchOnce }: { url: string; fetch?: CatalogFetch },
) {
  const counts = { busy: 0, imported: 0, pulled: 0, failed: 0, waiting: 0, conflicts: 0 };
  const token = randomUUID();
  await db
    .insert(pluginCatalog)
    .values({ id: 1, url, catalog: EMPTY, fetchedAt: new Date(0), leaseUntil: new Date(0) })
    .onConflictDoNothing();
  const [claimed] = await db
    .update(pluginCatalog)
    .set({ leaseToken: token, leaseUntil: sql`now() + ${`${LEASE_MS} milliseconds`}::interval` })
    .where(and(eq(pluginCatalog.id, 1), lt(pluginCatalog.leaseUntil, sql`now()`)))
    .returning({ id: pluginCatalog.id });
  if (!claimed) return { ...counts, busy: 1 };
  try {
    await followOnce(db, store, url, fetch, token, counts);
  } finally {
    await db
      .update(pluginCatalog)
      .set({ leaseToken: null, leaseUntil: sql`now()` })
      .where(and(eq(pluginCatalog.id, 1), eq(pluginCatalog.leaseToken, token)));
  }
  return counts;
}

async function followOnce(
  db: Database,
  store: PluginStore,
  url: string,
  fetch: CatalogFetch,
  token: string,
  counts: Record<'imported' | 'pulled' | 'failed' | 'waiting' | 'conflicts', number>,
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
  /** A plugin's author as the catalog lists them: name, GitHub login, and the plugin's repository. */
  const listingOf = (plugin: CatalogPlugin) => ({
    authorName: catalog.authors[plugin.author]?.name ?? null,
    authorLogin: plugin.author,
    repo: plugin.repo,
  });
  const nobody: { authorName: null; authorLogin: null; repo: null } = {
    authorName: null,
    authorLogin: null,
    repo: null,
  };

  // Every ID it names is the catalog's here, pulled ones included, so a
  // version of another account's can never arrive as an update of one.
  const named = [
    ...new Set([
      ...catalog.plugins.map(({ id }) => id),
      ...catalog.removed.plugins.map(({ id }) => id),
      ...catalog.removed.versions.map(({ id }) => id),
    ]),
  ];
  const listedAs = new Map(catalog.plugins.map((plugin) => [plugin.id, listingOf(plugin)]));
  type Listing = {
    authorName: string | null;
    authorLogin: string | null;
    repo: string | null;
  };
  const rows: ({ id: string; fromCatalog: boolean } & Listing)[] = [];
  for (const group of chunks(named)) {
    rows.push(
      ...(await db.transaction(async (tx) => {
        await holdLease(tx, token);
        await tx
          .insert(plugins)
          .values(group.map((id) => ({ id, fromCatalog: true, ...(listedAs.get(id) ?? nobody) })))
          .onConflictDoNothing();
        // Again, as the insert may have waited on another's insert of an ID past the lease's end.
        await holdLease(tx, token);
        return tx
          .select({
            id: plugins.id,
            fromCatalog: plugins.fromCatalog,
            authorName: plugins.authorName,
            authorLogin: plugins.authorLogin,
            repo: plugins.repo,
          })
          .from(plugins)
          .where(inArray(plugins.id, group));
      })),
    );
  }
  const ours = new Set(rows.filter((row) => row.fromCatalog).map((row) => row.id));
  counts.conflicts = rows.filter((row) => !row.fromCatalog).length;
  // The author and repository as the catalog says them now; kept when it lists the plugin no more.
  const renamed = rows.filter((row) => {
    const now = listedAs.get(row.id);
    return (
      row.fromCatalog &&
      now?.authorName &&
      (now.authorName !== row.authorName ||
        now.authorLogin !== row.authorLogin ||
        now.repo !== row.repo)
    );
  });
  for (const group of chunks(renamed)) {
    await db.transaction(async (tx) => {
      await tx
        .select({ id: plugins.id })
        .from(plugins)
        .where(
          and(
            inArray(
              plugins.id,
              group.map(({ id }) => id),
            ),
            eq(plugins.fromCatalog, true),
          ),
        )
        .orderBy(plugins.id)
        .for('update');
      // After the row locks, which may have waited past the lease's end.
      await holdLease(tx, token);
      for (const row of group) {
        await tx
          .update(plugins)
          .set(listedAs.get(row.id) ?? nobody)
          .where(and(eq(plugins.id, row.id), eq(plugins.fromCatalog, true)));
      }
    });
  }

  // What it pulled, of catalog plugins only.
  const pulled = new Set(catalog.removed.plugins.map(({ id }) => id).filter((id) => ours.has(id)));
  const pulledVersions = new Set(catalog.removed.versions.map(({ id, hash }) => `${id} ${hash}`));
  const byPlugin = new Map<string, string[]>();
  for (const { id, hash } of catalog.removed.versions) {
    if (!ours.has(id) || pulled.has(id)) continue;
    const hashes = byPlugin.get(id);
    if (hashes) hashes.push(hash);
    else byPlugin.set(id, [hash]);
  }
  for (const id of pulled) {
    counts.pulled += await pullVersions(db, store, token, id, { all: true, hashes: [] });
  }
  for (const [id, hashes] of byPlugin) {
    for (const group of chunks(hashes)) {
      counts.pulled += await pullVersions(db, store, token, id, { all: false, hashes: group });
    }
  }

  // Each version this server lacks, in a new order each run, so versions
  // that keep failing can't keep the others waiting.
  const have = new Map(
    (
      await db
        .select({ hash: pluginVersions.hash, pluginId: pluginVersions.pluginId })
        .from(pluginVersions)
    ).map(({ hash, pluginId }) => [hash, pluginId]),
  );
  // What an administrator removed here isn't downloaded; one removed while
  // a version downloads is checked again as it is added.
  const skips = await db.select().from(pluginCatalogSkips);
  const skipped = (id: string, hash: string) =>
    skips.some((skip) => skip.pluginId === id && (skip.hash === null || skip.hash === hash));
  const wanted: { plugin: CatalogPlugin; version: CatalogPlugin['versions'][number] }[] = [];
  for (const plugin of catalog.plugins) {
    if (!ours.has(plugin.id) || pulled.has(plugin.id)) continue;
    for (const version of plugin.versions) {
      if (pulledVersions.has(`${plugin.id} ${version.hash}`)) continue;
      if (skipped(plugin.id, version.hash)) continue;
      const owner = have.get(version.hash);
      // Another plugin's version under this one's ID: a hash covers its
      // manifest, so it can only be a mistake. Left alone, and counted.
      if (owner !== undefined && owner !== plugin.id) counts.failed += 1;
      if (owner === undefined) wanted.push({ plugin, version });
    }
  }
  let attempts = 0;
  for (const { plugin, version } of shuffled(wanted)) {
    const left = RUN_MS - (performance.now() - started);
    if (attempts >= MAX_IMPORTS || left < 1000) {
      counts.waiting += 1;
      continue;
    }
    attempts += 1;
    try {
      const files = readCatalogBundle(
        await download(fetch, version.url, MAX_BUNDLE_BYTES, Math.min(FETCH_MS, left)),
      );
      const checked = await checkCatalogFiles(files, { id: plugin.id, ...version });
      const size = [...files.values()].reduce((total, data) => total + data.length, 0);
      // Its files and row together, under its hash's lock (`storeVersion`).
      const added = await storeVersion(db, store, version.hash, files, async (tx, put) => {
        await holdLease(tx, token);
        // Under the row an administrator's removal locks, so one made
        // while this downloaded is seen here, and wins.
        await tx
          .select({ id: plugins.id })
          .from(plugins)
          .where(and(eq(plugins.id, plugin.id), eq(plugins.fromCatalog, true)))
          .for('update');
        const [skip] = await tx
          .select({ pluginId: pluginCatalogSkips.pluginId })
          .from(pluginCatalogSkips)
          .where(
            and(
              eq(pluginCatalogSkips.pluginId, plugin.id),
              or(isNull(pluginCatalogSkips.hash), eq(pluginCatalogSkips.hash, version.hash)),
            ),
          );
        if (skip) return false;
        // Again, as the row lock may have waited past the lease's end.
        await holdLease(tx, token);
        await put();
        const inserted = await tx
          .insert(pluginVersions)
          .values({
            hash: version.hash,
            pluginId: plugin.id,
            manifest: checked.manifest,
            files: checked.files,
            size,
            uploadedBy: null,
            // Whose key its signature checked against, as the catalog named them then.
            signedByLogin: plugin.author,
            signedByName: catalog.authors[plugin.author]?.name ?? plugin.author,
          })
          .onConflictDoNothing()
          .returning({ hash: pluginVersions.hash });
        return inserted.length > 0;
      });
      if (added) counts.imported += 1;
    } catch (error) {
      if (error instanceof LeaseLost) throw error;
      // Tried again next run; files stored for it, the sweep removes.
      counts.failed += 1;
    }
  }

  await db.transaction(async (tx) => {
    await holdLease(tx, token);
    await tx
      .update(pluginCatalog)
      .set({ url, catalog, fetchedAt: new Date() })
      .where(eq(pluginCatalog.id, 1));
  });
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

/**
 * What the library's catalog plugins are (`pluginRoutes.catalogInfo`), as
 * this server holds them, whatever the catalog lists now: each one's
 * author and repository as last listed, and who signed each version it
 * imported; what the catalog it last read pulled and why; and, for an
 * administrator only, the catalog IDs this server's own library has
 * (`conflicts`), which may be Only me plugins.
 */
export async function catalogInfo(
  db: Database,
  { following, admin }: { following: boolean; admin: boolean },
) {
  const [row] = await db
    .select({ catalog: pluginCatalog.catalog, fetchedAt: pluginCatalog.fetchedAt })
    .from(pluginCatalog)
    .where(eq(pluginCatalog.id, 1));
  const catalog = row?.catalog ?? EMPTY;
  const read = row && row.fetchedAt.getTime() > 0 ? row.fetchedAt.toISOString() : null;
  const held = await db
    .select({
      id: plugins.id,
      authorName: plugins.authorName,
      authorLogin: plugins.authorLogin,
      repo: plugins.repo,
    })
    .from(plugins)
    .where(eq(plugins.fromCatalog, true))
    .orderBy(plugins.id);
  const signed = await db
    .select({
      pluginId: pluginVersions.pluginId,
      hash: pluginVersions.hash,
      login: pluginVersions.signedByLogin,
      name: pluginVersions.signedByName,
    })
    .from(pluginVersions)
    .innerJoin(plugins, eq(plugins.id, pluginVersions.pluginId))
    .where(eq(plugins.fromCatalog, true));
  const ours = new Set(held.map(({ id }) => id));
  const named = [
    ...new Set([
      ...catalog.plugins.map(({ id }) => id),
      ...catalog.removed.plugins.map(({ id }) => id),
      ...catalog.removed.versions.map(({ id }) => id),
    ]),
  ];
  const conflicts: string[] = [];
  if (admin) {
    for (const group of chunks(named.filter((id) => !ours.has(id)))) {
      for (const plugin of await db
        .select({ id: plugins.id })
        .from(plugins)
        .where(and(inArray(plugins.id, group), eq(plugins.fromCatalog, false)))) {
        conflicts.push(plugin.id);
      }
    }
  }
  return {
    following,
    fetchedAt: read,
    plugins: held.flatMap(({ id, authorName, authorLogin, repo }) =>
      authorName && authorLogin && repo
        ? [
            {
              id,
              author: { login: authorLogin, name: authorName },
              repo,
              versions: signed
                .filter((version) => version.pluginId === id && version.login && version.name)
                .map((version) => ({
                  hash: version.hash,
                  signedBy: { login: version.login ?? '', name: version.name ?? '' },
                })),
            },
          ]
        : [],
    ),
    pulled: [
      ...catalog.removed.plugins.map(({ id, reason }) => ({ id, hash: null, reason })),
      ...catalog.removed.versions.map(({ id, hash, reason }) => ({ id, hash, reason })),
    ].filter(({ id }) => ours.has(id)),
    conflicts: conflicts.sort(),
  };
}
