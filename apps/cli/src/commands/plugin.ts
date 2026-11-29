// `wikistow plugin …`: what a plugin's author needs for the public plugin
// catalog (#780, protocol section 19), and what the catalog's CI runs. None
// of these needs enrolling: they never reach a WikiStow server. The signing
// key stays in the CLI's own directory, on the author's computer.
import { pluginRoutes } from '@wikistow/contracts';
import {
  authorKeyOf,
  buildCatalog,
  catalogBundle,
  catalogReview,
  CatalogFilesError,
  CatalogVersionNumber,
  checkCatalogFiles,
  makeAuthorKey,
  MAX_BUNDLE_BYTES,
  readCatalogBundle,
  signCatalogVersion,
  type AddedVersion,
} from '@wikistow/client/plugin-catalog';
import { pluginHash } from '@wikistow/plugin-sdk/files';
import { PluginFile, PluginId } from '@wikistow/plugin-sdk/manifest';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  opendirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { CliError } from '../exit.ts';
import { configDir, ensurePrivateDir, readPrivateFile, WINDOWS } from '../files.ts';
import type { Io, Printer } from '../io.ts';
import { PROGRAM } from '../program.ts';

/** The author's signing key, in the CLI's directory, readable by them alone. */
const KEY_FILE = 'plugin-author-key.json';

const AuthorKeyFile = z.strictObject({
  format: z.literal(1),
  key: z.string(),
  secretKey: z.string(),
});

const keyPath = (io: Io) => join(configDir(io.env), KEY_FILE);

/** The author's key pair, or null when they have none yet. */
function readAuthorKey(io: Io): { key: string; secretKey: string; path: string } | null {
  const path = keyPath(io);
  ensurePrivateDir(configDir(io.env));
  const bytes = readPrivateFile(path);
  if (bytes === null) return null;
  let parsed: z.infer<typeof AuthorKeyFile>;
  try {
    parsed = AuthorKeyFile.parse(JSON.parse(new TextDecoder().decode(bytes)));
  } catch (cause) {
    throw new CliError('locked', `${path} isn’t a plugin signing key; refusing to use it`, {
      cause,
    });
  }
  if (authorKeyOf(parsed.secretKey) !== parsed.key) {
    throw new CliError('locked', `${path} holds a damaged key; refusing to use it`);
  }
  return { ...parsed, path };
}

function requireAuthorKey(io: Io) {
  const key = readAuthorKey(io);
  if (!key) {
    throw new CliError('usage', `You have no plugin signing key yet; run ${PROGRAM} plugin key`);
  }
  return key;
}

/**
 * `plugin key [--name NAME]`: make the author's signing key, if they have
 * none, and show its public half, with the `authors/<login>.json` it goes
 * in. It never replaces a key: a new one means signing every version again.
 */
export function pluginKey(io: Io, out: Printer, { name }: { name: string | null }) {
  // As CatalogAuthor counts it.
  if (name !== null && (name.trim() === '' || name.trim().length > 80)) {
    throw new CliError('usage', '--name takes a name of 1 to 80 characters');
  }
  ensurePrivateDir(configDir(io.env));
  const path = keyPath(io);
  // Made only where there is none, all at once: of two first runs, one
  // makes the key and the other reads it, whatever order they finish in.
  let key = readAuthorKey(io);
  let made = false;
  if (!key) {
    const pair = makeAuthorKey();
    const bytes = new TextEncoder().encode(`${JSON.stringify({ format: 1, ...pair }, null, 2)}\n`);
    made = publishNew(path, bytes, 0o600, { inPlace: false }) === 'made';
    key = made ? { ...pair, path } : requireAuthorKey(io);
  }
  // Printed only once its name is on disk, whichever run made it: after a
  // power cut, a key printed is still the key. The CLI's folder is the
  // person's own, so it can always be flushed, as writePrivateFile flushes
  // it for the CLI's other files. The one above it, which holds the CLI's
  // folder's own name, may be one they can enter but not read, so it is
  // flushed only where it can be.
  const dir = configDir(io.env);
  syncDir(dir, { strict: true });
  syncDir(dirname(dir));
  const author = { name: name?.trim() ?? 'Your name', key: key.key };
  out.result({ made, file: key.path, key: key.key, author }, () => {
    out.line(made ? `Made a plugin signing key in ${key.path}.` : `Your key is in ${key.path}.`);
    out.line(`Its public key: ${key.key}`);
    out.line();
    out.line('In the catalog, put this in authors/<your GitHub login, in lowercase>.json:');
    out.line(JSON.stringify(author, null, 2));
    out.line();
    out.note(
      `Keep ${KEY_FILE} to yourself, and keep a copy somewhere safe: whoever holds it can sign ` +
        'versions of your plugins, and without it you must sign every version again with a new key.',
    );
  });
}

