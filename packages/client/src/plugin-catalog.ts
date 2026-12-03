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
 * Where a version's files are: the bundle `<id>-<version>.json`
 * (`catalogBundle`) attached to the release tagged `<version>` in the
 * plugin's repository.
 */
export const releaseUrl = (repo: string, id: string, version: string) =>
  `https://github.com/${repo}/releases/download/${version}/${id}-${version}.json`;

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
    // A plugin the built catalog left out, every version pulled, that it lists again.
    const listed = (sources: CatalogSources, versions: readonly CatalogVersion[]) =>
      versions.some(({ hash }) => shown(sources, id, hash));
    if (was && !listed(old, was.versions)) {
      // Only versions of listed plugins pass without a person.
      if (listed(after, plugin.versions)) review.push(`${id} is listed again.`);
      else if (plugin.versions.some(({ hash }) => !had.has(hash))) {
        review.push(`${id}, which isn’t listed, gains a version.`);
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

/** A version's bundle or files can't be taken; the message says why. */
export class CatalogFilesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogFilesError';
  }
}

/**
 * How catalog downloads fetch: one request, redirects not followed, so
 * `downloadCapped` can hold each hop to https. Tests pass their own.
 */
export type CatalogFetch = (url: string, init: RequestInit) => Promise<Response>;

/** The platform's fetch, one request at a time: a redirect comes back as itself. */
export const fetchOnce: CatalogFetch = (url, init) =>
  globalThis.fetch(url, { ...init, redirect: 'manual' });

/** The most redirects a download follows: GitHub sends release files from another host. */
export const MAX_REDIRECTS = 5;

/**
 * The bytes at `url`, at most `max`, within `ms`, every hop https and at
 * most `MAX_REDIRECTS` of them, or a `CatalogFilesError` saying why not.
 * A fetch that fails, the time running out, or a Location that isn't a URL
 * throws as it is. Servers following the catalog and the CLI checking it download alike.
 */
export async function downloadCapped(
  fetch: CatalogFetch,
  url: string,
  { max, ms }: { max: number; ms: number },
): Promise<Uint8Array> {
  // Whole milliseconds, at least one, as AbortSignal.timeout takes them.
  const signal = AbortSignal.timeout(Math.max(1, Math.floor(ms)));
  let at = url;
  let response: Response;
  for (let hops = 0; ; hops += 1) {
    if (new URL(at).protocol !== 'https:') {
      throw new CatalogFilesError('It isn’t at an https address.');
    }
    response = await fetch(at, { signal, redirect: 'manual' });
    const location = response.headers.get('location');
    if (response.status < 300 || response.status > 399 || location === null) break;
    await response.body?.cancel();
    if (hops >= MAX_REDIRECTS) throw new CatalogFilesError('It redirects too many times.');
    at = new URL(location, at).href;
  }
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
    if (size > max) {
      await reader.cancel();
      throw new CatalogFilesError(`It is over ${max} bytes.`);
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  return all;
}

const OVER_SIZE = `It holds over ${MAX_VERSION_BYTES / (1024 * 1024)} MB.`;
const OVER_COUNT = `It holds over ${MAX_VERSION_FILES} files.`;
const BAD_PATH = (path: string) => `${path} isn’t a path a library plugin can have.`;
const isPath = (path: string) => PluginFile.max(MAX_PATH).safeParse(path).success;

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

/** A version's bundle's format: the release asset holding its files. */
export const BUNDLE_FORMAT = 1;

/** The most characters a bundle's path may have. */
const MAX_PATH = 200;

/**
 * The most a bundle `catalogBundle` writes may be, in bytes: 10 MB of files
 * in base64url, each file rounding up by two characters at most, 500 paths of
 * 200 characters, and the JSON around them, with no spaces. Readers refuse
 * a larger one before parsing it, and need download no more.
 */
export const MAX_BUNDLE_BYTES =
  Math.floor((4 * MAX_VERSION_BYTES + 2 * MAX_VERSION_FILES) / 3) +
  MAX_VERSION_FILES * (MAX_PATH + '{"path":"","data":""}'.length) +
  (MAX_VERSION_FILES - 1) +
  '{"format":1,"files":[]}\n'.length;

/** `<id>-<version>.json`: a version's files, each its path and its bytes in base64url. */
const Bundle = z.strictObject({
  format: z.literal(BUNDLE_FORMAT),
  files: z
    .array(z.strictObject({ path: PluginFile.max(MAX_PATH), data: z.string() }))
    .min(1)
    .max(MAX_VERSION_FILES),
});

/**
 * A version's files from its bundle (`catalogBundle`), within the library's
 * limits (`checkFileSet`). Strict JSON in UTF-8: no member twice, no other
 * property, each file's bytes in strict base64url and each path once. It
 * holds plain bytes, nothing packed, so what it says is what it holds.
 */
export function readCatalogBundle(bytes: Uint8Array): Map<string, Uint8Array> {
  const fail = (message: string): never => {
    throw new CatalogFilesError(message);
  };
  if (bytes.length > MAX_BUNDLE_BYTES) {
    fail(`It is over ${MAX_BUNDLE_BYTES} bytes, more than 10 MB of files can be.`);
  }
  let text = '';
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    fail('It isn’t UTF-8 text.');
  }
  let parsed: ReturnType<typeof parseJsonText> = { value: undefined, defects: [] };
  try {
    parsed = parseJsonText(text);
  } catch {
    fail('It isn’t JSON.');
  }
  const defect = parsed.defects[0]?.problem;
  if (defect !== undefined) {
    fail(
      {
        'duplicate-member': 'It isn’t strict JSON: a member is named twice.',
        'ill-formed-string': 'It isn’t strict JSON: a string holds a broken character.',
        'number-token': 'It isn’t strict JSON: a number isn’t a plain safe integer.',
        'non-finite': 'It isn’t strict JSON: a number is too large to read.',
      }[defect],
    );
  }
  const bundle = Bundle.safeParse(parsed.value);
  if (!bundle.success) {
    const path = bundle.error.issues[0]?.path ?? [];
    const file = path[0] === 'files' && typeof path[1] === 'number' ? path[1] : null;
    return fail(
      file === null
        ? `It isn’t a plugin bundle: ${issueText(bundle.error)}`
        : `File ${file + 1} isn’t one a library plugin can have: ${issueText(bundle.error)}`,
    );
  }
  const files = new Map<string, Uint8Array>();
  for (const { path, data } of bundle.data.files) {
    if (files.has(path)) fail(`${path} is in it twice.`);
    let contents: Uint8Array = new Uint8Array(0);
    try {
      contents = fromBase64(data);
    } catch {
      fail(`${path}’s data isn’t base64url.`);
    }
    if (toBase64(contents) !== data) fail(`${path}’s data isn’t strict base64url.`);
    files.set(path, contents);
  }
  checkFileSet(files);
  return files;
}

/** A version's files as the bundle a release attaches (`readCatalogBundle` reads it back). */
export function catalogBundle(files: ReadonlyMap<string, Uint8Array>): string {
  const sorted = [...files.keys()].sort();
  const entries = sorted.map((path) => ({
    path,
    data: toBase64(files.get(path) ?? new Uint8Array(0)),
  }));
  return `${JSON.stringify({ format: BUNDLE_FORMAT, files: entries })}\n`;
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
