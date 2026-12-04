// Following the public plugin catalog (#780): what a run imports, reserves,
// pulls and refuses, and how catalog plugins show in the library.
import { createApiClient } from '@wikistow/client';
import {
  catalogBundle,
  makeAuthorKey,
  releaseUrl,
  signCatalogVersion,
  type Catalog,
} from '@wikistow/client/plugin-catalog';
import { pluginRoutes } from '@wikistow/contracts';
import { pluginHash } from '@wikistow/plugin-sdk/files';
import {
  CatalogUnreadable,
  filePluginStore,
  followCatalog,
  schema,
  type CatalogFetch,
} from '@wikistow/server';
import { eq, sql } from 'drizzle-orm';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { signedInPerson } from './support/accounts.ts';
import { createTestApp, type TestApp } from './support/harness.ts';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

type Person = Awaited<ReturnType<typeof signedInPerson>>;

const CATALOG_URL = 'https://catalog.example/catalog.json';
const text = (value: string) => new TextEncoder().encode(value);

/** A built plugin's files. */
const built = (id: string, version: string, script = `export const v = '${version}';`) =>
  new Map([
    [
      'wikistow-plugin.json',
      text(JSON.stringify({ id, name: `Plugin ${id}`, version, api: 1, script: 'script.js' })),
    ],
    ['script.js', text(script)],
  ]);

const ada = makeAuthorKey();
const mallory = makeAuthorKey();

/** A catalog in the making, and the files a fetch serves for it. */
function catalogHost() {
  const served = new Map<string, Uint8Array | number>();
  const asked: string[] = [];
  const catalog: Catalog = {
    format: 1,
    authors: { ada: { name: 'Ada Lovelace', key: ada.key } },
    plugins: [],
    removed: { plugins: [], versions: [] },
  };
  /** Add version `version` of `id`, signed by `key`, and serve its bundle. */
  const add = async (id: string, version: string, key = ada, files = built(id, version)) => {
    const hash = await pluginHash(files);
    const url = releaseUrl(`ada/${id}`, id, version);
    served.set(url, text(catalogBundle(files)));
    let plugin = catalog.plugins.find((p) => p.id === id);
    if (!plugin) {
      plugin = { id, author: 'ada', repo: `ada/${id}`, versions: [] };
      catalog.plugins.push(plugin);
    }
    plugin.versions.unshift({
      version,
      hash,
      signature: signCatalogVersion(key.secretKey, id, hash),
      url,
    });
    return { hash, url };
  };
  const fetch: CatalogFetch = async (url) => {
    asked.push(url);
    const body = url === CATALOG_URL ? text(JSON.stringify(catalog)) : served.get(url);
    if (body === undefined) return new Response('Not Found', { status: 404 });
    if (typeof body === 'number') return new Response('Failed', { status: body });
    return new Response(new Uint8Array(body));
  };
  const follow = () => followCatalog(t.db, filePluginStore(t.blobDir), { url: CATALOG_URL, fetch });
  return { catalog, served, asked, add, follow, fetch };
}

const list = async (person: Person) =>
  (await createApiClient({ fetch: person.browser.fetch }).call(pluginRoutes.listPlugins, {}))
    .plugins;

const upload = (person: Person, files: Map<string, Uint8Array>) =>
  person.browser.request('/api/plugins', {
    method: 'POST',
    json: {
      files: [...files].map(([path, data]) => ({
        path,
        data: Buffer.from(data).toString('base64url'),
      })),
    },
  });

