import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { run } from '../src/cli.ts';
import { EXIT } from '../src/exit.ts';
import {
  binaryName,
  CHECK_MS,
  checksumOf,
  due,
  MARKER,
  scriptInstall,
  manual,
  replace,
  selfUpdate,
  type UpdateDeps,
} from '../src/update.ts';
import { fakeIo } from './support/fake-io.ts';

const NAME = 'wikistow-linux-x64';
const sha = (bytes: string) => createHash('sha256').update(bytes).digest('hex');

type Release = { tag_name: string; prerelease?: boolean; draft?: boolean };

/** A folder as install.sh leaves it: the binary, and the marker unless `marker` is false. */
async function installed({ marker = true, name = 'wikistow' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'wikistow-update-'));
  const binary = join(dir, name);
  writeFileSync(binary, 'old binary', { mode: 0o755 });
  if (marker) writeFileSync(join(dir, MARKER), '');
  return { dir, binary };
}

/** GitHub, holding `releases`, each with `binary` as the download `name`. */
function github(
  releases: Release[],
  {
    binary = 'new binary',
    sums,
    name = NAME,
  }: { binary?: string; sums?: string; name?: string } = {},
) {
  const asked: string[] = [];
  const fetch: UpdateDeps['fetch'] = async (url) => {
    asked.push(url);
    if (url.startsWith('https://api.github.com/repos/skint007/wikistow/releases')) {
      return Response.json(releases);
    }
    const match = /\/releases\/download\/v([^/]+)\/(.+)$/.exec(url);
    if (!match) return new Response('no', { status: 404 });
    const [, , file] = match;
    if (file === 'SHA256SUMS') {
      return new Response(
        sums ?? `${sha('other')}  wikistow-darwin-arm64\n${sha(binary)}  ${NAME}\n`,
      );
    }
    if (file === name) return new Response(binary);
    return new Response('no', { status: 404 });
  };
  return { fetch, asked };
}

function deps(
  binary: string,
  fetch: UpdateDeps['fetch'],
  over: Partial<UpdateDeps> = {},
): UpdateDeps & { ran: string[] } {
  const ran: string[] = [];
  return {
    execPath: binary,
    platform: 'linux',
    arch: 'x64',
    installed: '0.36.0',
    fetch,
    // The new binary says the version its download was asked for.
    versionOf: async (path) => {
      ran.push(path);
      return 'wikistow 0.37.0\n';
    },
    now: () => new Date(),
    uid: process.getuid?.() ?? null,
    ...over,
    ran,
  };
}

/** What's in `dir` besides the binary and the marker: nothing, after any update. */
const leftovers = (dir: string) =>
  readdirSync(dir).filter((name) => !['wikistow', 'wikistow.exe', MARKER].includes(name));

describe('binaryName', () => {
  it('names the release download for each system that has one', () => {
    expect(binaryName('linux', 'x64')).toBe('wikistow-linux-x64');
    expect(binaryName('linux', 'arm64')).toBe('wikistow-linux-arm64');
    expect(binaryName('darwin', 'arm64')).toBe('wikistow-darwin-arm64');
    expect(binaryName('darwin', 'x64')).toBe('wikistow-darwin-x64');
    expect(binaryName('win32', 'x64')).toBe('wikistow-windows-x64.exe');
    expect(binaryName('win32', 'arm64')).toBe('wikistow-windows-x64.exe');
    expect(binaryName('linux', 'ia32')).toBeNull();
    expect(binaryName('freebsd', 'x64')).toBeNull();
  });
});

describe('scriptInstall', () => {
  it('is a binary named wikistow with the marker beside it', async () => {
    const { dir, binary } = await installed();
    expect(scriptInstall(binary, 'linux')).toEqual({ dir, marker: join(dir, MARKER) });
  });

  it('is nothing without the marker, as the AUR installs it', async () => {
    const { binary } = await installed({ marker: false });
    expect(scriptInstall(binary, 'linux')).toBeNull();
  });

  it('is nothing for another program beside the marker: node, or the beta', async () => {
    const { dir } = await installed();
    expect(scriptInstall(join(dir, 'node'), 'linux')).toBeNull();
    expect(scriptInstall(join(dir, 'wikistow-beta'), 'linux')).toBeNull();
    expect(scriptInstall(join(dir, 'wikistow.exe'), 'linux')).toBeNull();
  });

  it('takes wikistow.exe in any case on Windows', async () => {
    const { dir, binary } = await installed({ name: 'WikiStow.EXE' });
    expect(scriptInstall(binary, 'win32')?.dir).toBe(dir);
    expect(scriptInstall(join(dir, 'wikistow'), 'win32')).toBeNull();
  });

  it('is nothing when the marker is a folder', async () => {
    const { dir, binary } = await installed({ marker: false });
    mkdirSync(join(dir, MARKER));
    expect(scriptInstall(binary, 'linux')).toBeNull();
  });
});

