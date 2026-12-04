import { pluginHash } from '@wikistow/plugin-sdk/files';
import { MANIFEST_FILE, PLUGIN_API } from '@wikistow/plugin-sdk/manifest';
import { describe, expect, it } from 'vite-plus/test';
import {
  authorKeyOf,
  buildCatalog,
  catalogReview,
  catalogBundle,
  CatalogFilesError,
  checkCatalogFiles,
  downloadCapped,
  makeAuthorKey,
  MAX_REDIRECTS,
  MAX_BUNDLE_BYTES,
  readCatalogBundle,
  releaseUrl,
  signCatalogVersion,
  verifyCatalogVersion,
  Catalog,
  type CatalogFetch,
  type CatalogSources,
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
  const result = buildCatalog(repo(files));
  expect(result.problems).toEqual([]);
  if (!result.catalog) throw new Error('not built');
  return result;
};
const catalogOf = (files: Record<string, unknown>): Catalog => built(files).catalog;
const sourcesOf = (files: Record<string, unknown>): CatalogSources => built(files).sources;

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

const wordCount = (versions: unknown[], more: Record<string, unknown> = {}) => ({
  id: 'word-count',
  author: 'ada',
  repo: 'ada/word-count',
  versions,
  ...more,
});

describe('buildCatalog', () => {
  it('builds catalog.json: authors by login, plugins by ID, versions newest first with their release URLs', () => {
    const catalog = catalogOf({
      'README.md': '# The catalog',
      '.github/workflows/check.yml': 'on: pull_request',
      'authors/bob.json': { name: 'Bob', key: bob.key },
      'authors/ada.json': { name: 'Ada', key: ada.key },
      'plugins/word-count.json': wordCount(
        [version(ada, 'word-count', '1.2.0', HASH_A), version(ada, 'word-count', '1.10.0', HASH_B)],
        { repo: 'ada/wikistow-word-count' },
      ),
      'plugins/tables.json': {
        id: 'tables',
        author: 'bob',
        repo: 'bob/tables',
        versions: [version(bob, 'tables', '0.1.0', 'c'.repeat(64))],
      },
    });
    expect(Object.keys(catalog.authors)).toEqual(['ada', 'bob']);
    expect(catalog.authors.ada).toEqual({ name: 'Ada', key: ada.key });
    expect(catalog.plugins.map((plugin) => plugin.id)).toEqual(['tables', 'word-count']);
    expect(catalog.plugins[1]?.versions.map((v) => [v.version, v.url])).toEqual([
      ['1.10.0', releaseUrl('ada/wikistow-word-count', 'word-count', '1.10.0')],
      [
        '1.2.0',
        'https://github.com/ada/wikistow-word-count/releases/download/1.2.0/word-count-1.2.0.json',
      ],
    ]);
  });

  it('lists only releases: a prerelease suffix is refused in a plugin’s file and in catalog.json', () => {
    // So neither the catalog's order nor a server library's meets one.
    const beta = { ...version(ada, 'word-count', '1.1.0', HASH_B), version: '1.1.0-beta.1' };
    const author = { 'authors/ada.json': { name: 'Ada', key: ada.key } };
    const first = version(ada, 'word-count', '1.0.0', HASH_A);
    const result = buildCatalog(
      repo({ ...author, 'plugins/word-count.json': wordCount([first, beta]) }),
    );
    expect(result.problems).toEqual([
      expect.stringMatching(/^plugins\/word-count\.json isn’t valid: versions\.1\.version: /),
    ]);
    const catalog = catalogOf({ ...author, 'plugins/word-count.json': wordCount([first]) });
    const [plugin] = catalog.plugins;
    const listed = plugin?.versions[0];
    if (!plugin || !listed) throw new Error('not built');
    const withBeta = { ...plugin, versions: [{ ...listed, version: '1.1.0-beta.1' }, listed] };
    expect(Catalog.safeParse({ ...catalog, plugins: [withBeta] }).success).toBe(false);
  });

  it('reports every problem, naming its file, and builds nothing', () => {
    const result = buildCatalog(
      repo({
        'authors/ada.json': { name: 'Ada', key: ada.key },
        'authors/ADA.json': { name: 'Ada again', key: bob.key },
        'authors/bob.json': '{',
        'authors/carl.json': `{"name": "Carl", "name": "Karl", "key": "${bob.key}"}`,
        'authors/notes.txt': 'hello',
        'plugins/word-count.json': wordCount([
          version(ada, 'word-count', '1.0.0', HASH_A),
          version(bob, 'word-count', '1.0.0', HASH_B),
        ]),
        'plugins/tables.json': {
          id: 'tables',
          author: 'carol',
          repo: 'carol/tables',
          versions: [version(ada, 'tables', '1.0.0', 'e'.repeat(64))],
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
    expect(result.catalog).toBeNull();
    expect(result.sources).toBeNull();
    expect(result.problems).toEqual([
      'authors/ADA.json: the file name must be the author’s GitHub login, in lowercase.',
      'authors/bob.json isn’t JSON.',
      'authors/carl.json names a member twice.',
      'authors/notes.txt: only <name>.json files belong in authors/.',
      expect.stringMatching(/^plugins\/beta\.json isn’t valid: versions\.0\.version: /),
      'plugins/misnamed.json: its id is other; the file must be plugins/other.json.',
      'plugins/tables.json: no authors/carol.json names its author.',
      'plugins/word-count.json, version 1.0.0: the version is listed twice.',
      'plugins/word-count.json, version 1.0.0: the signature isn’t ada’s over this hash.',
    ]);
  });

  it('takes an author with a login an object already has, such as constructor', () => {
    const { problems } = buildCatalog(
      repo({
        'plugins/word-count.json': wordCount([version(ada, 'word-count', '1.0.0', HASH_A)], {
          author: 'constructor',
        }),
      }),
    );
    expect(problems).toEqual([
      'plugins/word-count.json: no authors/constructor.json names its author.',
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

  it('leaves out what removed.json pulled, keeping the reasons and the sources', () => {
    const removed = {
      plugins: [{ id: 'gone', reason: 'It sent pages elsewhere.' }],
      versions: [{ id: 'word-count', hash: HASH_B, reason: 'It broke tables.' }],
    };
    const { catalog, sources } = built({
      'authors/ada.json': { name: 'Ada', key: ada.key },
      'plugins/word-count.json': wordCount([
        version(ada, 'word-count', '1.0.0', HASH_A),
        version(ada, 'word-count', '1.1.0', HASH_B),
      ]),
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
    expect([...sources.plugins.keys()].sort()).toEqual(['gone', 'word-count']);
  });

  it('refuses a removal naming another plugin’s version', () => {
    const { problems } = buildCatalog(
      repo({
        'authors/ada.json': { name: 'Ada', key: ada.key },
        'plugins/word-count.json': wordCount([version(ada, 'word-count', '1.0.0', HASH_A)]),
        'removed.json': {
          plugins: [],
          versions: [{ id: 'tables', hash: HASH_A, reason: 'Wrong one.' }],
        },
      }),
    );
    expect(problems).toEqual([
      `removed.json: ${HASH_A} is a version of word-count, not of tables.`,
    ]);
  });
});

describe('catalogReview', () => {
  const base = {
    'authors/ada.json': { name: 'Ada', key: ada.key },
    'plugins/word-count.json': wordCount([version(ada, 'word-count', '1.0.0', HASH_A)]),
  };
  const before = sourcesOf(base);
  const withVersions = (...versions: unknown[]) => ({
    ...base,
    'plugins/word-count.json': wordCount(versions),
  });

  it('needs no person for a new version of a listed plugin, and checks only it', () => {
    const after = sourcesOf(
      withVersions(
        version(ada, 'word-count', '1.0.0', HASH_A),
        version(ada, 'word-count', '1.1.0', HASH_B),
      ),
    );
    expect(catalogReview(before, after)).toEqual({
      review: [],
      check: [
        {
          id: 'word-count',
          version: '1.1.0',
          hash: HASH_B,
          url: releaseUrl('ada/word-count', 'word-count', '1.1.0'),
        },
      ],
    });
  });

  it('needs a person for a new author or plugin, and checks its versions', () => {
    const { review, check } = catalogReview(null, before);
    expect(review).toEqual(['A new author, ada.', 'A new plugin, word-count.']);
    expect(check.map(({ hash }) => hash)).toEqual([HASH_A]);
  });

  it('needs a person when a listed version’s number changes, and checks it again', () => {
    const after = sourcesOf(withVersions(version(ada, 'word-count', '2.0.0', HASH_A)));
    expect(catalogReview(before, after)).toEqual({
      review: ['word-count’s version 1.0.0 becomes 2.0.0.'],
      check: [
        {
          id: 'word-count',
          version: '2.0.0',
          hash: HASH_A,
          url: releaseUrl('ada/word-count', 'word-count', '2.0.0'),
        },
      ],
    });
  });

  it('needs a person for a key, name, author or repository change, a lost version, or a removal', () => {
    const rekeyed = sourcesOf({
      'authors/ada.json': { name: 'Ada L.', key: bob.key },
      'plugins/word-count.json': wordCount([version(bob, 'word-count', '1.0.0', HASH_A)]),
    });
    expect(catalogReview(before, rekeyed)).toEqual({
      review: [
        'ada’s key changes.',
        'ada’s name changes.',
        'word-count 1.0.0’s signature changes.',
      ],
      check: [],
    });

    const handedOver = sourcesOf({
      ...base,
      'authors/bob.json': { name: 'Bob', key: bob.key },
      'plugins/word-count.json': wordCount([version(bob, 'word-count', '1.0.0', HASH_A)], {
        author: 'bob',
      }),
    });
    expect(catalogReview(before, handedOver).review).toEqual([
      'A new author, bob.',
      'word-count’s author changes.',
      'word-count 1.0.0’s signature changes.',
    ]);

    const moved = sourcesOf({
      ...base,
      'plugins/word-count.json': wordCount([version(ada, 'word-count', '1.0.0', HASH_A)], {
        repo: 'ada/elsewhere',
      }),
    });
    expect(catalogReview(before, moved)).toEqual({
      review: ['word-count’s repository changes.'],
      check: [
        {
          id: 'word-count',
          version: '1.0.0',
          hash: HASH_A,
          url: releaseUrl('ada/elsewhere', 'word-count', '1.0.0'),
        },
      ],
    });

    const replaced = sourcesOf(withVersions(version(ada, 'word-count', '1.0.1', HASH_B)));
    expect(catalogReview(before, replaced).review).toEqual(['word-count loses a version.']);

    const pulled = sourcesOf({
      ...base,
      'removed.json': { plugins: [{ id: 'word-count', reason: 'Malware.' }], versions: [] },
    });
    expect(catalogReview(before, pulled).review).toEqual(['removed.json changes.']);

    const gone = sourcesOf({ 'authors/ada.json': base['authors/ada.json'] });
    expect(catalogReview(before, gone).review).toEqual(['word-count leaves the catalog.']);
  });

  it('sees changes to a pulled plugin, which the built catalog leaves out', () => {
    const removed = { plugins: [{ id: 'word-count', reason: 'Malware.' }], versions: [] };
    const pulled = sourcesOf({ ...base, 'removed.json': removed });
    const changed = sourcesOf({
      ...base,
      'removed.json': removed,
      'plugins/word-count.json': wordCount(
        [version(ada, 'word-count', '1.0.0', HASH_A), version(ada, 'word-count', '1.1.0', HASH_B)],
        { repo: 'ada/elsewhere' },
      ),
    });
    // Nothing to download while it stays pulled; it is checked once it isn't.
    expect(catalogReview(pulled, changed)).toEqual({
      review: [
        'word-count’s repository changes.',
        'word-count, which isn’t listed, gains a version.',
      ],
      check: [],
    });
  });

  it('checks a version again when it is no longer pulled', () => {
    const versions = {
      plugins: [],
      versions: [{ id: 'word-count', hash: HASH_A, reason: 'Bad.' }],
    };
    const whole = { plugins: [{ id: 'word-count', reason: 'Bad.' }], versions: [] };
    for (const removed of [versions, whole]) {
      const pulled = sourcesOf({ ...base, 'removed.json': removed });
      expect(catalogReview(pulled, before)).toEqual({
        review: ['word-count is listed again.', 'removed.json changes.'],
        check: [
          {
            id: 'word-count',
            version: '1.0.0',
            hash: HASH_A,
            url: releaseUrl('ada/word-count', 'word-count', '1.0.0'),
          },
        ],
      });
      expect(catalogReview(before, pulled).check).toEqual([]);
    }
  });

  it('needs a person when a listed version’s signature changes', () => {
    // Ed25519 signers may pick any nonce, so one key has many valid
    // signatures over one version. Make a second one with a random nonce.
    const seed = new Uint8Array(32).fill(5);
    const pair = sodium.crypto_sign_seed_keypair(seed);
    const message = canonical('plugin-catalog-version/v1', ['word-count', HASH_A]);
    const expanded = sodium.crypto_hash_sha512(seed);
    const a = expanded.slice(0, 32);
    a[0] = (a[0] ?? 0) & 248;
    a[31] = ((a[31] ?? 0) & 127) | 64;
    const r = sodium.crypto_core_ed25519_scalar_random();
    const R = sodium.crypto_scalarmult_ed25519_base_noclamp(r);
    const k = sodium.crypto_core_ed25519_scalar_reduce(
      sodium.crypto_hash_sha512(new Uint8Array([...R, ...pair.publicKey, ...message])),
    );
    const S = sodium.crypto_core_ed25519_scalar_add(r, sodium.crypto_core_ed25519_scalar_mul(k, a));
    const key = toBase64(pair.publicKey);
    const first = signCatalogVersion(toBase64(pair.privateKey), 'word-count', HASH_A);
    const second = toBase64(new Uint8Array([...R, ...S]));
    expect(second).not.toBe(first);
    expect(verifyCatalogVersion(key, 'word-count', HASH_A, second)).toBe(true);
    const files = (signature: string) => ({
      'authors/ada.json': { name: 'Ada', key },
      'plugins/word-count.json': wordCount([{ version: '1.0.0', hash: HASH_A, signature }]),
    });
    expect(catalogReview(sourcesOf(files(first)), sourcesOf(files(second)))).toEqual({
      review: ['word-count 1.0.0’s signature changes.'],
      check: [],
    });
  });

  it('needs a person when a plugin whose every version was pulled is listed again', () => {
    const removed = { plugins: [], versions: [{ id: 'word-count', hash: HASH_A, reason: 'Bad.' }] };
    const pulled = sourcesOf({ ...base, 'removed.json': removed });
    const back = sourcesOf({
      ...withVersions(
        version(ada, 'word-count', '1.0.0', HASH_A),
        version(ada, 'word-count', '1.1.0', HASH_B),
      ),
      'removed.json': removed,
    });
    expect(catalogReview(pulled, back)).toEqual({
      review: ['word-count is listed again.'],
      check: [
        {
          id: 'word-count',
          version: '1.1.0',
          hash: HASH_B,
          url: releaseUrl('ada/word-count', 'word-count', '1.1.0'),
        },
      ],
    });
  });

  it('needs a person for a version added to a plugin that stays pulled', () => {
    const whole = { plugins: [{ id: 'word-count', reason: 'Bad.' }], versions: [] };
    const pulled = sourcesOf({ ...base, 'removed.json': whole });
    const more = sourcesOf({
      ...withVersions(
        version(ada, 'word-count', '1.0.0', HASH_A),
        version(ada, 'word-count', '1.1.0', HASH_B),
      ),
      'removed.json': whole,
    });
    expect(catalogReview(pulled, more)).toEqual({
      review: ['word-count, which isn’t listed, gains a version.'],
      check: [],
    });
  });

  it('takes only sources buildCatalog checked', () => {
    const forged: CatalogSources = {
      authors: new Map([['ada', { name: 'Ada', key: ada.key }]]),
      plugins: new Map(),
      removed: { plugins: [], versions: [] },
    };
    expect(() => catalogReview(before, forged)).toThrow('Sources buildCatalog didn’t check');
    const changed = sourcesOf(base);
    changed.plugins
      .get('word-count')
      ?.versions.push({ ...version(bob, 'word-count', '9.0.0', HASH_B) });
    expect(() => catalogReview(before, changed)).toThrow('or changed since');
  });
});

const bundleOf = (value: unknown) =>
  text(typeof value === 'string' ? value : JSON.stringify(value));

describe('a version’s files', () => {
  it('reads back the bundle a release attaches, and checks it against its entry', async () => {
    const files = pluginFiles('word-count', '1.0.0');
    files.set('__proto__', text('a file named so')).set('empty.txt', new Uint8Array(0));
    const hash = await pluginHash(files);
    const bundle = catalogBundle(files);
    expect(JSON.parse(bundle).files.map((file: { path: string }) => file.path)).toEqual([
      '__proto__',
      'empty.txt',
      'ui.js',
      MANIFEST_FILE,
    ]);
    const read = readCatalogBundle(text(bundle));
    expect(read).toEqual(files);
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

  it('holds files given directly to the library’s limits too', async () => {
    const entry = { id: 'word-count', version: '1.0.0', hash: HASH_A };
    const big = pluginFiles('word-count', '1.0.0');
    big.set('big.bin', new Uint8Array(10 * 1024 * 1024));
    await expect(checkCatalogFiles(big, entry)).rejects.toThrow('It holds over 10 MB.');
    const both = pluginFiles('word-count', '1.0.0');
    both.set('assets', text('')).set('assets/icon.svg', text('<svg/>'));
    await expect(checkCatalogFiles(both, entry)).rejects.toThrow('assets is a file and a folder.');
    const out = pluginFiles('word-count', '1.0.0').set('../ui.js', text(''));
    await expect(checkCatalogFiles(out, entry)).rejects.toThrow(/isn’t a path/);
  });

  it('refuses a bundle over the limit before parsing it', () => {
    const files = new Map([['big.bin', new Uint8Array(10 * 1024 * 1024 + 1)]]);
    expect(() => readCatalogBundle(text(catalogBundle(files)))).toThrow('It holds over 10 MB.');
    const padded = new Uint8Array(MAX_BUNDLE_BYTES + 1).fill(0x20);
    expect(() => readCatalogBundle(padded)).toThrow(
      /^It is over \d+ bytes, more than 10 MB of files can be\.$/,
    );
    // 500 files whose paths are as long as they may be, and 10 MB, each
    // rounding up in base64url, fit, with nothing to spare.
    const longest = new Map(
      Array.from({ length: 500 }, (_, i) => [
        `${String(i).padStart(3, '0')}${'x'.repeat(193)}.bin`,
        new Uint8Array(i < 499 ? 1 : 10 * 1024 * 1024 - 499),
      ]),
    );
    const written = text(catalogBundle(longest));
    expect(written.length).toBe(MAX_BUNDLE_BYTES);
    expect(readCatalogBundle(written).size).toBe(500);
    const most = new Map(
      Array.from({ length: 500 }, (_, i) => [
        `${String(i).padStart(3, '0')}${'x'.repeat(193)}.bin`,
        new Uint8Array(Math.floor((10 * 1024 * 1024) / 500)),
      ]),
    );
    expect(readCatalogBundle(text(catalogBundle(most))).size).toBe(500);
  });

  it('refuses a bundle that isn’t strict JSON of plugin files', () => {
    const one = (path: string, data = 'YQ') => ({ format: 1, files: [{ path, data }] });
    const cases: [unknown, string | RegExp][] = [
      ['not json', 'It isn’t JSON.'],
      [new Uint8Array([0xff, 0xfe]), 'It isn’t UTF-8 text.'],
      ['{"format": 1, "format": 1, "files": []}', 'It isn’t strict JSON: a member is named twice.'],
      [
        '{"format": 1.0, "files": []}',
        'It isn’t strict JSON: a number isn’t a plain safe integer.',
      ],
      [
        '{"format": 1, "files": [{"path": "a", "data": "\\ud800"}]}',
        'It isn’t strict JSON: a string holds a broken character.',
      ],
      [{ format: 2, files: [] }, /^It isn’t a plugin bundle: format: /],
      [{ ...one('a.js'), more: true }, /^It isn’t a plugin bundle: /],
      [{ format: 1, files: [] }, /^It isn’t a plugin bundle: files: /],
      [one('../a.js'), /^File 1 isn’t one a library plugin can have: files\.0\.path: /],
      [one('a.js', 'YQ=='), 'a.js’s data isn’t base64url.'],
      [one('a.js', 'YR'), /^a\.js’s data isn’t (strict )?base64url\.$/],
      [
        {
          format: 1,
          files: [
            { path: 'a.js', data: 'YQ' },
            { path: 'a.js', data: 'Yg' },
          ],
        },
        'a.js is in it twice.',
      ],
      [
        {
          format: 1,
          files: [
            { path: 'a', data: '' },
            { path: 'a/b', data: '' },
          ],
        },
        'a is a file and a folder.',
      ],
      [
        { format: 1, files: Array.from({ length: 501 }, (_, i) => ({ path: `f${i}`, data: '' })) },
        /^It isn’t a plugin bundle: files: /,
      ],
    ];
    for (const [input, message] of cases) {
      const bytes = input instanceof Uint8Array ? input : bundleOf(input);
      expect(() => readCatalogBundle(bytes), String(message)).toThrow(message);
    }
  });
});

describe('downloadCapped', () => {
  const moved = (location: string, status = 302) =>
    new Response(null, { status, headers: { location } });
  /** A fetch answering each URL from `routes`, and the URLs it was asked. */
  const host = (routes: Record<string, () => Response>) => {
    const asked: string[] = [];
    const fetch: CatalogFetch = async (url, init) => {
      asked.push(url);
      expect(init.redirect).toBe('manual');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      const route = routes[url];
      return route ? route() : new Response('Not Found', { status: 404 });
    };
    return { asked, fetch };
  };
  const limits = { max: 16, ms: 5_000 };

  it('follows https redirects, relative ones too, up to the cap', async () => {
    const routes: Record<string, () => Response> = {
      'https://a.example/x': () => moved('/y', 301),
      'https://a.example/y': () => moved('https://b.example/z', 307),
      'https://b.example/z': () => new Response('bundle'),
    };
    const { asked, fetch } = host(routes);
    expect(
      new TextDecoder().decode(await downloadCapped(fetch, 'https://a.example/x', limits)),
    ).toBe('bundle');
    expect(asked).toEqual(['https://a.example/x', 'https://a.example/y', 'https://b.example/z']);

    const chain: Record<string, () => Response> = {};
    for (let n = 0; n < MAX_REDIRECTS; n += 1) {
      chain[`https://a.example/${n}`] = () => moved(`https://a.example/${n + 1}`);
    }
    chain[`https://a.example/${MAX_REDIRECTS}`] = () => new Response('end');
    const five = host(chain);
    expect((await downloadCapped(five.fetch, 'https://a.example/0', limits)).length).toBe(3);
    expect(five.asked).toHaveLength(MAX_REDIRECTS + 1);
  });

  it('refuses a redirect past the cap, and one to anything but https', async () => {
    {
      const chain: Record<string, () => Response> = {};
      for (let n = 0; n <= MAX_REDIRECTS; n += 1) {
        chain[`https://a.example/${n}`] = () => moved(`https://a.example/${n + 1}`);
      }
      chain[`https://a.example/${MAX_REDIRECTS + 1}`] = () => new Response('end');
      const { asked, fetch } = host(chain);
      await expect(downloadCapped(fetch, 'https://a.example/0', limits)).rejects.toThrow(
        new CatalogFilesError('It redirects too many times.'),
      );
      // The sixth redirect is refused; where it leads is never asked.
      expect(asked).toHaveLength(MAX_REDIRECTS + 1);
    }
    for (const to of ['http://b.example/x', 'file:///etc/passwd', 'data:,bundle']) {
      const { asked, fetch } = host({ 'https://a.example/x': () => moved(to) });
      await expect(downloadCapped(fetch, 'https://a.example/x', limits), to).rejects.toThrow(
        new CatalogFilesError('It isn’t at an https address.'),
      );
      expect(asked).toEqual(['https://a.example/x']);
    }
    const plain = host({});
    await expect(downloadCapped(plain.fetch, 'http://a.example/x', limits)).rejects.toThrow(
      'It isn’t at an https address.',
    );
    expect(plain.asked).toEqual([]);
  });

  it('refuses an answer that isn’t a success, and one over its size', async () => {
    const { fetch } = host({
      'https://a.example/gone': () => new Response('Gone', { status: 410 }),
      'https://a.example/nowhere': () => new Response(null, { status: 302 }),
      'https://a.example/exact': () => new Response('x'.repeat(16)),
      'https://a.example/big': () => new Response('x'.repeat(17)),
    });
    await expect(downloadCapped(fetch, 'https://a.example/gone', limits)).rejects.toThrow(
      new CatalogFilesError('Downloading it answered 410.'),
    );
    // A redirect without a location leads nowhere.
    await expect(downloadCapped(fetch, 'https://a.example/nowhere', limits)).rejects.toThrow(
      'Downloading it answered 302.',
    );
    expect((await downloadCapped(fetch, 'https://a.example/exact', limits)).length).toBe(16);
    await expect(downloadCapped(fetch, 'https://a.example/big', limits)).rejects.toThrow(
      new CatalogFilesError('It is over 16 bytes.'),
    );
  });

  it('gives up when its time runs out, across every hop', async () => {
    const hung: CatalogFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    await expect(downloadCapped(hung, 'https://a.example/x', { max: 1, ms: 20 })).rejects.toThrow(
      /timed? ?out|aborted/i,
    );
    // Each hop is quick, but together they outlast the one deadline.
    const signals = new Set<AbortSignal | null | undefined>();
    const slow: CatalogFetch = async (url, init) => {
      signals.add(init.signal);
      await new Promise((resolve) => setTimeout(resolve, 30));
      init.signal?.throwIfAborted();
      const n = Number(url.split('/').pop());
      return moved(`https://a.example/${n + 1}`);
    };
    await expect(downloadCapped(slow, 'https://a.example/0', { max: 1, ms: 50 })).rejects.toThrow(
      /timed? ?out|aborted/i,
    );
    expect(signals.size).toBe(1);
  });
});
