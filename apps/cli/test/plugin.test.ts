import {
  readCatalogBundle,
  verifyCatalogVersion,
  type CatalogFetch,
} from '@wikistow/client/plugin-catalog';
import { pluginHash } from '@wikistow/plugin-sdk/files';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { run } from '../src/cli.ts';
import type { Deps } from '../src/commands/agent.ts';
import { EXIT } from '../src/exit.ts';
import { fakeIo, privateDir } from './support/fake-io.ts';

/** A built plugin's folder, with a manifest, its ui.js and a source file. */
async function builtPlugin(version = '1.0.0', id = 'word-count') {
  const dir = await mkdtemp(join(tmpdir(), 'wikistow-plugin-'));
  await mkdir(join(dir, 'source'));
  await writeFile(
    join(dir, 'wikistow-plugin.json'),
    JSON.stringify({ id, name: 'Word count', version, api: 1, ui: 'ui.js', access: 'read' }),
  );
  await writeFile(join(dir, 'ui.js'), 'export default {};');
  await writeFile(join(dir, 'source', 'ui.tsx'), 'export default {};');
  return dir;
}

/** Whether a link to `target` could be made at `path`. */
const linkMade = (target: string, path: string) =>
  symlink(target, path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (process.platform === 'win32' && error.code === 'EPERM') return false;
      throw error;
    },
  );

/** A person's CLI with its own home, and what each command printed. */
async function author() {
  const { home } = await privateDir();
  const cli = async (argv: string[], deps: Partial<Deps> = {}) => {
    const fake = fakeIo({ env: { HOME: home, APPDATA: join(home, 'AppData') } });
    const status = await run([...argv, '--json'], fake.io, deps);
    return { status, json: JSON.parse(fake.written.stdout || 'null'), stderr: fake.written.stderr };
  };
  return { home, cli };
}

describe('plugin key', () => {
  it('makes a key once, open to its owner alone, and shows it after', async () => {
    const { home, cli } = await author();
    const first = await cli(['plugin', 'key', '--name', '  Ada  ']);
    expect(first.status).toBe(EXIT.ok);
    expect(first.json).toMatchObject({ made: true, author: { name: 'Ada' } });
    const file = first.json.file;
    expect(file).toBe(
      process.platform === 'win32'
        ? join(home, 'AppData', 'wikistow', 'plugin-author-key.json')
        : join(home, '.config', 'wikistow', 'plugin-author-key.json'),
    );
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
    const again = await cli(['plugin', 'key']);
    expect(again.json).toMatchObject({ made: false, key: first.json.key });
    expect(again.json.author).toEqual({ name: 'Your name', key: first.json.key });
  });

  it('refuses a name too long, and a damaged key file', async () => {
    const { home, cli } = await author();
    expect((await cli(['plugin', 'key', '--name', 'x'.repeat(81)])).status).toBe(EXIT.usage);
    const { file } = (await cli(['plugin', 'key'])).json;
    void home;
    const kept = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify({ ...kept, key: 'A'.repeat(43) }));
    const damaged = await cli(['plugin', 'key']);
    expect(damaged.status).toBe(EXIT.locked);
    expect(damaged.json.error.message).toMatch(/damaged key/);
  });
});

