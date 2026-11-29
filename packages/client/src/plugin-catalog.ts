// The public plugin catalog (#780; protocol section 19): a Git repository
// of JSON, one file per author and one per plugin, which WikiStow servers
// follow. Authors sign each version's hash with a key of their own, so a
// version reaches servers only if its author signed it, wherever its files
// are downloaded from. The catalog's CI builds the files into one
// `catalog.json`, which servers read; both check every signature.
import { pluginRoutes } from '@wikistow/contracts';
import {
  checkPlugin,
  folderNamed,
  PluginFolderError,
  type CheckedPlugin,
} from '@wikistow/plugin-sdk/files';
import { PluginFile, PluginId } from '@wikistow/plugin-sdk/manifest';
import { inflateSync, Zip, ZipDeflate } from 'fflate';
import { z } from 'zod';
import { canonical, fromBase64, toBase64 } from './encoding.ts';
import { parseJsonText } from './json.ts';
import { sodium } from './sodium.ts';

/** The built catalog's format. A server refuses a catalog of any other. */
export const CATALOG_FORMAT = 1;

/** What an author signs for each version (protocol section 3.5). */
const VERSION_DOMAIN = 'plugin-catalog-version/v1';

const { MAX_SCRIPT_BYTES, MAX_VERSION_BYTES, MAX_VERSION_FILES } = pluginRoutes;

/** A version's hash: hex SHA-256 over its files (`pluginHash` in the SDK). */
const PluginHash = z.string().regex(/^[0-9a-f]{64}$/);

/** Strict unpadded base64url of exactly `length` bytes, so each value has one spelling. */
const bytesOf = (length: number) =>
  z.string().refine((text) => {
    try {
      const bytes = fromBase64(text);
      return bytes.length === length && toBase64(bytes) === text;
    } catch {
      return false;
    }
  }, `Not ${length} bytes of base64url`);

/** An author's public key: Ed25519, 32 bytes, base64url. */
export const AuthorKey = bytesOf(sodium.crypto_sign_PUBLICKEYBYTES);
/** An author's signature over one version: Ed25519, 64 bytes, base64url. */
export const VersionSignature = bytesOf(sodium.crypto_sign_BYTES);

/**
 * A GitHub login in lowercase, as GitHub matches them: the author's file
 * name, and who opens their pull requests.
 */
export const AuthorLogin = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/, 'A GitHub login, in lowercase');

/** A GitHub repository, as `owner/name`, whose releases hold a plugin's versions. */
export const CatalogRepo = z
  .string()
  .regex(
    /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}\/(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/,
    'A GitHub repository, as owner/name',
  );

/**
 * A catalog version: `x.y.z`, as the manifest's `version` and the release's
 * tag. No prerelease suffix: everything in the catalog is a release.
 */
export const CatalogVersionNumber = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/, 'A version as x.y.z');

const Reason = z.string().min(1).max(500);

/** `authors/<login>.json`: who an author is and the key they sign with. */
export const CatalogAuthor = z.strictObject({
  name: z.string().min(1).max(80),
  key: AuthorKey,
});
export type CatalogAuthor = z.infer<typeof CatalogAuthor>;

/** One version in a plugin's file. */
export const CatalogVersion = z.strictObject({
  version: CatalogVersionNumber,
  hash: PluginHash,
  signature: VersionSignature,
});
export type CatalogVersion = z.infer<typeof CatalogVersion>;

/** `plugins/<id>.json`: a plugin, whose author and repository, and its versions. */
export const CatalogPluginFile = z.strictObject({
  id: PluginId,
  author: AuthorLogin,
  repo: CatalogRepo,
  versions: z.array(CatalogVersion).min(1).max(500),
});
export type CatalogPluginFile = z.infer<typeof CatalogPluginFile>;

/** `removed.json`: what the catalog's maintainers pulled, and why. */
export const CatalogRemoved = z.strictObject({
  plugins: z.array(z.strictObject({ id: PluginId, reason: Reason })).max(10_000),
  versions: z.array(z.strictObject({ id: PluginId, hash: PluginHash, reason: Reason })).max(10_000),
});
export type CatalogRemoved = z.infer<typeof CatalogRemoved>;

/**
 * `catalog.json`, which the catalog's CI builds from its files and servers
 * read. Loose, so a server keeps reading a catalog that gains fields; a
 * change it couldn't read moves `format`.
 */
