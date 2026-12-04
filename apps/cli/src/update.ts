// The CLI updating itself (#833), only where install.sh or install.ps1 put
// it: they leave `.wikistow-updates` beside the binary, and a copy updates
// itself only when that file is beside it. The AUR's copies in /usr/bin,
// wikistow.mjs on Node.js and dev builds have none, so they never try.
//
// About once a day a command starts `update` as a detached process, with
// nothing to wait for and nothing printed (`updateLater`); the marker's
// modified time is when it last did. `update` asks GitHub for the releases,
// with no token and nothing about the person or their wiki, and takes the
// newest on this copy's channel (@wikistow/contracts/versions). It checks
// the binary against the release's SHA256SUMS, as the install scripts do,
// runs it once, and renames it over the running one, from the same folder,
// so a copy that is running is replaced all at once.
import { channelOf, newer, newestFor } from '@wikistow/contracts/versions';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { CliError } from './exit.ts';

/**
 * Beside a binary an install script put in place, which lets it update
 * itself. Holding the word `manual`, it updates only when `update` is run.
 */
export const MARKER = '.wikistow-updates';
/** Set, even empty, it stops the updates a command starts. `update` still runs. */
export const OFF = 'WIKISTOW_NO_AUTO_UPDATE';

const RELEASES = 'https://api.github.com/repos/skint007/wikistow/releases?per_page=30';
const DOWNLOAD = 'https://github.com/skint007/wikistow/releases/download/';
export const CHECK_MS = 24 * 60 * 60_000;
/** A lock older than this was left by an update that never finished. */
const LOCK_STALE_MS = 15 * 60_000;
const LOCK = '.wikistow-update.lock';
/** The binaries are about 100 MB. */
const MAX_BINARY_BYTES = 400 * 1024 * 1024;
const MAX_SUMS_BYTES = 1024 * 1024;
const LIST_MS = 15_000;
const BINARY_MS = 10 * 60_000;
/** Where Windows keeps a replaced copy that may still be running, until it can go. */
const ASIDE = /^\.wikistow-[0-9a-f]{16}\.old\.exe$/;
/**
 * Where an update writes the new binary before it runs it, a name of its
 * own, so neither another update nor install.sh's `.wikistow.new` can
 * change it between the check and the rename.
 */
const STAGED = /^\.wikistow-[0-9a-f]{16}\.new(\.exe)?$/;

const Releases = z.array(
  z.object({
    tag_name: z.string(),
    draft: z.boolean().optional(),
    prerelease: z.boolean().optional(),
  }),
);

export type UpdateDeps = {
  /** The running binary. */
  execPath: string;
  platform: NodeJS.Platform;
  arch: string;
  /** The version running. */
  installed: string;
  /** Downloads over https, redirects followed: GitHub sends release files from another host. */
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** What the binary at `path` prints for `--version`. */
  versionOf: (path: string) => Promise<string>;
  now: () => Date;
  /** The user running this, or null where there are no Unix owners. */
  uid: number | null;
};

export type UpdateResult =
  | { updated: true; from: string; to: string }
  | { updated: false; version: string; newest: string | null };

/** The release download for this system, or null if there isn't one. Windows on Arm runs x64. */
export function binaryName(platform: NodeJS.Platform, arch: string): string | null {
  if (platform === 'win32')
    return arch === 'x64' || arch === 'arm64' ? 'wikistow-windows-x64.exe' : null;
  if (platform !== 'linux' && platform !== 'darwin') return null;
  if (arch !== 'x64' && arch !== 'arm64') return null;
  return `wikistow-${platform}-${arch}`;
}

/**
 * The script install `execPath` is, or null: a binary named as the scripts
 * name it, with the marker beside it. Never the beta, which only the AUR
 * installs.
 */
export function scriptInstall(
  execPath: string,
  platform: NodeJS.Platform,
): { dir: string; marker: string } | null {
  const name = basename(execPath);
  const named = platform === 'win32' ? name.toLowerCase() === 'wikistow.exe' : name === 'wikistow';
  if (!named) return null;
  const dir = dirname(execPath);
  const marker = join(dir, MARKER);
  try {
    return lstatSync(marker).isFile() ? { dir, marker } : null;
  } catch {
    return null;
  }
}

/**
 * Whether `uid` may replace the binary: its owner, so `sudo wikistow ...`
 * never leaves the person's own copy owned by root. Windows has no Unix
 * owner (`uid` null): the folder's permissions decide, and whoever can write
 * there gets only the release, checked.
 */
function owns(execPath: string, uid: number | null): boolean {
  return uid === null || statSync(execPath).uid === uid;
}

/** Whether the marker says to update only when asked. */
export function manual(marker: string): boolean {
  const bytes = readFileSync(marker);
  // Windows PowerShell 5.1's > writes UTF-16 with a byte order mark.
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  const text = new TextDecoder(utf16 ? 'utf-16le' : 'utf-8').decode(bytes);
  return text.trim().toLowerCase() === 'manual';
}