/** Every file under `dir`, by its path from there with `/` between names: no links, nothing else. */
function readBuiltFolder(dir: string): Map<string, Uint8Array> {
  const top = resolve(dir);
  const files = new Map<string, Uint8Array>();
  let size = 0;
  const walk = (folder: string) => {
    for (const name of readdirSync(folder).sort()) {
      const path = join(folder, name);
      const stats = lstatSync(path);
      const shown = relative(top, path).split(sep).join('/');
      if (stats.isDirectory()) walk(path);
      else if (!stats.isFile()) {
        throw new CliError(
          'usage',
          `${shown} is a link or special file; a plugin holds files only`,
        );
      } else {
        if (!PluginFile.max(200).safeParse(shown).success) {
          throw new CliError('usage', `${shown} isn’t a path a library plugin can have.`);
        }
        size += stats.size;
        if (files.size >= pluginRoutes.MAX_VERSION_FILES) {
          throw new CliError(
            'usage',
            `A plugin holds ${pluginRoutes.MAX_VERSION_FILES} files at most`,
          );
        }
        if (size > pluginRoutes.MAX_VERSION_BYTES) {
          throw new CliError('usage', 'A plugin holds 10 MB at most');
        }
        files.set(shown, new Uint8Array(readFileSync(path)));
      }
    }
  };
  let stats;
  try {
    stats = lstatSync(top);
  } catch (cause) {
    throw new CliError('not-found', `${dir} doesn’t exist`, { cause });
  }
  if (!stats.isDirectory()) throw new CliError('usage', `${dir} isn’t a folder`);
  walk(top);
  return files;
}

/** The plugin's ID and version, from its manifest, before it is checked whole. */
function idAndVersion(files: ReadonlyMap<string, Uint8Array>) {
  let manifest: unknown;
  try {
    manifest = JSON.parse(new TextDecoder().decode(files.get('wikistow-plugin.json')));
  } catch {
    manifest = null;
  }
  const { id, version } = (manifest ?? {}) as { id?: unknown; version?: unknown };
  if (typeof id !== 'string' || typeof version !== 'string') {
    throw new CliError(
      'usage',
      'The folder has no readable wikistow-plugin.json at its top: give a built plugin’s folder, such as the desktop app’s Export…',
    );
  }
  if (!CatalogVersionNumber.safeParse(version).success) {
    throw new CliError(
      'usage',
      `Its version is ${JSON.stringify(version)}; the catalog takes versions as x.y.z, such as 1.0.0`,
    );
  }
  return { id, version };
}

/** What a file system says when it can't make hard links. */
const NO_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);

const writeAll = (fd: number, bytes: Uint8Array) => {
  let written = 0;
  while (written < bytes.length) written += writeSync(fd, bytes, written);
  fsyncSync(fd);
};

/**
 * Flush `dir`'s entries, so a file just named there survives a power cut.
 * Windows can't, and NTFS journals names itself. `strict` fails if it
 * can't; otherwise the file is written, and only its name's durability is
 * less sure.
 */