describe('due', () => {
  it('is a day after the marker last changed, or when the clock went back a day', async () => {
    const { dir } = await installed();
    const marker = join(dir, MARKER);
    const now = new Date('2026-12-03T12:00:00Z');
    const at = (ms: number) => utimesSync(marker, new Date(ms), new Date(ms));
    at(now.getTime() - CHECK_MS + 60_000);
    expect(due(marker, now)).toBe(false);
    at(now.getTime() - CHECK_MS);
    expect(due(marker, now)).toBe(true);
    at(now.getTime() + CHECK_MS);
    expect(due(marker, now)).toBe(true);
  });
});

describe('checksumOf', () => {
  it("finds the file's line, in text or binary mode", () => {
    const hash = 'a'.repeat(64);
    expect(checksumOf(`${'b'.repeat(64)}  other\n${hash}  ${NAME}\n`, NAME)).toBe(hash);
    expect(checksumOf(`${hash.toUpperCase()} *${NAME}\r\n`, NAME)).toBe(hash);
    expect(checksumOf(`${hash}  ${NAME}.sig\n`, NAME)).toBeNull();
    expect(checksumOf(`nothex  ${NAME}\n`, NAME)).toBeNull();
  });
});

describe('selfUpdate', () => {
  it('puts the newest stable release in place, checked and run first', async () => {
    const { dir, binary } = await installed();
    const { fetch, asked } = github([
      { tag_name: 'v0.38.0-beta.1', prerelease: true },
      { tag_name: 'v0.37.0' },
      { tag_name: 'v0.36.0' },
    ]);
    const d = deps(binary, fetch);
    expect(await selfUpdate(d)).toEqual({ updated: true, from: '0.36.0', to: '0.37.0' });
    expect(readFileSync(binary, 'utf8')).toBe('new binary');
    expect(asked.slice(1)).toEqual([
      'https://github.com/skint007/wikistow/releases/download/v0.37.0/SHA256SUMS',
      `https://github.com/skint007/wikistow/releases/download/v0.37.0/${NAME}`,
    ]);
    expect(d.ran).toHaveLength(1);
    expect(d.ran[0]).toMatch(/[\\/]\.wikistow-[0-9a-f]{16}\.new$/);
    expect(leftovers(dir)).toEqual([]);
  });

  it('downloads nothing when this copy is the newest', async () => {
    const { binary } = await installed();
    const { fetch, asked } = github([{ tag_name: 'v0.36.0' }, { tag_name: 'v0.35.0' }]);
    expect(await selfUpdate(deps(binary, fetch))).toEqual({
      updated: false,
      version: '0.36.0',
      newest: '0.36.0',
    });
    expect(asked).toHaveLength(1);
    expect(readFileSync(binary, 'utf8')).toBe('old binary');
  });

  it('never goes back to an older release', async () => {
    const { binary } = await installed();
    const { fetch } = github([{ tag_name: 'v0.35.0' }]);
    const result = await selfUpdate(deps(binary, fetch, { installed: '0.36.0' }));
    expect(result).toEqual({ updated: false, version: '0.36.0', newest: '0.35.0' });
  });

  it('takes betas only when this copy is a beta', async () => {
    const { binary } = await installed();
    const { fetch } = github([
      { tag_name: 'v0.37.0-beta.1', prerelease: true },
      { tag_name: 'v0.36.0' },
    ]);
    const stable = await selfUpdate(deps(binary, fetch, { installed: '0.36.0' }));
    expect(stable.updated).toBe(false);
    const beta = await selfUpdate(
      deps(binary, fetch, {
        installed: '0.36.0-beta.2',
        versionOf: async () => 'wikistow 0.37.0-beta.1',
      }),
    );
    expect(beta).toEqual({ updated: true, from: '0.36.0-beta.2', to: '0.37.0-beta.1' });
  });

  it('refuses a copy the install scripts didn’t put in place', async () => {
    const { binary } = await installed({ marker: false });
    const { fetch, asked } = github([{ tag_name: 'v0.37.0' }]);
    await expect(selfUpdate(deps(binary, fetch))).rejects.toMatchObject({
      code: 'usage',
      message: expect.stringContaining("wasn't installed by install.sh or install.ps1"),
    });
    expect(asked).toEqual([]);
  });

  it('refuses a copy that belongs to another user', async () => {
    const { binary } = await installed();
    const { fetch } = github([{ tag_name: 'v0.37.0' }]);
    const uid = (process.getuid?.() ?? 0) + 1;
    await expect(selfUpdate(deps(binary, fetch, { uid }))).rejects.toMatchObject({
      code: 'usage',
      message: expect.stringContaining('belongs to another user'),
    });
  });

  it('keeps this copy when the download doesn’t match SHA256SUMS', async () => {
    const { dir, binary } = await installed();
    const { fetch } = github([{ tag_name: 'v0.37.0' }], {
      sums: `${sha('something else')}  ${NAME}\n`,
    });
    const d = deps(binary, fetch);
    await expect(selfUpdate(d)).rejects.toMatchObject({
      message: expect.stringContaining("doesn't match its checksum"),
    });
    expect(readFileSync(binary, 'utf8')).toBe('old binary');
    expect(d.ran).toEqual([]);
    expect(leftovers(dir)).toEqual([]);
  });

  it('keeps this copy when SHA256SUMS has no line for it', async () => {
    const { binary } = await installed();
    const { fetch } = github([{ tag_name: 'v0.37.0' }], {
      sums: `${sha('x')}  wikistow-darwin-x64\n`,
    });
    await expect(selfUpdate(deps(binary, fetch))).rejects.toMatchObject({
      message: expect.stringContaining('has no line for wikistow-linux-x64'),
    });
    expect(readFileSync(binary, 'utf8')).toBe('old binary');
  });

  it('keeps this copy when the new one doesn’t run, or says another version', async () => {
    const { dir, binary } = await installed();
    const { fetch } = github([{ tag_name: 'v0.37.0' }]);
    const failing = deps(binary, fetch, {
      versionOf: async () => {
        throw new Error('exec format error');
      },
    });
    await expect(selfUpdate(failing)).rejects.toMatchObject({
      message: "The 0.37.0 binary didn't run",
    });
    const wrong = deps(binary, fetch, { versionOf: async () => 'wikistow 0.36.9' });
    await expect(selfUpdate(wrong)).rejects.toMatchObject({
      message: 'The 0.37.0 binary says it is wikistow 0.36.9',
    });
    expect(readFileSync(binary, 'utf8')).toBe('old binary');
    expect(leftovers(dir)).toEqual([]);
  });

  it('keeps this copy when GitHub can’t be reached', async () => {
    const { dir, binary } = await installed();
    const offline: UpdateDeps['fetch'] = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(selfUpdate(deps(binary, offline))).rejects.toMatchObject({
      code: 'failed',
      message: "Couldn't ask GitHub for the releases",
    });
    const limited: UpdateDeps['fetch'] = async () => new Response('', { status: 403 });
    await expect(selfUpdate(deps(binary, limited))).rejects.toMatchObject({
      message: 'GitHub answered 403 for the releases',
    });
    expect(leftovers(dir)).toEqual([]);
  });

  it('waits out another update that is running, but not one that died', async () => {
    const { dir, binary } = await installed();
    const { fetch } = github([{ tag_name: 'v0.37.0' }]);
    const lock = join(dir, '.wikistow-update.lock');
    writeFileSync(lock, '');
    await expect(selfUpdate(deps(binary, fetch))).rejects.toMatchObject({ code: 'busy' });
    expect(readFileSync(binary, 'utf8')).toBe('old binary');
    const old = new Date(Date.now() - 20 * 60_000);
    utimesSync(lock, old, old);
    expect((await selfUpdate(deps(binary, fetch))).updated).toBe(true);
    expect(existsSync(lock)).toBe(false);
  });

  it('on Windows, removes the copies an earlier update kept aside', async () => {
    const { dir, binary } = await installed({ name: 'wikistow.exe' });
    const name = 'wikistow-windows-x64.exe';
    const { fetch } = github([{ tag_name: 'v0.37.0' }], {
      sums: `${sha('new binary')}  ${name}\n`,
      name,
    });
    // One left by an update while that copy ran.
    const aside = join(dir, '.wikistow-0123456789abcdef.old.exe');
    writeFileSync(aside, 'older binary');
    const d = deps(binary, fetch, { platform: 'win32' });
    expect((await selfUpdate(d)).updated).toBe(true);
    expect(d.ran[0]).toMatch(/[\\/]\.wikistow-[0-9a-f]{16}\.new\.exe$/);
    expect(readFileSync(binary, 'utf8')).toBe('new binary');
    expect(leftovers(dir)).toEqual([]);
  });
  it('leaves an install made while it downloaded', async () => {
    const { dir, binary } = await installed();
    const { fetch } = github([{ tag_name: 'v0.37.0' }]);
    const d = deps(binary, fetch, {
      // install.sh puts another release in place meanwhile.
      versionOf: async () => {
        writeFileSync(join(dir, '.other'), 'installed meanwhile', { mode: 0o755 });
        renameSync(join(dir, '.other'), binary);
        return 'wikistow 0.37.0';
      },
    });
    await expect(selfUpdate(d)).rejects.toMatchObject({
      message: 'This copy was replaced or moved while the update downloaded',
    });
    expect(readFileSync(binary, 'utf8')).toBe('installed meanwhile');
    expect(leftovers(dir)).toEqual([]);
  });

  it('removes a new binary an update that died left, but not one being written', async () => {
    const { dir, binary } = await installed();
    const { fetch } = github([{ tag_name: 'v0.36.0' }]);
    const old = join(dir, '.wikistow-00000000000000aa.new');
    const fresh = join(dir, '.wikistow-00000000000000bb.new');
    writeFileSync(old, 'x');
    writeFileSync(fresh, 'y');
    const then = new Date(Date.now() - 20 * 60_000);
    utimesSync(old, then, then);
    await selfUpdate(deps(binary, fetch));
    expect(leftovers(dir)).toEqual(['.wikistow-00000000000000bb.new']);
  });

  it('reads manual however an editor or PowerShell saved it', async () => {
    const { dir } = await installed();
    const marker = join(dir, MARKER);
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('manual\r\n', 'utf16le')]);
    for (const bytes of [Buffer.from('manual'), Buffer.from('\ufeffManual\r\n'), utf16]) {
      writeFileSync(marker, bytes);
      expect(manual(marker)).toBe(true);
    }
    for (const bytes of [Buffer.from(''), Buffer.from('auto\n')]) {
      writeFileSync(marker, bytes);
      expect(manual(marker)).toBe(false);
    }
  });

  it('updates on request when the marker says manual', async () => {
    const { dir, binary } = await installed();
    writeFileSync(join(dir, MARKER), 'manual\n');
    expect(manual(join(dir, MARKER))).toBe(true);
    const { fetch } = github([{ tag_name: 'v0.37.0' }]);
    expect((await selfUpdate(deps(binary, fetch))).updated).toBe(true);
  });
});

