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
import { eq } from 'drizzle-orm';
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
  return { catalog, served, asked, add, follow };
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
    await host.add('forged', '1.0.0', mallory);
    await expect(host.follow()).rejects.toThrow(CatalogUnreadable);
    expect((await list(ann)).map((p) => p.id)).not.toContain('forged');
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