export const Catalog = z.object({
  format: z.literal(CATALOG_FORMAT),
  authors: z.record(AuthorLogin, z.object(CatalogAuthor.shape)),
  /** By ID. Each one's versions newest first, with where to download each. */
  plugins: z.array(
    z.object({
      id: PluginId,
      author: AuthorLogin,
      repo: CatalogRepo,
      versions: z
        .array(z.object({ ...CatalogVersion.shape, url: z.url({ protocol: /^https$/ }) }))
        .min(1),
    }),
  ),
  removed: z.object({
    plugins: z.array(z.object({ id: PluginId, reason: Reason })),
    versions: z.array(z.object({ id: PluginId, hash: PluginHash, reason: Reason })),
  }),
});
export type Catalog = z.infer<typeof Catalog>;
export type CatalogPlugin = Catalog['plugins'][number];

/** A new author key: the public half for `authors/<login>.json`, the secret half to keep. */
export function makeAuthorKey(): { key: string; secretKey: string } {
  const pair = sodium.crypto_sign_keypair();
  return { key: toBase64(pair.publicKey), secretKey: toBase64(pair.privateKey) };
}

/** The public key of an author's secret key, or null if it isn't one. */
export function authorKeyOf(secretKey: string): string | null {
  try {
    const bytes = fromBase64(secretKey);
    if (bytes.length !== sodium.crypto_sign_SECRETKEYBYTES) return null;
    const seed = sodium.crypto_sign_ed25519_sk_to_seed(bytes);
    const pair = sodium.crypto_sign_seed_keypair(seed);
    // A secret key holds its public half; one that doesn't match isn't whole.
    return toBase64(pair.privateKey) === secretKey ? toBase64(pair.publicKey) : null;
  } catch {
    return null;
  }
}

const versionMessage = (id: string, hash: string) => canonical(VERSION_DOMAIN, [id, hash]);

/** An author's signature over version `hash` of plugin `id`. */
export function signCatalogVersion(secretKey: string, id: string, hash: string): string {
  return toBase64(sodium.crypto_sign_detached(versionMessage(id, hash), fromBase64(secretKey)));
}

/** Whether `signature` is `key`'s over version `hash` of plugin `id`. */
export function verifyCatalogVersion(
  key: string,
  id: string,
  hash: string,
  signature: string,
): boolean {
  try {
    return sodium.crypto_sign_verify_detached(
      fromBase64(signature),
      versionMessage(id, hash),
      fromBase64(key),
    );
  } catch {
    return false;
  }
}

/**
 * Where a version's files are: the zip `<id>-<version>.zip` attached to the
 * release tagged `<version>` in the plugin's repository.
 */
export const releaseUrl = (repo: string, id: string, version: string) =>
  `https://github.com/${repo}/releases/download/${version}/${id}-${version}.zip`;

/** Compare `x.y.z` versions, newest first. */
const newestFirst = (a: string, b: string) => {
  const [x, y] = [a, b].map((version) => version.split('.').map(Number));
  for (let i = 0; i < 3; i += 1) {
    const step = (y?.[i] ?? 0) - (x?.[i] ?? 0);
    if (step !== 0) return step;
  }
  return 0;
};

const AUTHOR_FILE = /^authors\/([^/]+)\.json$/;
const PLUGIN_FILE = /^plugins\/([^/]+)\.json$/;
const REMOVED_FILE = 'removed.json';

const issueText = (error: z.ZodError) => {
  const issue = error.issues[0];
  return `${issue?.path.join('.') || 'it'}: ${issue?.message ?? 'not valid'}`;
};

/**
 * The catalog repository's files, read and checked by `buildCatalog`, before
 * anything pulled is left out: what `catalogReview` compares.
 */
export type CatalogSources = {
  readonly authors: ReadonlyMap<string, CatalogAuthor>;
  readonly plugins: ReadonlyMap<string, CatalogPluginFile>;
  readonly removed: CatalogRemoved;
};

/**
 * Sources `buildCatalog` checked with no problems, each with its contents
 * as checked: `catalogReview` takes no others, and none changed since.
 */
const checkedSources = new WeakMap<CatalogSources, string>();

const sourcesText = (sources: CatalogSources) =>
  JSON.stringify([[...sources.authors], [...sources.plugins], sources.removed]);

/** Whether a version is in the built catalog: neither it nor its plugin pulled. */
const shown = (sources: CatalogSources, id: string, hash: string) =>
  !sources.removed.plugins.some((pulled) => pulled.id === id) &&
  !sources.removed.versions.some((pulled) => pulled.id === id && pulled.hash === hash);

