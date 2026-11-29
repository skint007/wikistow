import { pluginHash } from '@wikistow/plugin-sdk/files';
import { MANIFEST_FILE, PLUGIN_API } from '@wikistow/plugin-sdk/manifest';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vite-plus/test';
import {
  authorKeyOf,
  buildCatalog,
  catalogReview,
  catalogZip,
  checkCatalogFiles,
  makeAuthorKey,
  readCatalogZip,
  releaseUrl,
  signCatalogVersion,
  verifyCatalogVersion,
  type Catalog,
} from '../src/plugin-catalog.ts';
import { canonical, toBase64 } from '../src/encoding.ts';
import { sodium } from '../src/sodium.ts';

const text = (value: string) => new TextEncoder().encode(value);
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** A built plugin's files, `ui.js` and its manifest. */
const pluginFiles = (id: string, version: string, ui = 'export default {};') =>
  new Map([
    [
      MANIFEST_FILE,
      text(
        JSON.stringify({
          id,
          name: 'Word count',
          version,
          api: PLUGIN_API,
          ui: 'ui.js',
          access: 'read',
        }),
      ),
    ],
    ['ui.js', text(ui)],
  ]);

const ada = makeAuthorKey();
const bob = makeAuthorKey();
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

const version = (key: { secretKey: string }, id: string, number: string, hash: string) => ({
  version: number,
  hash,
  signature: signCatalogVersion(key.secretKey, id, hash),
});

/** A catalog repository's files, as JSON text by path. */
const repo = (files: Record<string, unknown>) =>
  new Map(
    Object.entries(files).map(([path, value]) => [
      path,
      typeof value === 'string' ? value : JSON.stringify(value),
    ]),
  );

const built = (files: Record<string, unknown>) => {
  const { catalog, problems } = buildCatalog(repo(files));
  expect(problems).toEqual([]);
  return catalog as Catalog;
};

describe('author keys and signatures', () => {
  it('signs a version as wikistow/plugin-catalog-version/v1 over the ID and hash', () => {
    const seed = new Uint8Array(32).fill(7);
    const pair = sodium.crypto_sign_seed_keypair(seed);
    const secretKey = toBase64(pair.privateKey);
    const message = canonical('plugin-catalog-version/v1', ['word-count', HASH_A]);
    // The domain, then each field, as protocol section 3.3 encodes them.
    expect(hex(message)).toBe(
      '0100000022' +
        hex(text('wikistow/plugin-catalog-version/v1')) +
        '010000000a' +
        hex(text('word-count')) +
        '0100000040' +
        hex(text(HASH_A)),
    );
    const signature = signCatalogVersion(secretKey, 'word-count', HASH_A);
    expect(signature).toBe(toBase64(sodium.crypto_sign_detached(message, pair.privateKey)));
    expect(authorKeyOf(secretKey)).toBe(toBase64(pair.publicKey));
    expect(verifyCatalogVersion(toBase64(pair.publicKey), 'word-count', HASH_A, signature)).toBe(
      true,
    );
  });

  it('refuses a signature over another plugin or hash, by another key, or malformed', () => {
    const signature = signCatalogVersion(ada.secretKey, 'word-count', HASH_A);
    expect(verifyCatalogVersion(ada.key, 'word-count', HASH_A, signature)).toBe(true);
    expect(verifyCatalogVersion(ada.key, 'word-counts', HASH_A, signature)).toBe(false);
    expect(verifyCatalogVersion(ada.key, 'word-count', HASH_B, signature)).toBe(false);
    expect(verifyCatalogVersion(bob.key, 'word-count', HASH_A, signature)).toBe(false);
    expect(verifyCatalogVersion(ada.key, 'word-count', HASH_A, 'not base64!')).toBe(false);
    expect(verifyCatalogVersion('short', 'word-count', HASH_A, signature)).toBe(false);
  });

  it('knows a whole secret key from one whose public half was changed', () => {
    expect(authorKeyOf(ada.secretKey)).toBe(ada.key);
    const bytes = sodium.from_base64(ada.secretKey, sodium.base64_variants.URLSAFE_NO_PADDING);
    bytes[40] = (bytes[40] ?? 0) ^ 1;
    expect(authorKeyOf(toBase64(bytes))).toBeNull();
    expect(authorKeyOf(ada.key)).toBeNull();
  });
});