/** Whether the last update a command started was a day ago, or the clock went back past it. */
export function due(marker: string, now: Date): boolean {
  return Math.abs(now.getTime() - statSync(marker).mtimeMs) >= CHECK_MS;
}

/** Hold the update lock in `dir`, or null while another update holds it. */
function lock(dir: string, now: Date): (() => void) | null {
  const file = join(dir, LOCK);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      closeSync(openSync(file, 'wx'));
      return () => rmSync(file, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    let age: number;
    try {
      age = now.getTime() - statSync(file).mtimeMs;
    } catch {
      continue;
    }
    // Either way: a file's time can be a little ahead of the clock's.
    if (Math.abs(age) < LOCK_STALE_MS) return null;
    rmSync(file, { force: true });
  }
  return null;
}

/**
 * Remove the copies Windows kept aside because they were running, and new
 * binaries an update that stopped left. Any still running stays, and so
 * does a new one written in the last minutes.
 */
function removeLeftovers(dir: string, now: Date) {
  for (const name of readdirSync(dir)) {
    const staged = STAGED.test(name);
    if (!staged && !ASIDE.test(name)) continue;
    const file = join(dir, name);
    try {
      if (staged && Math.abs(now.getTime() - statSync(file).mtimeMs) < LOCK_STALE_MS) continue;
      rmSync(file);
    } catch {
      // Still running: the next update removes it.
    }
  }
}

/** What tells one file at a path from another put there since. */
function identity(path: string): string {
  const { dev, ino, size, mtimeMs } = statSync(path);
  return `${dev}:${ino}:${size}:${mtimeMs}`;
}

async function download(
  deps: UpdateDeps,
  url: string,
  ms: number,
  max: number,
  take: (chunk: Uint8Array) => void,
): Promise<void> {
  let response: Response;
  try {
    response = await deps.fetch(url, {
      headers: { 'User-Agent': 'wikistow-cli', Accept: 'application/octet-stream' },
      signal: AbortSignal.timeout(ms),
    });
  } catch (cause) {
    throw new CliError('failed', `Couldn't download ${url}`, { cause });
  }
  if (!response.ok || !response.body) {
    throw new CliError('failed', `Downloading ${url} answered ${response.status}`);
  }
  let size = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) {
        throw new CliError('failed', `${url} is over ${max} bytes`);
      }
      take(value);
    }
  } catch (cause) {
    // Stopped, or the download would keep the process alive to its end.
    await reader.cancel().catch(() => {});
    if (cause instanceof CliError) throw cause;
    throw new CliError('failed', `Couldn't download ${url}`, { cause });
  }
}

/** The newest release on this copy's channel, as `0.4.0`, or null if GitHub lists none. */
async function newest(deps: UpdateDeps): Promise<string | null> {
  let response: Response;
  try {
    response = await deps.fetch(RELEASES, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'wikistow-cli' },
      signal: AbortSignal.timeout(LIST_MS),
    });
  } catch (cause) {
    throw new CliError('failed', "Couldn't ask GitHub for the releases", { cause });
  }
  if (!response.ok) {
    throw new CliError('failed', `GitHub answered ${response.status} for the releases`);
  }
  let releases: z.infer<typeof Releases>;
  try {
    releases = Releases.parse(await response.json());
  } catch (cause) {
    throw new CliError('failed', "GitHub's list of releases couldn't be read", { cause });
  }
  // Only the AUR installs the beta channel's own package, so here a beta is a beta's download.
  return newestFor(channelOf(deps.installed, null), releases);
}

/** `name`'s checksum in a SHA256SUMS file, or null. */
export function checksumOf(sums: string, name: string): string | null {
  for (const line of sums.split('\n')) {
    const [hash, file] = line.trim().split(/\s+/);
    // sha256sum marks a file read in binary mode with a *.
    if (file?.replace(/^\*/, '') === name && hash && /^[0-9a-f]{64}$/i.test(hash)) {
      return hash.toLowerCase();
    }
  }
  return null;
}

/**
 * Put `next` where `binary` is. A rename over it replaces it at once, even
 * running. Windows won't replace a running program, but lets it be renamed,
 * so there the running copy moves aside first and goes once it has stopped.
 */
export function replace(
  next: string,
  binary: string,
  windows: boolean,
  rename: (from: string, to: string) => void = renameSync,
) {
  try {
    rename(next, binary);
    return;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!windows || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw error;
  }
  const aside = join(dirname(binary), `.wikistow-${randomBytes(8).toString('hex')}.old.exe`);
  rename(binary, aside);
  try {
    rename(next, binary);
  } catch (error) {
    rename(aside, binary);
    throw error;
  }
  try {
    rmSync(aside);
  } catch {
    // This copy is running it: the next update removes it.
  }
}