/**
 * Build `catalog.json` from the catalog repository's files, by path from its
 * top. Only `authors/`, `plugins/` and `removed.json` are read; anything
 * else, such as its README and workflows, is left alone. `problems` lists
 * everything wrong, each naming its file; the catalog and its `sources` are
 * built only when there are none. Pulled plugins and versions are left out
 * of the catalog's `plugins`, and kept in `sources`.
 */
export function buildCatalog(
  files: ReadonlyMap<string, string>,
):
  | { catalog: Catalog; sources: CatalogSources; problems: [] }
  | { catalog: null; sources: null; problems: string[] } {
  const problems: string[] = [];
  const read = <T>(path: string, schema: z.ZodType<T>): T | null => {
    let parsed: ReturnType<typeof parseJsonText>;
    try {
      parsed = parseJsonText(files.get(path) ?? '');
    } catch {
      problems.push(`${path} isn’t JSON.`);
      return null;
    }
    if (parsed.defects.some(({ problem }) => problem === 'duplicate-member')) {
      problems.push(`${path} names a member twice.`);
      return null;
    }
    if (parsed.defects.some(({ problem }) => problem === 'ill-formed-string')) {
      problems.push(`${path} holds a broken character.`);
      return null;
    }
    const checked = schema.safeParse(parsed.value);
    if (checked.success) return checked.data;
    problems.push(`${path} isn’t valid: ${issueText(checked.error)}`);
    return null;
  };

  const authors = new Map<string, CatalogAuthor>();
  const pluginFiles = new Map<string, CatalogPluginFile>();
  let removed: CatalogRemoved = { plugins: [], versions: [] };
  for (const path of [...files.keys()].sort()) {
    const author = AUTHOR_FILE.exec(path);
    const plugin = PLUGIN_FILE.exec(path);
    if (author?.[1] !== undefined) {
      const login = author[1];
      const entry = read(path, CatalogAuthor);
      if (!AuthorLogin.safeParse(login).success) {
        problems.push(`${path}: the file name must be the author’s GitHub login, in lowercase.`);
      } else if (entry) authors.set(login, entry);
    } else if (plugin?.[1] !== undefined) {
      const entry = read(path, CatalogPluginFile);
      if (entry && entry.id !== plugin[1]) {
        problems.push(`${path}: its id is ${entry.id}; the file must be plugins/${entry.id}.json.`);
      } else if (entry) pluginFiles.set(entry.id, entry);
    } else if (path === REMOVED_FILE) {
      removed = read(path, CatalogRemoved) ?? removed;
    } else if (path.startsWith('authors/') || path.startsWith('plugins/')) {
      problems.push(`${path}: only <name>.json files belong in ${path.split('/')[0]}/.`);
    }
  }

  // Every version's hash, with where it is listed and whose it is.
  const hashes = new Map<string, { at: string; id: string }>();
  for (const entry of pluginFiles.values()) {
    const path = `plugins/${entry.id}.json`;
    const author = authors.get(entry.author);
    if (!author) problems.push(`${path}: no authors/${entry.author}.json names its author.`);
    const numbers = new Set<string>();
    for (const version of entry.versions) {
      const at = `${path}, version ${version.version}`;
      if (numbers.has(version.version)) problems.push(`${at}: the version is listed twice.`);
      numbers.add(version.version);
      const other = hashes.get(version.hash);
      if (other) problems.push(`${at}: ${other.at} has the same hash.`);
      else hashes.set(version.hash, { at, id: entry.id });
      if (author && !verifyCatalogVersion(author.key, entry.id, version.hash, version.signature)) {
        problems.push(`${at}: the signature isn’t ${entry.author}’s over this hash.`);
      }
    }
  }
  for (const { id, hash } of removed.versions) {
    const owner = hashes.get(hash);
    if (owner && owner.id !== id) {
      problems.push(`${REMOVED_FILE}: ${hash} is a version of ${owner.id}, not of ${id}.`);
    }
  }
  if (problems.length > 0) return { catalog: null, sources: null, problems };

  const pulledPlugins = new Set(removed.plugins.map(({ id }) => id));
  const pulledVersions = new Set(removed.versions.map(({ id, hash }) => `${id} ${hash}`));
  const plugins: CatalogPlugin[] = [];
  for (const id of [...pluginFiles.keys()].sort()) {
    const entry = pluginFiles.get(id);
    if (!entry || pulledPlugins.has(id)) continue;
    const versions = entry.versions
      .filter(({ hash }) => !pulledVersions.has(`${id} ${hash}`))
      .map((version) => ({ ...version, url: releaseUrl(entry.repo, id, version.version) }))
      .sort((a, b) => newestFirst(a.version, b.version));
    if (versions.length === 0) continue;
    plugins.push({ id, author: entry.author, repo: entry.repo, versions });
  }
  const sources: CatalogSources = { authors, plugins: pluginFiles, removed };
  checkedSources.set(sources, sourcesText(sources));
  const catalog: Catalog = {
    format: CATALOG_FORMAT,
    authors: Object.fromEntries([...authors].sort(([a], [b]) => (a < b ? -1 : 1))),
    plugins,
    removed,
  };
  return { catalog, sources, problems: [] };
}