describe('buildCatalog', () => {
  it('builds catalog.json: authors by login, plugins by ID, versions newest first with their release URLs', () => {
    const catalog = built({
      'README.md': '# The catalog',
      '.github/workflows/check.yml': 'on: pull_request',
      'authors/ada.json': { name: 'Ada', key: ada.key },
      'plugins/word-count.json': {
        id: 'word-count',
        author: 'ada',
        repo: 'ada/wikistow-word-count',
        versions: [
          version(ada, 'word-count', '1.2.0', HASH_A),
          version(ada, 'word-count', '1.10.0', HASH_B),
        ],
      },
    });
    expect(catalog.authors).toEqual({ ada: { name: 'Ada', key: ada.key } });
    expect(catalog.plugins.map((plugin) => plugin.id)).toEqual(['word-count']);
    expect(catalog.plugins[0]?.versions.map((v) => [v.version, v.url])).toEqual([
      ['1.10.0', releaseUrl('ada/wikistow-word-count', 'word-count', '1.10.0')],
      [
        '1.2.0',
        'https://github.com/ada/wikistow-word-count/releases/download/1.2.0/word-count-1.2.0.zip',
      ],
    ]);
  });

  it('reports every problem, naming its file, and builds nothing', () => {
    const { catalog, problems } = buildCatalog(
      repo({
        'authors/ada.json': { name: 'Ada', key: ada.key },
        'authors/ADA.json': { name: 'Ada again', key: bob.key },
        'authors/bob.json': '{',
        'authors/notes.txt': 'hello',
        'plugins/word-count.json': {
          id: 'word-count',
          author: 'ada',
          repo: 'ada/word-count',
          versions: [
            version(ada, 'word-count', '1.0.0', HASH_A),
            version(bob, 'word-count', '1.0.0', HASH_B),
          ],
        },
        'plugins/tables.json': {
          id: 'tables',
          author: 'carol',
          repo: 'carol/tables',
          versions: [version(ada, 'tables', '1.0.0', HASH_B)],
        },
        'plugins/misnamed.json': {
          id: 'other',
          author: 'ada',
          repo: 'ada/other',
          versions: [version(ada, 'other', '1.0.0', 'c'.repeat(64))],
        },
        'plugins/beta.json': {
          id: 'beta',
          author: 'ada',
          repo: 'ada/beta',
          versions: [{ ...version(ada, 'beta', '1.0.0', 'd'.repeat(64)), version: '1.0.0-beta.1' }],
        },
      }),
    );
    expect(catalog).toBeNull();
    expect(problems).toEqual([
      'authors/ADA.json: the file name must be the author’s GitHub login, in lowercase.',
      'authors/bob.json isn’t JSON.',
      'authors/notes.txt: only <name>.json files belong in authors/.',
      expect.stringMatching(/^plugins\/beta\.json isn’t valid: versions\.0\.version: /),
      'plugins/misnamed.json: its id is other; the file must be plugins/other.json.',
      'plugins/tables.json: no authors/carol.json names its author.',
      'plugins/word-count.json, version 1.0.0: the version is listed twice.',
      'plugins/word-count.json, version 1.0.0: the signature isn’t ada’s over this hash.',
    ]);
  });

  it('refuses the same hash in two plugins', () => {
    const { problems } = buildCatalog(
      repo({
        'authors/ada.json': { name: 'Ada', key: ada.key },
        'plugins/one.json': {
          id: 'one',
          author: 'ada',
          repo: 'ada/one',
          versions: [version(ada, 'one', '1.0.0', HASH_A)],
        },
        'plugins/two.json': {
          id: 'two',
          author: 'ada',
          repo: 'ada/two',
          versions: [version(ada, 'two', '1.0.0', HASH_A)],
        },
      }),
    );
    expect(problems).toEqual([
      'plugins/two.json, version 1.0.0: plugins/one.json, version 1.0.0 has the same hash.',
    ]);
  });

  it('leaves out what removed.json pulled, keeping the reasons', () => {
    const removed = {
      plugins: [{ id: 'gone', reason: 'It sent pages elsewhere.' }],
      versions: [{ id: 'word-count', hash: HASH_B, reason: 'It broke tables.' }],
    };
    const catalog = built({
      'authors/ada.json': { name: 'Ada', key: ada.key },
      'plugins/word-count.json': {
        id: 'word-count',
        author: 'ada',
        repo: 'ada/word-count',
        versions: [
          version(ada, 'word-count', '1.0.0', HASH_A),
          version(ada, 'word-count', '1.1.0', HASH_B),
        ],
      },
      'plugins/gone.json': {
        id: 'gone',
        author: 'ada',
        repo: 'ada/gone',
        versions: [version(ada, 'gone', '1.0.0', 'c'.repeat(64))],
      },
      'removed.json': removed,
    });
    expect(catalog.plugins.map((p) => [p.id, p.versions.map((v) => v.version)])).toEqual([
      ['word-count', ['1.0.0']],
    ]);
    expect(catalog.removed).toEqual(removed);
  });
});