/** `update`: replace this copy with the newest release on its channel, if it is newer. */
export async function selfUpdate(deps: UpdateDeps): Promise<UpdateResult> {
  const windows = deps.platform === 'win32';
  const install = scriptInstall(deps.execPath, deps.platform);
  if (!install) {
    throw new CliError(
      'usage',
      "This copy wasn't installed by install.sh or install.ps1, so it doesn't update itself: " +
        'update it the way it was installed, such as with your AUR helper',
    );
  }
  if (!owns(deps.execPath, deps.uid)) {
    throw new CliError('usage', `${deps.execPath} belongs to another user: update it as them`);
  }
  const name = binaryName(deps.platform, deps.arch);
  if (!name)
    throw new CliError('usage', `There is no release binary for ${deps.platform} ${deps.arch}`);
  const unlock = lock(install.dir, deps.now());
  if (!unlock) throw new CliError('busy', 'Another update of this copy is running');
  const next = join(
    install.dir,
    `.wikistow-${randomBytes(8).toString('hex')}.new${windows ? '.exe' : ''}`,
  );
  try {
    removeLeftovers(install.dir, deps.now());
    // An install while this downloads puts another file here, which stays.
    const started = identity(deps.execPath);
    const version = await newest(deps);
    if (!version || !newer(version, deps.installed)) {
      return { updated: false, version: deps.installed, newest: version };
    }
    const release = `${DOWNLOAD}v${version}/`;
    let sums = '';
    const text = new TextDecoder();
    await download(deps, `${release}SHA256SUMS`, LIST_MS, MAX_SUMS_BYTES, (chunk) => {
      sums += text.decode(chunk, { stream: true });
    });
    const want = checksumOf(sums + text.decode(), name);
    if (!want)
      throw new CliError('failed', `The ${version} release's SHA256SUMS has no line for ${name}`);
    // Written as it arrives, so the update never holds the whole binary in memory.
    const hash = createHash('sha256');
    const fd = openSync(next, 'wx', 0o755);
    try {
      await download(deps, `${release}${name}`, BINARY_MS, MAX_BINARY_BYTES, (chunk) => {
        hash.update(chunk);
        for (let at = 0; at < chunk.length;) at += writeSync(fd, chunk, at);
      });
      // On disk before the rename makes it the binary, so a power cut can't leave it empty.
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    chmodSync(next, 0o755);
    if (hash.digest('hex') !== want) {
      throw new CliError(
        'failed',
        `${name} from ${version} doesn't match its checksum in SHA256SUMS`,
      );
    }
    let said: string;
    try {
      said = (await deps.versionOf(next)).trim();
    } catch (cause) {
      throw new CliError('failed', `The ${version} binary didn't run`, { cause });
    }
    if (said !== `wikistow ${version}`) {
      throw new CliError('failed', `The ${version} binary says it is ${said || 'nothing'}`);
    }
    if (identity(deps.execPath) !== started || !scriptInstall(deps.execPath, deps.platform)) {
      throw new CliError('failed', 'This copy was replaced or moved while the update downloaded');
    }
    replace(next, deps.execPath, windows);
    return { updated: true, from: deps.installed, to: version };
  } finally {
    try {
      rmSync(next, { force: true });
    } catch {
      // Held open, as by a virus scanner: the next update removes it.
    }
    unlock();
  }
}

/** The real system's updates, for `update` running version `installed`. */
export function systemUpdateDeps(installed: string): UpdateDeps {
  return {
    execPath: process.execPath,
    platform: process.platform,
    arch: process.arch,
    installed,
    fetch: (url, init) => globalThis.fetch(url, { ...init, redirect: 'follow' }),
    async versionOf(file) {
      const { stdout } = await promisify(execFile)(file, ['--version'], {
        timeout: 60_000,
        windowsHide: true,
        env: { ...process.env, [OFF]: '1' },
      });
      return stdout;
    },
    now: () => new Date(),
    uid: process.getuid?.() ?? null,
  };
}

/** Commands that start no update: help, the version, and `update` itself. */
const QUIET = new Set([undefined, '--help', '-h', 'help', '--version', 'update']);

/**
 * Start `update` in the background if this is a script install and a day
 * has passed since the last one, then return at once. Never throws: a
 * command's result and exit status don't depend on it.
 */
export function updateLater(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  now = new Date(),
): void {
  try {
    if (env[OFF] !== undefined || env.CI !== undefined || QUIET.has(argv[0])) return;
    const execPath = process.execPath;
    const install = scriptInstall(execPath, process.platform);
    if (!install || !owns(execPath, process.getuid?.() ?? null)) return;
    if (!due(install.marker, now) || manual(install.marker)) return;
    // Marked first, so the commands an agent runs together start only one.
    utimesSync(install.marker, now, now);
    const child = spawn(execPath, ['update'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, [OFF]: '1' },
    });
    child.on('error', () => {});
    child.unref();
  } catch {
    // An update that can't start waits for the next command.
  }
}