/** A version a catalog change adds, to download and check (`checkCatalogFiles`). */
export type AddedVersion = { id: string; version: string; hash: string; url: string };

/**
 * What a change from the catalog repository's `before` (null for an empty
 * one) to `after` needs, both as `buildCatalog` checked them: `review`, the
 * reasons a person must review it, and `check`, the versions to download
 * and check: every version the built catalog lists after it whose files
 * servers wouldn't have had before, as new, renumbered, moved to another
 * repository, or no longer pulled. A change that only adds versions to plugins
 * already listed, signed with their authors' keys as they were, needs no
 * person (Scott, 2026-11-28). Pulled plugins are compared too, so a change
 * to one is never hidden by its being pulled.
 */
export function catalogReview(
  before: CatalogSources | null,
  after: CatalogSources,
): { review: string[]; check: AddedVersion[] } {
  for (const sources of before ? [before, after] : [after]) {
    if (checkedSources.get(sources) !== sourcesText(sources)) {
      throw new Error('Sources buildCatalog didn’t check, or changed since');
    }
  }
  const review: string[] = [];
  const check: AddedVersion[] = [];
  const old: CatalogSources = before ?? {
    authors: new Map(),
    plugins: new Map(),
    removed: { plugins: [], versions: [] },
  };
  for (const [login, author] of after.authors) {
    const was = old.authors.get(login);
    if (!was) review.push(`A new author, ${login}.`);
    else {
      if (was.key !== author.key) review.push(`${login}’s key changes.`);
      if (was.name !== author.name) review.push(`${login}’s name changes.`);
    }
  }
  for (const login of old.authors.keys()) {
    if (!after.authors.has(login)) review.push(`${login} is no longer an author.`);
  }
  for (const [id, plugin] of after.plugins) {
    const was = old.plugins.get(id);
    if (!was) review.push(`A new plugin, ${id}.`);
    else {
      if (was.author !== plugin.author) review.push(`${id}’s author changes.`);
      if (was.repo !== plugin.repo) review.push(`${id}’s repository changes.`);
    }
    const had = new Map(was?.versions.map((version) => [version.hash, version]));
    for (const version of plugin.versions) {
      const earlier = had.get(version.hash);
      if (earlier && earlier.version !== version.version) {
        review.push(`${id}’s version ${earlier.version} becomes ${version.version}.`);
      } else if (earlier && earlier.signature !== version.signature) {
        review.push(`${id} ${version.version}’s signature changes.`);
      }
      // Whatever servers would now download: what is new, renumbered,
      // elsewhere, or no longer pulled.
      const fresh =
        !earlier ||
        earlier.version !== version.version ||
        was?.repo !== plugin.repo ||
        !shown(old, id, version.hash);
      if (fresh && shown(after, id, version.hash)) {
        const url = releaseUrl(plugin.repo, id, version.version);
        check.push({ id, version: version.version, hash: version.hash, url });
      }
    }
    const kept = new Set(plugin.versions.map(({ hash }) => hash));
    if (was?.versions.some(({ hash }) => !kept.has(hash))) review.push(`${id} loses a version.`);
  }
  for (const id of old.plugins.keys()) {
    if (!after.plugins.has(id)) review.push(`${id} leaves the catalog.`);
  }
  if (JSON.stringify(old.removed) !== JSON.stringify(after.removed)) {
    review.push(`${REMOVED_FILE} changes.`);
  }
  return { review, check };
}

/** A version's zip or files can't be taken; the message says why. */
export class CatalogFilesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogFilesError';
  }
}

const OVER_SIZE = `It holds over ${MAX_VERSION_BYTES / (1024 * 1024)} MB.`;
const OVER_COUNT = `It holds over ${MAX_VERSION_FILES} files.`;
const BAD_PATH = (path: string) => `${path} isn’t a path a library plugin can have.`;
const isPath = (path: string) => PluginFile.max(200).safeParse(path).success;