describe('catalogReview', () => {
  const base = {
    'authors/ada.json': { name: 'Ada', key: ada.key },
    'plugins/word-count.json': {
      id: 'word-count',
      author: 'ada',
      repo: 'ada/word-count',
      versions: [version(ada, 'word-count', '1.0.0', HASH_A)],
    },
  };
  const before = built(base);

  it('needs no person for a new version of an accepted plugin', () => {
    const after = built({
      ...base,
      'plugins/word-count.json': {
        ...base['plugins/word-count.json'],
        versions: [
          version(ada, 'word-count', '1.0.0', HASH_A),
          version(ada, 'word-count', '1.1.0', HASH_B),
        ],
      },
    });
    expect(catalogReview(before, after)).toEqual({
      review: [],
      added: [
        {
          id: 'word-count',
          version: '1.1.0',
          hash: HASH_B,
          url: releaseUrl('ada/word-count', 'word-count', '1.1.0'),
        },
      ],
    });
  });

  it('needs a person for a new author or plugin, and lists its versions to check', () => {
    const { review, added } = catalogReview(null, before);
    expect(review).toEqual(['A new author, ada.', 'A new plugin, word-count.']);
    expect(added.map(({ hash }) => hash)).toEqual([HASH_A]);
  });

  it('needs a person for a key, name, author or repository change, a lost version, or a removal', () => {
    const rekeyed = built({
      'authors/ada.json': { name: 'Ada', key: bob.key },
      'plugins/word-count.json': {
        ...base['plugins/word-count.json'],
        versions: [version(bob, 'word-count', '1.0.0', HASH_A)],
      },
    });
    expect(catalogReview(before, rekeyed)).toEqual({ review: ['ada’s key changes.'], added: [] });

    const renamed = built({ ...base, 'authors/ada.json': { name: 'Ada L.', key: ada.key } });
    expect(catalogReview(before, renamed).review).toEqual(['ada’s name changes.']);

    const moved = built({
      ...base,
      'plugins/word-count.json': { ...base['plugins/word-count.json'], repo: 'ada/elsewhere' },
    });
    expect(catalogReview(before, moved).review).toEqual(['word-count’s repository changes.']);

    const replaced = built({
      ...base,
      'plugins/word-count.json': {
        ...base['plugins/word-count.json'],
        versions: [version(ada, 'word-count', '1.0.1', HASH_B)],
      },
    });
    expect(catalogReview(before, replaced).review).toEqual(['word-count loses a version.']);

    const pulled = built({
      ...base,
      'removed.json': { plugins: [{ id: 'word-count', reason: 'Malware.' }], versions: [] },
    });
    expect(catalogReview(before, pulled).review).toEqual([
      'word-count leaves the catalog.',
      'removed.json changes.',
    ]);
  });
});