describe('update', () => {
  it('says what it did, in --json too', async () => {
    const { binary } = await installed();
    const { fetch } = github([{ tag_name: 'v0.37.0' }]);
    const plain = fakeIo();
    const status = await run(['update'], plain.io, { updates: () => deps(binary, fetch) });
    expect(status).toBe(EXIT.ok);
    expect(plain.written.stdout).toBe('Updated wikistow from 0.36.0 to 0.37.0\n');
    const json = fakeIo();
    await run(['update', '--json'], json.io, {
      updates: () => deps(binary, fetch, { installed: '0.37.0' }),
    });
    expect(JSON.parse(json.written.stdout)).toEqual({
      updated: false,
      version: '0.37.0',
      newest: '0.37.0',
    });
  });

  it('exits 2 for a copy installed another way', async () => {
    const { binary } = await installed({ marker: false });
    const { fetch } = github([{ tag_name: 'v0.37.0' }]);
    const { io, written } = fakeIo();
    const status = await run(['update', '--json'], io, { updates: () => deps(binary, fetch) });
    expect(status).toBe(EXIT.usage);
    expect(JSON.parse(written.stdout).error.code).toBe('usage');
  });
});

describe('replace', () => {
  const busy = () => Object.assign(new Error('EPERM'), { code: 'EPERM' });

  it('on Windows, moves a running copy aside when it can’t be replaced', async () => {
    const { dir, binary } = await installed({ name: 'wikistow.exe' });
    const next = join(dir, '.wikistow-0000000000000001.new.exe');
    writeFileSync(next, 'new binary');
    // Windows refuses to rename over a running program, and to delete it.
    let refused = false;
    const rename = (from: string, to: string) => {
      if (to === binary && from === next && !refused) {
        refused = true;
        throw busy();
      }
      renameSync(from, to);
    };
    replace(next, binary, true, rename);
    expect(readFileSync(binary, 'utf8')).toBe('new binary');
    expect(refused).toBe(true);
  });

  it('puts the running copy back when the new one can’t be moved in', async () => {
    const { dir, binary } = await installed({ name: 'wikistow.exe' });
    const next = join(dir, '.wikistow-0000000000000001.new.exe');
    writeFileSync(next, 'new binary');
    const rename = (from: string, to: string) => {
      if (from === next) throw busy();
      renameSync(from, to);
    };
    expect(() => replace(next, binary, true, rename)).toThrow('EPERM');
    expect(readFileSync(binary, 'utf8')).toBe('old binary');
    expect(readdirSync(dir).filter((name) => name.endsWith('.old.exe'))).toEqual([]);
  });

  it('elsewhere, fails rather than moving anything aside', async () => {
    const { dir, binary } = await installed();
    const next = join(dir, '.wikistow-0000000000000001.new');
    writeFileSync(next, 'new binary');
    expect(() =>
      replace(next, binary, false, () => {
        throw busy();
      }),
    ).toThrow('EPERM');
    expect(readFileSync(binary, 'utf8')).toBe('old binary');
  });
});