describe('plugin pack and sign', () => {
  it('writes the bundle and prints its signed entry', async () => {
    const { cli } = await author();
    const { json: key } = await cli(['plugin', 'key']);
    const folder = await builtPlugin();
    const out = await mkdtemp(join(tmpdir(), 'wikistow-out-'));
    const packed = await cli(['plugin', 'pack', folder, '--out', out]);
    expect(packed.status).toBe(EXIT.ok);
    const file = join(out, 'word-count-1.0.0.json');
    expect(packed.json).toMatchObject({ id: 'word-count', file });
    const files = readCatalogBundle(new Uint8Array(await readFile(file)));
    expect([...files.keys()].sort()).toEqual(['source/ui.tsx', 'ui.js', 'wikistow-plugin.json']);
    const { entry } = packed.json;
    expect(entry).toEqual({
      version: '1.0.0',
      hash: await pluginHash(files),
      signature: expect.any(String),
    });
    expect(verifyCatalogVersion(key.key, 'word-count', entry.hash, entry.signature)).toBe(true);

    const signed = await cli(['plugin', 'sign', 'word-count', entry.hash]);
    expect(signed.json.signature).toBe(entry.signature);

    // Never over a file that is there.
    const twice = await cli(['plugin', 'pack', folder, '--out', out]);
    expect(twice.status).toBe(EXIT.usage);
    expect(twice.json.error.message).toMatch(/is there already/);
  });

  it('refuses a folder the catalog wouldn’t take', async () => {
    const { cli } = await author();
    const out = await mkdtemp(join(tmpdir(), 'wikistow-out-'));
    expect(
      (await cli(['plugin', 'pack', await builtPlugin(), '--out', out])).json.error.message,
    ).toMatch(/no plugin signing key yet/);
    await cli(['plugin', 'key']);
    const beta = await cli(['plugin', 'pack', await builtPlugin('1.0.0-beta.1'), '--out', out]);
    expect(beta.json.error.message).toMatch(/takes versions as x\.y\.z/);
    const linked = await builtPlugin();
    // Windows makes links only with a privilege tests may lack.
    if (await linkMade(join(linked, 'ui.js'), join(linked, 'link.js'))) {
      expect((await cli(['plugin', 'pack', linked, '--out', out])).json.error.message).toBe(
        'link.js is a link or special file; a plugin holds files only',
      );
    }
    const named = await builtPlugin();
    await writeFile(join(named, 'bad name.js'), '');
    expect((await cli(['plugin', 'pack', named, '--out', out])).json.error.message).toBe(
      'bad name.js isn’t a path a library plugin can have.',
    );
    const empty = await mkdtemp(join(tmpdir(), 'wikistow-empty-'));
    expect((await cli(['plugin', 'pack', empty, '--out', out])).json.error.message).toMatch(
      /no readable wikistow-plugin\.json/,
    );
  });

  it('refuses a malformed ID or hash to sign', async () => {
    const { cli } = await author();
    await cli(['plugin', 'key']);
    expect((await cli(['plugin', 'sign', 'Word', 'a'.repeat(64)])).status).toBe(EXIT.usage);
    expect((await cli(['plugin', 'sign', 'word-count', 'A'.repeat(64)])).status).toBe(EXIT.usage);
  });
});

/** A catalog repository holding `files`, by path. */
async function catalogRepo(files: Record<string, unknown>) {
  const dir = await mkdtemp(join(tmpdir(), 'wikistow-catalog-'));
  for (const [path, value] of Object.entries(files)) {
    await mkdir(join(dir, path, '..'), { recursive: true });
    const contents =
      typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(value);
    await writeFile(join(dir, path), contents);
  }
  return dir;
}