describe('a version’s files', () => {
  it('reads back the zip a release attaches, and checks it against its entry', async () => {
    const files = pluginFiles('word-count', '1.0.0');
    const hash = await pluginHash(files);
    const read = readCatalogZip(catalogZip(files));
    expect([...read.keys()].sort()).toEqual(['ui.js', MANIFEST_FILE]);
    const checked = await checkCatalogFiles(read, { id: 'word-count', version: '1.0.0', hash });
    expect(checked.hash).toBe(hash);
  });

  it('refuses files of another ID, version or hash', async () => {
    const files = pluginFiles('word-count', '1.0.0');
    const hash = await pluginHash(files);
    await expect(
      checkCatalogFiles(files, { id: 'tables', version: '1.0.0', hash }),
    ).rejects.toThrow('Its manifest’s id is word-count, not tables.');
    await expect(
      checkCatalogFiles(files, { id: 'word-count', version: '1.0.1', hash }),
    ).rejects.toThrow('Its manifest’s version is 1.0.0, not 1.0.1.');
    await expect(
      checkCatalogFiles(files, { id: 'word-count', version: '1.0.0', hash: HASH_A }),
    ).rejects.toThrow(`Its files hash to ${hash}, not ${HASH_A}.`);
    await expect(
      checkCatalogFiles(new Map([['ui.js', text('')]]), {
        id: 'word-count',
        version: '1.0.0',
        hash,
      }),
    ).rejects.toThrow(/no readable wikistow-plugin\.json/);
  });

  it('leaves out folders and refuses paths out of the folder, too many files, or too many bytes', () => {
    const zipped = zipSync({ 'public/': new Uint8Array(0), 'public/a.css': text('a{}') });
    expect([...readCatalogZip(zipped).keys()]).toEqual(['public/a.css']);
    expect(() => readCatalogZip(zipSync({ '../evil.js': text('') }))).toThrow(
      '../evil.js isn’t a path a library plugin can have.',
    );
    expect(() => readCatalogZip(zipSync({ 'a\\b.js': text('') }))).toThrow(/isn’t a path/);
    const many = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`f${i}.js`, text('')]));
    expect(() => readCatalogZip(zipSync(many))).toThrow('It holds over 500 files.');
    const big = { 'big.bin': new Uint8Array(10 * 1024 * 1024 + 1) };
    expect(() => readCatalogZip(zipSync(big))).toThrow('It holds over 10 MB.');
    expect(() => readCatalogZip(text('not a zip'))).toThrow(/The zip can’t be read/);
  });

  it('unpacks no more than an entry claims, so a zip can’t lie its way past the limit', () => {
    const zipped = zipSync({ 'big.bin': new Uint8Array(1024 * 1024) }, { level: 9 });
    // The local and central headers both say 16 bytes uncompressed.
    const view = new DataView(zipped.buffer, zipped.byteOffset, zipped.byteLength);
    for (let at = 0; at < zipped.length - 4; at += 1) {
      const signature = view.getUint32(at, true);
      if (signature === 0x04034b50) view.setUint32(at + 22, 16, true);
      if (signature === 0x02014b50) view.setUint32(at + 24, 16, true);
    }
    let read: Map<string, Uint8Array> | null = null;
    try {
      read = readCatalogZip(zipped);
    } catch {
      // Refusing it is as good.
    }
    expect(read?.get('big.bin')?.length ?? 0).toBeLessThanOrEqual(16);
  });
});