describe('following the plugin catalog', () => {
  let ann: Person;
  let admin: Person;
  beforeAll(async () => {
    [ann, admin] = await Promise.all([signedInPerson(t), signedInPerson(t, 'admin')]);
  });

  it('imports signed versions, lists them under their author, and serves their files', async () => {
    const host = catalogHost();
    const first = await host.add('word-count', '1.0.0');
    const second = await host.add('word-count', '1.1.0');
    expect(await host.follow()).toEqual({
      busy: 0,
      imported: 2,
      pulled: 0,
      failed: 0,
      waiting: 0,
      conflicts: 0,
    });
    const listed = (await list(ann)).find((p) => p.id === 'word-count');
    expect(listed).toMatchObject({ owner: { name: 'Ada Lovelace' }, mine: false });
    expect(listed?.versions.map((v) => v.hash)).toEqual([second.hash, first.hash]);
    const file = await ann.browser.request(`/plugins/word-count/${first.hash}/script.js`);
    expect(await file.text()).toBe("export const v = '1.0.0';");

    // Nothing new: nothing downloaded again.
    host.asked.length = 0;
    expect((await host.follow()).imported).toBe(0);
    expect(host.asked).toEqual([CATALOG_URL]);
  });

  it('reserves every ID the catalog names, so no account can upload one', async () => {
    const host = catalogHost();
    await host.add('tables', '1.0.0');
    host.catalog.removed.plugins.push({ id: 'gone-plugin', reason: 'Pulled.' });
    await host.follow();
    for (const id of ['tables', 'gone-plugin']) {
      const res = await upload(ann, built(id, '9.0.0'));
      expect(res.status).toBe(403);
      expect(await res.text()).toMatch(/is the public plugin catalog's/);
    }
  });

  it('leaves an ID this server’s library has alone, and counts it', async () => {
    expect((await upload(ann, built('local-one', '1.0.0'))).status).toBe(201);
    const host = catalogHost();
    await host.add('local-one', '2.0.0');
    expect(await host.follow()).toMatchObject({ imported: 0, conflicts: 1 });
    const listed = (await list(ann)).find((p) => p.id === 'local-one');
    expect(listed?.mine).toBe(true);
    expect(listed?.versions.map((v) => v.manifest.version)).toEqual(['1.0.0']);
  });

  it('refuses a catalog with a version its author didn’t sign, changing nothing', async () => {
    const host = catalogHost();
    await host.add('honest', '1.0.0');
    await host.add('forged', '1.0.0', mallory);
    await expect(host.follow()).rejects.toThrow(CatalogUnreadable);
    // Not even the signed one before it.
    const ids = (await list(ann)).map((p) => p.id);
    expect(ids).not.toContain('forged');
    expect(ids).not.toContain('honest');
    expect((await upload(ann, built('forged', '1.0.0'))).status).toBe(201);
  });

  it('skips a version whose files aren’t what was signed, or that can’t be had, and tries again', async () => {
    const host = catalogHost();
    const { url } = await host.add('swapped', '1.0.0');
    host.served.set(url, text(catalogBundle(built('swapped', '1.0.0', 'export const evil = 1;'))));
    const missing = await host.add('flaky', '1.0.0');
    host.served.set(missing.url, 503);
    expect(await host.follow()).toMatchObject({ imported: 0, failed: 2 });
    expect((await list(ann)).map((p) => p.id)).not.toContain('swapped');
    // Once the release serves the right files, the next run takes it.
    host.served.set(missing.url, text(catalogBundle(built('flaky', '1.0.0'))));
    expect(await host.follow()).toMatchObject({ imported: 1, failed: 1 });
  });

  it('removes only what the catalog pulls, never what it stops listing', async () => {
    const host = catalogHost();
    const one = await host.add('pulled-one', '1.0.0');
    const two = await host.add('pulled-one', '1.1.0');
    const kept = await host.add('kept-one', '1.0.0');
    await host.follow();
    // A catalog served empty takes nothing away.
    const plugins = [...host.catalog.plugins];
    host.catalog.plugins.length = 0;
    expect(await host.follow()).toMatchObject({ pulled: 0 });
    expect((await list(ann)).map((p) => p.id)).toEqual(
      expect.arrayContaining(['pulled-one', 'kept-one']),
    );
    host.catalog.plugins.push(...plugins);
    // Pulling a version, then the whole plugin.
    host.catalog.removed.versions.push({ id: 'pulled-one', hash: two.hash, reason: 'Broken.' });
    expect(await host.follow()).toMatchObject({ pulled: 1 });
    const left = (await list(ann)).find((p) => p.id === 'pulled-one');
    expect(left?.versions.map((v) => v.hash)).toEqual([one.hash]);
    host.catalog.removed.plugins.push({ id: 'pulled-one', reason: 'Malware.' });
    expect(await host.follow()).toMatchObject({ pulled: 1 });
    expect((await list(ann)).map((p) => p.id)).not.toContain('pulled-one');
    expect((await ann.browser.request(`/plugins/pulled-one/${one.hash}/script.js`)).status).toBe(
      404,
    );
    await expect(stat(join(t.blobDir, 'plugins', one.hash))).rejects.toThrow();
    expect((await list(ann)).find((p) => p.id === 'kept-one')?.versions[0]?.hash).toBe(kept.hash);
  });

  it('keeps what an administrator removed here removed', async () => {
    const host = catalogHost();
    const first = await host.add('admin-gone', '1.0.0');
    await host.follow();
    // Its owner is the catalog: no member removes it, an administrator may.
    const path = `/api/plugins/admin-gone/versions/${first.hash}`;
    expect((await ann.browser.request(path, { method: 'DELETE' })).status).toBe(403);
    expect((await admin.browser.request(path, { method: 'DELETE' })).status).toBe(200);
    expect(await host.follow()).toMatchObject({ imported: 0 });
    await host.add('admin-gone', '1.1.0');
    expect(await host.follow()).toMatchObject({ imported: 1 });
    expect(
      (await admin.browser.request('/api/plugins/admin-gone', { method: 'DELETE' })).status,
    ).toBe(200);
    await host.add('admin-gone', '1.2.0');
    expect(await host.follow()).toMatchObject({ imported: 0 });
    const { pluginVersions } = schema;
    const rows = await t.db
      .select({ hash: pluginVersions.hash })
      .from(pluginVersions)
      .where(eq(pluginVersions.pluginId, 'admin-gone'));
    expect(rows).toEqual([]);
  });

  /** A fetch that waits at `url` until `release`, saying when it got there. */
  const pausedAt = (host: ReturnType<typeof catalogHost>, url: string) => {
    let arrive!: () => void;
    let release!: () => void;
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    const fetch: CatalogFetch = async (at, init) => {
      if (at === url) {
        arrive();
        await released;
      }
      return host.fetch(at, init);
    };
    const follow = () =>
      followCatalog(t.db, filePluginStore(t.blobDir), { url: CATALOG_URL, fetch });
    return { arrived, release, follow };
  };

  it('runs one follow at a time, whichever server starts it', async () => {
    const host = catalogHost();
    await host.add('one-at-a-time', '1.0.0');
    const paused = pausedAt(host, CATALOG_URL);
    const first = paused.follow();
    await paused.arrived;
    expect(await host.follow()).toMatchObject({ busy: 1, imported: 0 });
    paused.release();
    expect(await first).toMatchObject({ busy: 0, imported: 1 });
    // The lease is given back: the next run follows.
    expect((await host.follow()).busy).toBe(0);
  });

  it('stops a run that outlived its lease, once another run took it', async () => {
    const host = catalogHost();
    const { url, hash } = await host.add('outlived', '1.0.0');
    const paused = pausedAt(host, url);
    const stale = paused.follow();
    await paused.arrived;
    // Its lease runs out, and another run takes over and follows.
    await t.db.update(schema.pluginCatalog).set({ leaseUntil: new Date(Date.now() - 1000) });
    const other = catalogHost();
    expect(await other.follow()).toMatchObject({ busy: 0 });
    paused.release();
    await expect(stale).rejects.toThrow('Another run took over following the catalog');
    expect((await list(ann)).map((p) => p.id)).not.toContain('outlived');
    // Nothing written to disk either.
    await expect(stat(join(t.blobDir, 'plugins', hash))).rejects.toThrow();
  });

  it('keeps an administrator’s removal made while a version downloads', async () => {
    const host = catalogHost();
    await host.add('removed-meanwhile', '1.0.0');
    await host.follow();
    const { url, hash } = await host.add('removed-meanwhile', '2.0.0');
    const paused = pausedAt(host, url);
    const run = paused.follow();
    await paused.arrived;
    const res = await admin.browser.request('/api/plugins/removed-meanwhile', { method: 'DELETE' });
    expect(res.status).toBe(200);
    paused.release();
    expect(await run).toMatchObject({ imported: 0, failed: 0 });
    expect((await list(ann)).map((p) => p.id)).not.toContain('removed-meanwhile');
    await expect(stat(join(t.blobDir, 'plugins', hash))).rejects.toThrow();
  });

  it('lists catalog versions by number, whatever order they arrived in', async () => {
    const host = catalogHost();
    const old = await host.add('late-one', '2.0.0');
    host.served.set(old.url, 503);
    await host.add('late-one', '10.0.0');
    await host.follow();
    host.served.set(old.url, text(catalogBundle(built('late-one', '2.0.0'))));
    expect((await host.follow()).imported).toBe(1);
    const listed = (await list(ann)).find((p) => p.id === 'late-one');
    expect(listed?.versions.map((v) => v.manifest.version)).toEqual(['10.0.0', '2.0.0']);
  });

  it('would list a prerelease after its release and before older ones, as the updaters do', async () => {
    // The catalog refuses prereleases, so these numbers are written straight
    // into the library, as a catalog that took them would list them.
    const host = catalogHost();
    const numbers = new Map([
      ['1.0.0', '1.0.0'],
      ['1.1.0', '1.1.0-beta.2'],
      ['1.2.0', '1.1.0'],
      ['1.3.0', '1.1.0-beta.10'],
      ['1.4.0', 'nightly'],
    ]);
    const hashes = new Map<string, string>();
    for (const [listed, kept] of numbers)
      hashes.set(kept, (await host.add('early-one', listed)).hash);
    await host.follow();
    const { pluginVersions } = schema;
    for (const [kept, hash] of hashes)
      await t.db
        .update(pluginVersions)
        .set({
          manifest: sql`jsonb_set(${pluginVersions.manifest}, '{version}', to_jsonb(${kept}::text))`,
        })
        .where(eq(pluginVersions.hash, hash));
    const listed = (await list(ann)).find((p) => p.id === 'early-one');
    expect(listed?.versions.map((v) => v.manifest.version)).toEqual([
      '1.1.0',
      '1.1.0-beta.10',
      '1.1.0-beta.2',
      '1.0.0',
      'nightly',
    ]);
  });

  it('keeps an author’s name once the catalog stops listing the plugin', async () => {
    const host = catalogHost();
    await host.add('named-one', '1.0.0');
    await host.follow();
    host.catalog.plugins.length = 0;
    await host.follow();
    expect((await list(ann)).find((p) => p.id === 'named-one')?.owner.name).toBe('Ada Lovelace');
  });

  it('counts a hash another plugin already has, leaving that plugin alone', async () => {
    const host = catalogHost();
    const first = await host.add('first-one', '1.0.0');
    await host.follow();
    host.catalog.plugins.push({
      id: 'second-one',
      author: 'ada',
      repo: 'ada/second-one',
      versions: [
        {
          version: '1.0.0',
          hash: first.hash,
          signature: signCatalogVersion(ada.secretKey, 'second-one', first.hash),
          url: releaseUrl('ada/second-one', 'second-one', '1.0.0'),
        },
      ],
    });
    expect(await host.follow()).toMatchObject({ imported: 0, failed: 1 });
    expect((await list(ann)).find((p) => p.id === 'first-one')?.versions[0]?.hash).toBe(first.hash);
  });

  it('follows https redirects, and refuses one to http', async () => {
    const host = catalogHost();
    const { url } = await host.add('moved-one', '1.0.0');
    const bundle = host.served.get(url) as Uint8Array;
    const hops: CatalogFetch = async (at, init) => {
      if (at === url) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://objects.example/b' },
        });
      }
      if (at === 'https://objects.example/b') return new Response(new Uint8Array(bundle));
      return host.fetch(at, init);
    };
    expect(
      await followCatalog(t.db, filePluginStore(t.blobDir), { url: CATALOG_URL, fetch: hops }),
    ).toMatchObject({ imported: 1 });
    const plain: CatalogFetch = async (at, init) =>
      at === CATALOG_URL
        ? new Response(null, {
            status: 301,
            headers: { location: 'http://catalog.example/c.json' },
          })
        : host.fetch(at, init);
    await expect(
      followCatalog(t.db, filePluginStore(t.blobDir), { url: CATALOG_URL, fetch: plain }),
    ).rejects.toThrow(/https/);
  });

  it('says which library plugins are the catalog’s, who signed each version, what it pulled, and its conflicts', async () => {
    expect((await upload(ann, built('mine-first', '1.0.0'))).status).toBe(201);
    const host = catalogHost();
    const kept = await host.add('info-one', '1.0.0');
    await host.add('mine-first', '2.0.0');
    const gone = await host.add('info-one', '1.1.0');
    host.catalog.removed.versions.push({ id: 'info-one', hash: gone.hash, reason: 'Broken.' });
    // A plugin whose only version is pulled: named in removed only.
    const sole = await host.add('sole-one', '1.0.0');
    await host.follow();
    host.catalog.plugins = host.catalog.plugins.filter((p) => p.id !== 'sole-one');
    host.catalog.removed.versions.push({ id: 'sole-one', hash: sole.hash, reason: 'Pulled.' });
    await host.follow();
    const read = (person: Person) =>
      createApiClient({ fetch: person.browser.fetch }).call(pluginRoutes.catalogInfo, {});
    const info = await read(ann);
    expect(info.following).toBe(false);
    expect(info.fetchedAt).not.toBeNull();
    expect(info.plugins.find((p) => p.id === 'info-one')).toEqual({
      id: 'info-one',
      author: { login: 'ada', name: 'Ada Lovelace' },
      repo: 'ada/info-one',
      versions: [{ hash: kept.hash, signedBy: { login: 'ada', name: 'Ada Lovelace' } }],
    });
    expect(info.plugins.map((p) => p.id)).not.toContain('mine-first');
    expect(info.pulled).toEqual(
      expect.arrayContaining([
        { id: 'info-one', hash: gone.hash, reason: 'Broken.' },
        { id: 'sole-one', hash: sole.hash, reason: 'Pulled.' },
      ]),
    );
    // A member's plugin may be Only me: only administrators see conflicts.
    expect(info.conflicts).toEqual([]);
    expect((await read(admin)).conflicts).toEqual(['mine-first']);

    // Once the catalog lists it no more, it is still the catalog's here, as its author left it.
    host.catalog.plugins = host.catalog.plugins.filter((p) => p.id !== 'info-one');
    await host.follow();
    expect((await read(ann)).plugins.find((p) => p.id === 'info-one')?.author?.name).toBe(
      'Ada Lovelace',
    );
  });

  it('keeps each version’s own signer when the catalog hands the plugin to another author', async () => {
    const grace = makeAuthorKey();
    const host = catalogHost();
    host.catalog.authors.grace = { name: 'Grace Hopper', key: grace.key };
    const first = await host.add('handed-on', '1.0.0');
    await host.follow();
    const plugin = host.catalog.plugins.find((p) => p.id === 'handed-on');
    if (!plugin) throw new Error('not listed');
    plugin.author = 'grace';
    plugin.versions = plugin.versions.map((v) => ({
      ...v,
      signature: signCatalogVersion(grace.secretKey, 'handed-on', v.hash),
    }));
    const second = await host.add('handed-on', '2.0.0', grace);
    await host.follow();
    const info = await createApiClient({ fetch: ann.browser.fetch }).call(
      pluginRoutes.catalogInfo,
      {},
    );
    const listed = info.plugins.find((p) => p.id === 'handed-on');
    expect(listed?.author).toEqual({ login: 'grace', name: 'Grace Hopper' });
    expect(new Map(listed?.versions.map((v) => [v.hash, v.signedBy?.login]))).toEqual(
      new Map([
        [first.hash, 'ada'],
        [second.hash, 'grace'],
      ]),
    );
  });

  it('fills in a plugin’s author and repository from before migration 0053, but no signer', async () => {
    const host = catalogHost();
    const { hash } = await host.add('from-before', '1.0.0');
    await host.add('renamed-before', '1.0.0');
    await host.follow();
    await t.db
      .update(schema.plugins)
      .set({ authorLogin: null, repo: null, authorName: 'Grace Hopper' })
      .where(eq(schema.plugins.id, 'renamed-before'));
    const { plugins, pluginVersions } = schema;
    await t.db
      .update(plugins)
      .set({ authorLogin: null, repo: null })
      .where(eq(plugins.id, 'from-before'));
    await t.db
      .update(pluginVersions)
      .set({ signedByLogin: null, signedByName: null })
      .where(eq(pluginVersions.hash, hash));
    const read = () =>
      createApiClient({ fetch: ann.browser.fetch }).call(pluginRoutes.catalogInfo, {});
    // Still the catalog's, with what isn't known said so; its author's name was kept.
    expect((await read()).plugins.find((p) => p.id === 'from-before')).toEqual({
      id: 'from-before',
      author: { login: null, name: 'Ada Lovelace' },
      repo: null,
      versions: [{ hash, signedBy: null }],
    });
    const migration = await readFile(
      new URL(
        '../../../packages/server/drizzle/0053_plugin_catalog_provenance.sql',
        import.meta.url,
      ),
      'utf8',
    );
    for (const statement of migration.split('--> statement-breakpoint')) {
      if (statement.includes('UPDATE')) await t.db.execute(sql.raw(statement));
    }
    // One whose stored name is another author's than the catalog last read lists
    // keeps no login or repository: they'd be someone else's.
    expect((await read()).plugins.find((p) => p.id === 'renamed-before')?.author).toEqual({
      login: null,
      name: 'Grace Hopper',
    });
    // Its author and repository from the catalog; who signed the version stays
    // unknown, as the catalog may have handed the plugin on since.
    expect((await read()).plugins.find((p) => p.id === 'from-before')).toEqual({
      id: 'from-before',
      author: { login: 'ada', name: 'Ada Lovelace' },
      repo: 'ada/from-before',
      versions: [{ hash, signedBy: null }],
    });
  });

  it('serves a version’s README through the API, its own or its source’s', async () => {
    const host = catalogHost();
    const files = built('read-one', '1.0.0');
    files.set('source/README.md', text('# Read one\n\nIt reads.'));
    const { hash } = await host.add('read-one', '1.0.0', ada, files);
    const bare = await host.add('read-one', '1.1.0');
    const topFiles = built('read-one', '1.2.0');
    topFiles.set('README.md', text('Top.'));
    topFiles.set('source/README.md', text('Source.'));
    const top = await host.add('read-one', '1.2.0', ada, topFiles);
    await host.follow();
    const client = createApiClient({ fetch: ann.browser.fetch });
    expect(
      await client.call(pluginRoutes.versionReadme, { params: { pluginId: 'read-one', hash } }),
    ).toEqual({ readme: '# Read one\n\nIt reads.', cut: false });
    expect(
      await client.call(pluginRoutes.versionReadme, {
        params: { pluginId: 'read-one', hash: bare.hash },
      }),
    ).toEqual({ readme: null, cut: false });
    // Its own, before its source's.
    expect(
      await client.call(pluginRoutes.versionReadme, {
        params: { pluginId: 'read-one', hash: top.hash },
      }),
    ).toEqual({ readme: 'Top.', cut: false });
  });

  it('refuses a catalog it can’t read, and one from anywhere but https', async () => {
    const broken: CatalogFetch = async () => new Response('{"format": 2}');
    await expect(
      followCatalog(t.db, filePluginStore(t.blobDir), { url: CATALOG_URL, fetch: broken }),
    ).rejects.toThrow('It isn’t a catalog this server reads.');
    await expect(
      followCatalog(t.db, filePluginStore(t.blobDir), {
        url: 'http://catalog.example/catalog.json',
        fetch: broken,
      }),
    ).rejects.toThrow(/https/);
  });
});