const joined = (chunks: readonly Uint8Array[]) => {
  const all = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
};

/**
 * Whether `files` can be a library version: at most 500 files and 10 MB,
 * each path one a library plugin can have, so none leads out of the
 * folder, and none also a folder of another (`checkUpload`'s rules).
 */
function checkFileSet(files: ReadonlyMap<string, Uint8Array>) {
  if (files.size > MAX_VERSION_FILES) throw new CatalogFilesError(OVER_COUNT);
  let size = 0;
  for (const [path, data] of files) {
    if (!isPath(path)) throw new CatalogFilesError(BAD_PATH(path));
    size += data.length;
  }
  if (size > MAX_VERSION_BYTES) throw new CatalogFilesError(OVER_SIZE);
  const folder = folderNamed([...files.keys()]);
  if (folder !== undefined) throw new CatalogFilesError(`${folder} is a file and a folder.`);
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

const crc32 = (bytes: Uint8Array) => {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

/** The most entries a version's zip may list, folders included. */
const MAX_ZIP_ENTRIES = 2 * MAX_VERSION_FILES;
/** A Unix file's type, in the high half of a zip entry's external attributes. */
const UNIX_TYPE = 0xf000;
const UNIX_FILE = 0x8000;
const UNIX_FOLDER = 0x4000;

type ZipEntry = {
  name: string;
  method: number;
  crc: number;
  compressed: number;
  size: number;
  offset: number;
};

/**
 * A version's files from its zip, within the library's limits
 * (`checkFileSet`). It is read from its central directory, which must be
 * whole and end the file: every entry's type, sizes and place come from
 * there, and each one's local header must agree. Folders are left out;
 * links and other special files, encrypted, ZIP64 and multi-part zips,
 * and methods but stored and deflated are refused. The sizes it claims are
 * checked against the limits before anything is unpacked, and each entry
 * is unpacked into room for one byte more than it claims, so it never
 * holds more than the limit, and an entry that isn't the size or checksum
 * it claims is refused.
 */
export function readCatalogZip(bytes: Uint8Array): Map<string, Uint8Array> {
  const fail = (message: string): never => {
    throw new CatalogFilesError(message);
  };
  const notZip = () => fail('It isn’t a zip of a plugin’s files.');
  const broken = (why: string) => fail(`The zip can’t be read: ${why}.`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) =>
    at + 2 <= bytes.length ? view.getUint16(at, true) : broken('cut short');
  const u32 = (at: number) =>
    at + 4 <= bytes.length ? view.getUint32(at, true) : broken('cut short');
  const ascii = (at: number, length: number) => {
    if (at + length > bytes.length) broken('cut short');
    const part = bytes.subarray(at, at + length);
    // Every path a library plugin can have is ASCII.
    return part.every((byte) => byte >= 0x20 && byte < 0x7f) ? String.fromCharCode(...part) : null;
  };

  // The end of central directory record, with nothing after it but its comment.
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at -= 1) {
    if (
      view.getUint32(at, true) === 0x06054b50 &&
      at + 22 + view.getUint16(at + 20, true) === bytes.length
    ) {
      end = at;
      break;
    }
  }
  if (end < 0) notZip();
  const listed = u16(end + 10);
  const directorySize = u32(end + 12);
  const directoryAt = u32(end + 16);
  if (u16(end + 4) !== 0 || u16(end + 6) !== 0 || u16(end + 8) !== listed) {
    broken('it is in parts');
  }
  if (listed === 0xffff || directorySize === 0xffffffff || directoryAt === 0xffffffff) {
    broken('ZIP64 isn’t taken');
  }
  if (listed > MAX_ZIP_ENTRIES) fail(OVER_COUNT);
  if (directoryAt + directorySize !== end) broken('its directory isn’t where it says');

  const entries: ZipEntry[] = [];
  const names = new Set<string>();
  let count = 0;
  let claimed = 0;
  let at = directoryAt;
  for (let i = 0; i < listed; i += 1) {
    if (u32(at) !== 0x02014b50) broken('its directory is damaged');
    const host = u16(at + 4) >> 8;
    const flags = u16(at + 8);
    const method = u16(at + 10);
    const entry = {
      method,
      crc: u32(at + 16),
      compressed: u32(at + 20),
      size: u32(at + 24),
      offset: u32(at + 42),
    };
    const nameLength = u16(at + 28);
    const name =
      ascii(at + 46, nameLength) ?? fail('A file’s name isn’t one a library plugin can have.');
    const mode = u32(at + 38) >>> 16;
    at += 46 + nameLength + u16(at + 30) + u16(at + 32);
    if (at > end) broken('its directory is damaged');
    if (names.has(name)) fail(`${name} is in it twice.`);
    names.add(name);
    if (flags & 1) fail(`${name} is encrypted.`);
    const type = host === 3 ? mode & UNIX_TYPE : 0;
    if (name.endsWith('/')) {
      if ((type !== 0 && type !== UNIX_FOLDER) || entry.size !== 0)
        broken(`${name} isn’t a folder`);
      continue;
    }
    if (type !== 0 && type !== UNIX_FILE) fail(`${name} is a link or special file, not a file.`);
    if (method !== 0 && method !== 8) fail(`${name} is packed in a way this app doesn’t read.`);
    if (method === 0 && entry.compressed !== entry.size) broken(`${name} isn’t the size it says`);
    if (!isPath(name)) fail(BAD_PATH(name));
    count += 1;
    claimed += entry.size;
    if (count > MAX_VERSION_FILES) fail(OVER_COUNT);
    if (claimed > MAX_VERSION_BYTES) fail(OVER_SIZE);
    entries.push({ name, ...entry });
  }
  if (at !== end) broken('its directory isn’t the size it says');

  // Each entry's data, from its local header, ending before the next entry starts.
  const placed = [...entries].sort((x, y) => x.offset - y.offset);
  const files = new Map<string, Uint8Array>();
  for (const [i, entry] of placed.entries()) {
    const { name, offset } = entry;
    if (u32(offset) !== 0x04034b50) broken(`${name} isn’t where its directory says`);
    if (u16(offset + 8) !== entry.method || ascii(offset + 30, u16(offset + 26)) !== name) {
      broken(`${name}’s header doesn’t match its directory`);
    }
    const start = offset + 30 + u16(offset + 26) + u16(offset + 28);
    const stop = start + entry.compressed;
    if (stop > (placed[i + 1]?.offset ?? directoryAt))
      broken(`${name} overlaps what comes after it`);
    const data = bytes.subarray(start, stop);
    let file: Uint8Array;
    if (entry.method === 0) file = data.slice();
    else {
      try {
        file = inflateSync(data, { out: new Uint8Array(entry.size + 1) });
      } catch (cause) {
        return broken(`${name}: ${String(cause)}`);
      }
    }
    if (file.length !== entry.size)
      fail(`${name} isn’t the size the zip says, ${entry.size} bytes.`);
    if (crc32(file) !== entry.crc) broken(`${name} is damaged`);
    files.set(name, file);
  }
  if (files.size === 0) notZip();
  checkFileSet(files);
  return files;
}

/** A version's files as the zip a release attaches (`readCatalogZip` reads it back). */
export function catalogZip(files: ReadonlyMap<string, Uint8Array>): Uint8Array {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(chunk);
  });
  for (const path of [...files.keys()].sort()) {
    const entry = new ZipDeflate(path, { level: 9 });
    zip.add(entry);
    entry.push(files.get(path) ?? new Uint8Array(0), true);
  }
  zip.end();
  return joined(chunks);
}