describe('plugin catalog', () => {
  /** An author with one packed version, and the catalog files listing it. */
  async function listed() {
    const person = await author();
    const { json: key } = await person.cli(['plugin', 'key', '--name', 'Ada']);
    const out = await mkdtemp(join(tmpdir(), 'wikistow-out-'));
    const packed = await person.cli(['plugin', 'pack', await builtPlugin(), '--out', out]);
    const bundle = await readFile(packed.json.file);
    const files = {
      'README.md': '# Catalog',
      'authors/ada.json': key.author,
      'plugins/word-count.json': {
        id: 'word-count',
        author: 'ada',
        repo: 'ada/word-count',
        versions: [packed.json.entry],
      },
    };
    return { ...person, key, entry: packed.json.entry, bundle, files };
  }

  it('builds catalog.json, says what needs a maintainer, and checks each new version', async () => {
    const { cli, bundle, files, entry } = await listed();
    const dir = await catalogRepo(files);
    const base = await catalogRepo({ 'README.md': '# Catalog' });
    const asked: string[] = [];
    const fetchFiles: Deps['fetchFiles'] = async (url) => {
      asked.push(url);
      return new Response(bundle);
    };
    const outFile = join(await mkdtemp(join(tmpdir(), 'wikistow-built-')), 'catalog.json');
    const result = await cli(
      ['plugin', 'catalog', dir, '--base', base, '--download', '--out', outFile],
      { fetchFiles },
    );
    expect(result.status).toBe(EXIT.ok);
    const url = 'https://github.com/ada/word-count/releases/download/1.0.0/word-count-1.0.0.json';
    expect(result.json).toEqual({
      plugins: 1,
      authors: 1,
      review: ['A new author, ada.', 'A new plugin, word-count.'],
      check: [{ id: 'word-count', version: '1.0.0', hash: entry.hash, url }],
      failures: [],
      out: outFile,
    });
    expect(asked).toEqual([url]);
    const catalog = JSON.parse(await readFile(outFile, 'utf8'));
    expect(catalog.plugins[0].versions[0]).toMatchObject({ ...entry, url });
  });

  it('needs no maintainer for a new version, and fails one whose files aren’t what was signed', async () => {
    const { cli, files, key, entry } = await listed();
    const base = await catalogRepo(files);
    const hash = 'f'.repeat(64);
    // The author's own signature, over a hash the download won't match.
    const signature = (await cli(['plugin', 'sign', 'word-count', hash])).json.signature;
    expect(verifyCatalogVersion(key.key, 'word-count', hash, signature)).toBe(true);
    const dir = await catalogRepo({
      ...files,
      'plugins/word-count.json': {
        ...files['plugins/word-count.json'],
        versions: [entry, { version: '1.1.0', hash, signature }],
      },
    });
    const other = await builtPlugin('1.1.0');
    const bundleFor = await mkdtemp(join(tmpdir(), 'wikistow-out-'));
    await cli(['plugin', 'pack', other, '--out', bundleFor]);
    const served = await readFile(join(bundleFor, 'word-count-1.1.0.json'));
    const result = await cli(['plugin', 'catalog', dir, '--base', base, '--download'], {
      fetchFiles: async () => new Response(served),
    });
    expect(result.status).toBe(EXIT.failed);
    expect(result.json.error).toMatchObject({
      review: [],
      failures: [
        {
          id: 'word-count',
          version: '1.1.0',
          problem: expect.stringMatching(/^Its files hash to [0-9a-f]{64}, not f{64}\.$/),
        },
      ],
    });
    const missing = await cli(['plugin', 'catalog', dir, '--base', base, '--download'], {
      fetchFiles: async () => new Response('Not Found', { status: 404 }),
    });
    expect(missing.json.error.failures[0].problem).toBe('Downloading it answered 404.');
  });

  it('downloads as servers do: https redirects followed, never one to http, at most five', async () => {
    const { cli, bundle, files } = await listed();
    const dir = await catalogRepo(files);
    const base = await catalogRepo({ 'README.md': '# Catalog' });
    const url = 'https://github.com/ada/word-count/releases/download/1.0.0/word-count-1.0.0.json';
    const moved = (location: string) => new Response(null, { status: 302, headers: { location } });
    /** Redirects `hops` times from the release, then answers with `last`. */
    const served = (hops: number, last = 'https://objects.example/b') => {
      const asked: { url: string; redirect: RequestInit['redirect'] }[] = [];
      const fetchFiles: CatalogFetch = async (at, init) => {
        asked.push({ url: at, redirect: init.redirect });
        const n = asked.length - 1;
        if (n < hops) return moved(n + 1 === hops ? last : `https://hop.example/${n + 1}`);
        return new Response(bundle);
      };
      return { asked, fetchFiles };
    };
    const run = (fetchFiles: CatalogFetch) =>
      cli(['plugin', 'catalog', dir, '--base', base, '--download'], { fetchFiles });

    // Five https hops, as GitHub sends release files from another host.
    const five = served(5);
    expect((await run(five.fetchFiles)).json.failures).toEqual([]);
    expect(five.asked.map((ask) => ask.url)).toEqual([
      url,
      'https://hop.example/1',
      'https://hop.example/2',
      'https://hop.example/3',
      'https://hop.example/4',
      'https://objects.example/b',
    ]);
    // Each hop is its own request, so each can be held to https.
    expect(new Set(five.asked.map((ask) => ask.redirect))).toEqual(new Set(['manual']));

    const toHttp = served(2, 'http://objects.example/b');
    const plain = await run(toHttp.fetchFiles);
    expect(plain.status).toBe(EXIT.failed);
    expect(plain.json.error.failures).toEqual([
      expect.objectContaining({ version: '1.0.0', problem: 'It isn’t at an https address.' }),
    ]);
    // Refused before it was asked.
    expect(toHttp.asked.map((ask) => ask.url)).not.toContain('http://objects.example/b');

    const six = served(6);
    const looping = await run(six.fetchFiles);
    expect(looping.status).toBe(EXIT.failed);
    expect(looping.json.error.failures).toEqual([
      expect.objectContaining({ version: '1.0.0', problem: 'It redirects too many times.' }),
    ]);
    expect(six.asked).toHaveLength(6);
  });

  it('fails with every problem named, files it won’t read included', async () => {
    const { cli, files } = await listed();
    const broken = await catalogRepo({
      ...files,
      'authors/ada.json': '{',
      'authors/notes.txt': 'not read',
      // Windows takes no line break in a name.
      ...(process.platform === 'win32' ? {} : { 'authors/odd\nname.json': '{}' }),
      'plugins/nested/x.json': '{}',
      'removed.json': new Uint8Array([0x7b, 0xff, 0x7d]),
    });
    const link = await linkMade(join(broken, 'README.md'), join(broken, 'authors', 'bob.json'));
    const result = await cli(['plugin', 'catalog', broken]);
    expect(result.status).toBe(EXIT.failed);
    expect(result.json.error.problems).toEqual([
      ...(link ? ['authors/bob.json isn’t a plain file.'] : []),
      'authors/"notes.txt": only <name>.json files belong here.',
      ...(process.platform === 'win32'
        ? []
        : ['authors/"odd\\nname.json": only <name>.json files belong here.']),
      'plugins/"nested": only <name>.json files belong here.',
      'removed.json isn’t UTF-8 text.',
      'authors/ada.json isn’t JSON.',
      'plugins/word-count.json: no authors/ada.json names its author.',
    ]);
    expect((await cli(['plugin', 'catalog', broken, '--download'])).status).toBe(EXIT.usage);
    const missing = await cli(['plugin', 'catalog', join(broken, 'nothing')]);
    expect(missing.status).toBe(EXIT.failed);
    expect(missing.json.error.problems).toEqual([
      `The catalog: ${join(broken, 'nothing')} isn’t a folder that can be read.`,
    ]);
    const ok = await cli(['plugin', 'catalog', await catalogRepo(files)]);
    expect(ok.json).toEqual({ plugins: 1, authors: 1 });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'names a folder it can’t list with the other problems',
    async () => {
      const { cli, files } = await listed();
      const base = await catalogRepo({ ...files, 'plugins/bad.json': '{' });
      await chmod(join(base, 'authors'), 0o000);
      try {
        const result = await cli(['plugin', 'catalog', await catalogRepo(files), '--base', base]);
        expect(result.status).toBe(EXIT.failed);
        expect(result.json.error.message).toBe('The base catalog has 3 problem(s)');
        expect(result.json.error.problems).toEqual([
          'authors can’t be listed.',
          'plugins/bad.json isn’t JSON.',
          'plugins/word-count.json: no authors/ada.json names its author.',
        ]);
      } finally {
        await chmod(join(base, 'authors'), 0o700);
      }
    },
  );

  it('counts every entry against the limit, whatever it is', async () => {
    const { cli } = await author();
    const dir = await catalogRepo({ 'removed.json': '{' });
    try {
      await mkdir(join(dir, 'authors'));
      // Every write settles before the folder goes, whether or not one fails.
      const writes = await Promise.allSettled(
        Array.from({ length: 20_000 }, (_, i) => writeFile(join(dir, 'authors', `x${i}.txt`), '')),
      );
      expect(writes.every(({ status }) => status === 'fulfilled')).toBe(true);
      const result = await cli(['plugin', 'catalog', dir]);
      const { problems } = result.json.error;
      expect(problems).toHaveLength(20_001);
      expect(problems.at(-1)).toBe(
        'The catalog is over its limits, 20000 files and 64 MB: the rest wasn’t read.',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('checks every new version, writing catalog.json only when all pass', async () => {
    const { cli, files, entry } = await listed();
    const base = await catalogRepo(files);
    const out = await mkdtemp(join(tmpdir(), 'wikistow-out-'));
    const later = (await cli(['plugin', 'pack', await builtPlugin('1.1.0'), '--out', out])).json;
    const last = (await cli(['plugin', 'pack', await builtPlugin('1.2.0'), '--out', out])).json;
    const dir = await catalogRepo({
      ...files,
      'plugins/word-count.json': {
        ...files['plugins/word-count.json'],
        versions: [entry, later.entry, last.entry],
      },
    });
    const served = new Map([
      [later.entry.version, null],
      [last.entry.version, await readFile(last.file)],
    ]);
    const asked: string[] = [];
    const fetchFiles: Deps['fetchFiles'] = async (url) => {
      asked.push(url);
      const body = served.get(/download\/([^/]+)\//.exec(url)?.[1] ?? '');
      return body ? new Response(body) : new Response('Unavailable', { status: 503 });
    };
    const outFile = join(out, 'catalog.json');
    const failed = await cli(
      ['plugin', 'catalog', dir, '--base', base, '--download', '--out', outFile],
      { fetchFiles },
    );
    expect(failed.status).toBe(EXIT.failed);
    // The first fails, and the next is still checked.
    expect(asked.map((url) => /download\/([^/]+)\//.exec(url)?.[1])).toEqual(['1.1.0', '1.2.0']);
    expect(failed.json.error.failures).toEqual([
      expect.objectContaining({ version: '1.1.0', problem: 'Downloading it answered 503.' }),
    ]);
    expect(failed.json.error.out).toBeUndefined();
    await expect(stat(outFile)).rejects.toThrow();
    // Once it is there, the same run passes and writes it.
    served.set(later.entry.version, await readFile(later.file));
    const passed = await cli(
      ['plugin', 'catalog', dir, '--base', base, '--download', '--out', outFile],
      { fetchFiles },
    );
    expect(passed.json).toMatchObject({ review: [], failures: [], out: outFile });
    expect((await stat(outFile)).isFile()).toBe(true);
  });
});