function syncDir(dir: string, { strict = false } = {}) {
  if (WINDOWS) return;
  try {
    const fd = openSync(dir, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (cause) {
    if (strict) throw new CliError('failed', `Can’t save ${dir} to disk`, { cause });
  }
}

/**
 * Put `bytes` at `path` whole, or not at all, and never over a file there:
 * written to a new file beside it, flushed, then linked into place, which
 * fails if something took the name first. Where the file system has no
 * hard links (FAT, exFAT, some network drives), it is made in place if
 * `inPlace`, still never over a file, and removed if writing it fails;
 * a signing key isn't, since another run could read it half written. A
 * write that fails leaves nothing behind, so running again works.
 */
function publishNew(
  path: string,
  bytes: Uint8Array,
  mode: number,
  { inPlace }: { inPlace: boolean },
): 'made' | 'there' {
  const dir = dirname(path);
  const temporary = join(dir, `.wikistow-${randomBytes(6).toString('hex')}.tmp`);
  const failed = (cause: unknown) => new CliError('failed', `Can’t write ${path}`, { cause });
  let linked: 'made' | 'there' | 'no-links';
  // Removed after only if this run made it: a name another file had is left alone.
  let made = false;
  try {
    const fd = openSync(temporary, 'wx', mode);
    made = true;
    try {
      writeAll(fd, bytes);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temporary, path);
      linked = 'made';
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code ?? '';
      if (code === 'EEXIST') linked = 'there';
      else if (NO_LINKS.has(code) && inPlace) linked = 'no-links';
      else if (NO_LINKS.has(code)) {
        throw new CliError(
          'failed',
          `Can’t make the hard link a signing key needs in ${dir}: its drive may have no hard links, or the link was refused`,
          { cause },
        );
      } else throw failed(cause);
    }
  } catch (error) {
    throw error instanceof CliError ? error : failed(error);
  } finally {
    try {
      if (made) rmSync(temporary, { force: true });
    } catch {
      // A leftover hidden .tmp file is harmless; what was published stands.
    }
  }
  if (linked !== 'no-links') {
    if (linked === 'made') syncDir(dir);
    return linked;
  }
  let fd: number;
  try {
    fd = openSync(path, 'wx', mode);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'EEXIST') return 'there';
    throw failed(cause);
  }
  try {
    writeAll(fd, bytes);
  } catch (cause) {
    closeSync(fd);
    rmSync(path, { force: true });
    throw failed(cause);
  }
  closeSync(fd);
  syncDir(dir);
  return 'made';
}

/** Write a new file, refusing to write over one that is there. */
function writeNew(path: string, text: string) {
  if (publishNew(path, new TextEncoder().encode(text), 0o644, { inPlace: true }) === 'there') {
    throw new CliError('usage', `${path} is there already; nothing was written`);
  }
}

/**
 * `plugin pack FOLDER [--out DIR]`: a built plugin's folder as the bundle
 * its release attaches, `<id>-<version>.json` in DIR, with the signed entry
 * for its `plugins/<id>.json`. The folder is checked as the catalog and
 * servers will check it.
 */
export async function pluginPack(
  io: Io,
  out: Printer,
  { folder, outDir }: { folder: string; outDir: string },
) {
  const author = requireAuthorKey(io);
  const files = readBuiltFolder(folder);
  const { id, version } = idAndVersion(files);
  const hash = await pluginHash(files);
  const bundle = catalogBundle(files);
  try {
    // What servers will read back from the release.
    await checkCatalogFiles(readCatalogBundle(new TextEncoder().encode(bundle)), {
      id,
      version,
      hash,
    });
  } catch (error) {
    if (error instanceof CatalogFilesError) throw new CliError('usage', error.message);
    throw error;
  }
  const file = join(outDir, `${id}-${version}.json`);
  writeNew(file, bundle);
  const entry = { version, hash, signature: signCatalogVersion(author.secretKey, id, hash) };
  out.result({ id, file, entry }, () => {
    out.line(`Wrote ${file}: ${id} ${version}.`);
    out.line();
    out.line(`1. In your plugin's GitHub repository, make a release tagged ${version},`);
    out.line(`   and attach ${id}-${version}.json to it.`);
    out.line(`2. In the catalog, add this to "versions" in plugins/${id}.json:`);
    out.line(JSON.stringify(entry, null, 2));
  });
}

/**
 * `plugin sign ID HASH`: the author's signature over a version, for signing
 * the versions they list again after a new key.
 */
export function pluginSign(io: Io, out: Printer, { id, hash }: { id: string; hash: string }) {
  if (!PluginId.safeParse(id).success) throw new CliError('usage', 'That is not a plugin ID');
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    throw new CliError('usage', 'HASH is a version’s hash: 64 lowercase hex digits');
  }
  const signature = signCatalogVersion(requireAuthorKey(io).secretKey, id, hash);
  out.result({ id, hash, signature }, () => out.line(signature));
}