/**
 * Check a version's files against its catalog entry: within the library's
 * limits (`checkFileSet`), a built plugin of that ID and version whose
 * script is at most 1 MB, hashing to its hash.
 */
export async function checkCatalogFiles(
  files: ReadonlyMap<string, Uint8Array>,
  entry: { id: string; version: string; hash: string },
): Promise<CheckedPlugin> {
  checkFileSet(files);
  const plugin = await checkPlugin(files).catch((error: unknown) => {
    throw error instanceof PluginFolderError ? new CatalogFilesError(error.message) : error;
  });
  const { manifest } = plugin;
  if (manifest.id !== entry.id) {
    throw new CatalogFilesError(`Its manifest’s id is ${manifest.id}, not ${entry.id}.`);
  }
  if (manifest.version !== entry.version) {
    throw new CatalogFilesError(
      `Its manifest’s version is ${manifest.version}, not ${entry.version}.`,
    );
  }
  if (manifest.script && (files.get(manifest.script)?.length ?? 0) > MAX_SCRIPT_BYTES) {
    throw new CatalogFilesError('Its script is over 1 MB.');
  }
  if (plugin.hash !== entry.hash) {
    throw new CatalogFilesError(`Its files hash to ${plugin.hash}, not ${entry.hash}.`);
  }
  return plugin;
}
