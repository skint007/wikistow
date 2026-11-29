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
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, writeSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { CliError } from '../exit.ts';
import { configDir, ensurePrivateDir, readPrivateFile, writePrivateFile } from '../files.ts';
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
  let key = readAuthorKey(io);
  const made = key === null;
  if (!key) {
    const pair = makeAuthorKey();
    const path = keyPath(io);
    writePrivateFile(
      path,
      new TextEncoder().encode(`${JSON.stringify({ format: 1, ...pair }, null, 2)}\n`),
    );
    key = { ...pair, path };
  }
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

/**
 * Write a file nobody else's: never over one that is there, and not
 * following a link in its place.
 */
function writeNew(path: string, text: string) {
  let fd: number;
  try {
    fd = openSync(path, 'wx', 0o644);
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    throw new CliError(
      'usage',
      code === 'EEXIST' ? `${path} is there already; nothing was written` : `Can’t write ${path}`,
      { cause },
    );
  }
  try {
    const bytes = new TextEncoder().encode(text);
    let written = 0;
    while (written < bytes.length) written += writeSync(fd, bytes, written);
  } finally {
    closeSync(fd);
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

/** The most bytes a catalog's source file may be, and how many it may have. */
const MAX_SOURCE_BYTES = 1024 * 1024;
const MAX_SOURCES = 100_000;

/**
 * A catalog repository's files that `buildCatalog` reads: `authors/*.json`,
 * `plugins/*.json` and `removed.json`, as text. Links and anything that
 * isn't a plain file are refused, so nothing outside DIR is read.
 */
function readCatalogFolder(dir: string): Map<string, string> {
  const files = new Map<string, string>();
  const read = (path: string, name: string) => {
    const stats = lstatSync(join(dir, path));
    if (!stats.isFile()) throw new CliError('usage', `${path} isn’t a plain file`);
    if (stats.size > MAX_SOURCE_BYTES) throw new CliError('usage', `${path} is over 1 MB`);
    if (files.size >= MAX_SOURCES) throw new CliError('usage', 'The catalog has too many files');
    files.set(name, new TextDecoder().decode(readFileSync(join(dir, path))));
  };
  let top;
  try {
    top = lstatSync(dir);
  } catch (cause) {
    throw new CliError('not-found', `${dir} doesn’t exist`, { cause });
  }
  if (!top.isDirectory()) throw new CliError('usage', `${dir} isn’t a folder`);
  for (const folder of ['authors', 'plugins']) {
    let stats;
    try {
      stats = lstatSync(join(dir, folder));
    } catch {
      continue;
    }
    if (!stats.isDirectory()) throw new CliError('usage', `${folder} isn’t a folder`);
    for (const name of readdirSync(join(dir, folder)).sort()) {
      const stat = lstatSync(join(dir, folder, name));
      // buildCatalog names anything else in these folders as a problem.
      if (stat.isDirectory()) files.set(`${folder}/${name}/`, '');
      else read(join(folder, name), `${folder}/${name}`);
    }
  }
  let removed = true;
  try {
    lstatSync(join(dir, 'removed.json'));
  } catch {
    removed = false;
  }
  if (removed) read('removed.json', 'removed.json');
  return files;
}

/** Plain https downloads, redirects followed: GitHub sends release files from another host. */
export type FilesFetch = (url: string, init: RequestInit) => Promise<Response>;
const fetchFiles: FilesFetch = (url, init) =>
  globalThis.fetch(url, { ...init, redirect: 'follow' });

/** How long one version's download may take. */
const DOWNLOAD_MS = 60_000;

/** A version's bundle, at most `MAX_BUNDLE_BYTES`, or why it couldn't be had. */
async function download(fetch: FilesFetch, url: string): Promise<Uint8Array> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_MS) });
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
  const built = buildCatalog(readCatalogFolder(args.dir));
  if (!built.catalog) {
    throw new CliError('failed', `The catalog has ${built.problems.length} problem(s)`, {
      detail: { problems: built.problems },
    });
  }
  let review: string[] | null = null;
  let check: AddedVersion[] = [];
  if (args.base !== null) {
    const before = buildCatalog(readCatalogFolder(args.base));
    if (!before.sources) {
      throw new CliError('failed', `The base catalog has ${before.problems.length} problem(s)`, {
        detail: { problems: before.problems },
      });
    }
    ({ review, check } = catalogReview(before.sources, built.sources));
  }
  const failures: { id: string; version: string; url: string; problem: string }[] = [];
  if (args.download) {
    for (const version of check) {
      try {
        const files = readCatalogBundle(await download(fetch, version.url));
        await checkCatalogFiles(files, version);
      } catch (error) {
        const problem =
          error instanceof CatalogFilesError
            ? error.message
            : `Downloading it failed: ${error instanceof Error ? error.message : String(error)}`;
        failures.push({ id: version.id, version: version.version, url: version.url, problem });
      }
    }
  }
  if (args.outFile !== null) writeNew(args.outFile, `${JSON.stringify(built.catalog, null, 2)}\n`);
  const result = {
    plugins: built.catalog.plugins.length,
    authors: Object.keys(built.catalog.authors).length,
    ...(review === null ? {} : { review, check }),
    ...(args.download ? { failures } : {}),
    ...(args.outFile === null ? {} : { out: args.outFile }),
  };
  if (failures.length > 0) {
    throw new CliError('failed', `${failures.length} version(s) failed their check`, {
      detail: result,
    });
  }
  out.result(result, () => {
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