/** The most a catalog's source file may be, all of them together, and how many entries it may have. */
const MAX_SOURCE_BYTES = 1024 * 1024;
const MAX_SOURCES_BYTES = 64 * 1024 * 1024;
const MAX_SOURCES = 20_000;

/** A name in `authors/` or `plugins/` that may be read: `buildCatalog` checks the rest. */
const SOURCE_NAME = /^[a-z0-9][a-z0-9-]{0,63}\.json$/;

/**
 * A catalog repository's files that `buildCatalog` reads, `authors/*.json`,
 * `plugins/*.json` and `removed.json`, as text, with every problem found
 * reading them, each naming `what`'s file. Only plain files with names
 * those folders can hold are read, through DIR as its links resolve once,
 * so nothing outside it is, and at most 1 MB each, 64 MB and 20,000
 * entries in all: past a limit it reads no more, says so, and keeps what
 * it read. A name is shown as JSON when it isn't one of those, so a
 * strange one can't break a CI log's lines.
 */
function readCatalogFolder(
  dir: string,
  what: string,
): { files: Map<string, string>; problems: string[] } {
  const files = new Map<string, string>();
  const problems: string[] = [];
  let entries = 0;
  let total = 0;
  let full = false;
  const root = (() => {
    try {
      const real = realpathSync(dir);
      // Listable, not only there: a folder whose contents can't be seen reads as empty.
      opendirSync(real).closeSync();
      return real;
    } catch {
      return null;
    }
  })();
  if (root === null)
    return { files, problems: [`${what}: ${dir} isn’t a folder that can be read.`] };
  const statOf = (path: string) => {
    try {
      return lstatSync(join(root, path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        problems.push(`${path} can’t be read.`);
      }
      return null;
    }
  };
  /** Count one entry against the limits; false once they are reached. */
  const counted = (entry: number, bytes: number) => {
    if (full) return false;
    entries += entry;
    total += bytes;
    if (entries > MAX_SOURCES || total > MAX_SOURCES_BYTES) {
      full = true;
      problems.push(
        `${what} is over its limits, ${MAX_SOURCES} files and 64 MB: the rest wasn’t read.`,
      );
      return false;
    }
    return true;
  };
  /** Read `path`, an entry already counted. */
  const read = (path: string) => {
    const stats = statOf(path);
    if (!stats) return;
    if (!stats.isFile()) return void problems.push(`${path} isn’t a plain file.`);
    if (stats.size > MAX_SOURCE_BYTES) return void problems.push(`${path} is over 1 MB.`);
    if (!counted(0, stats.size)) return;
    let bytes: Uint8Array;
    try {
      bytes = readFileSync(join(root, path));
    } catch {
      return void problems.push(`${path} can’t be read.`);
    }
    try {
      files.set(path, new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      problems.push(`${path} isn’t UTF-8 text.`);
    }
  };
  /** The names in `folder`, sorted, at most one past the limit. */
  const names = (folder: string) => {
    const found: string[] = [];
    try {
      const listing = opendirSync(join(root, folder));
      try {
        for (let entry = listing.readSync(); entry; entry = listing.readSync()) {
          found.push(entry.name);
          if (found.length > MAX_SOURCES) break;
        }
      } finally {
        listing.closeSync();
      }
    } catch {
      problems.push(`${folder} can’t be listed.`);
    }
    return found.sort();
  };
  for (const folder of ['authors', 'plugins']) {
    const stats = statOf(folder);
    if (!stats) continue;
    if (!stats.isDirectory()) {
      problems.push(`${folder} isn’t a folder.`);
      continue;
    }
    for (const name of names(folder)) {
      // Every entry counts, whatever it turns out to be.
      if (!counted(1, 0)) break;
      if (SOURCE_NAME.test(name)) read(`${folder}/${name}`);
      else problems.push(`${folder}/${JSON.stringify(name)}: only <name>.json files belong here.`);
    }
  }
  if (statOf('removed.json') && counted(1, 0)) read('removed.json');
  return { files, problems };
}

/** The catalog at `dir`, built, or a failure naming every problem. */
function builtAt(dir: string, what: string) {
  const read = readCatalogFolder(dir, what);
  const built = buildCatalog(read.files);
  const problems = [...read.problems, ...built.problems];
  if (!built.catalog || problems.length > 0) {
    throw new CliError('failed', `${what} has ${problems.length} problem(s)`, {
      detail: { problems },
    });
  }
  return { catalog: built.catalog, sources: built.sources };
}

/** Plain https downloads, redirects followed: GitHub sends release files from another host. */
export type FilesFetch = (url: string, init: RequestInit) => Promise<Response>;
const fetchFiles: FilesFetch = (url, init) =>
  globalThis.fetch(url, { ...init, redirect: 'follow' });

/** How long one version's download may take, and all of them together. */
const DOWNLOAD_MS = 60_000;
const DOWNLOADS_MS = 10 * 60_000;

/** A version's bundle, at most `MAX_BUNDLE_BYTES`, or why it couldn't be had. */
async function download(fetch: FilesFetch, url: string, ms: number): Promise<Uint8Array> {
  const response = await fetch(url, { signal: AbortSignal.timeout(ms) });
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
    if (size > MAX_BUNDLE_BYTES) {
      await reader.cancel();
      throw new CatalogFilesError(`It is over ${MAX_BUNDLE_BYTES} bytes.`);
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
 * `plugin catalog DIR [--base DIR] [--download] [--out FILE]`: for the
 * catalog's CI. Build `catalog.json` from the repository at DIR, refusing
 * it with every problem named. With `--base`, the repository before the
 * change, say what needs a maintainer and which versions to check; with
 * `--download` too, download and check each of them. `--out` writes the
 * catalog.json built. It fails (exit 1) on a problem or a version that
 * fails its check; a change that needs a maintainer isn't a failure:
 * `review` lists why.
 */
export async function pluginCatalog(
  io: Io,
  out: Printer,
  args: { dir: string; base: string | null; download: boolean; outFile: string | null },
  fetch: FilesFetch = fetchFiles,
) {
  if (args.download && args.base === null) {
    throw new CliError('usage', '--download checks what a change adds, so it goes with --base');
  }
  const built = builtAt(args.dir, 'The catalog');
  let review: string[] | null = null;
  let check: AddedVersion[] = [];
  if (args.base !== null) {
    const before = builtAt(args.base, 'The base catalog');
    ({ review, check } = catalogReview(before.sources, built.sources));
  }
  const failures: { id: string; version: string; url: string; problem: string }[] = [];
  if (args.download) {
    const until = performance.now() + DOWNLOADS_MS;
    for (const version of check) {
      // Whole milliseconds, as AbortSignal.timeout takes them.
      const left = Math.floor(until - performance.now());
      let problem: string | null = null;
      if (left <= 0) problem = 'Not checked: the 10 minutes for downloads ran out.';
      else {
        try {
          const bytes = await download(fetch, version.url, Math.min(DOWNLOAD_MS, left));
          await checkCatalogFiles(readCatalogBundle(bytes), version);
        } catch (error) {
          problem =
            error instanceof CatalogFilesError
              ? error.message
              : `Downloading it failed: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      if (problem !== null) {
        failures.push({ id: version.id, version: version.version, url: version.url, problem });
      }
    }
  }
  const result = {
    plugins: built.catalog.plugins.length,
    authors: Object.keys(built.catalog.authors).length,
    ...(review === null ? {} : { review, check }),
    ...(args.download ? { failures } : {}),
  };
  if (failures.length > 0) {
    throw new CliError('failed', `${failures.length} version(s) failed their check`, {
      detail: result,
    });
  }
  // Only once everything asked for passed, so a failed run leaves nothing in the way.
  if (args.outFile !== null) writeNew(args.outFile, `${JSON.stringify(built.catalog, null, 2)}\n`);
  const written = { ...result, ...(args.outFile === null ? {} : { out: args.outFile }) };
  out.result(written, () => {
    out.line(`${result.plugins} plugin(s) by ${result.authors} author(s); no problems.`);
    if (review !== null) {
      if (review.length === 0) out.line('It only adds versions: no maintainer needed.');
      else {
        out.line('A maintainer needs to review it:');
        for (const reason of review) out.line(`  - ${out.foreign(reason)}`);
      }
      for (const version of check) {
        const checked = args.download ? 'checked' : 'to check';
        out.line(`  ${checked}: ${version.id} ${version.version} (${out.foreign(version.url)})`);
      }
    }
    if (args.outFile !== null) out.line(`Wrote ${args.outFile}.`);
  });
}
