// The public plugin catalog (#780; protocol section 19): a Git repository
// of JSON, one file per author and one per plugin, which WikiStow servers
// follow. Authors sign each version's hash with a key of their own, so a
// version reaches servers only if its author signed it, wherever its files
// are downloaded from. The catalog's CI builds the files into one
// `catalog.json`, which servers read; both check every signature.
import { pluginRoutes } from '@wikistow/contracts';
import { checkPlugin, PluginFolderError, type CheckedPlugin } from '@wikistow/plugin-sdk/files';
import { PluginFile, PluginId } from '@wikistow/plugin-sdk/manifest';
import { unzipSync, zipSync } from 'fflate';
import { z } from 'zod';
import { canonical, fromBase64, toBase64 } from './encoding.ts';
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
 * Build `catalog.json` from the catalog repository's files, by path from its
 * top. Only `authors/`, `plugins/` and `removed.json` are read; anything
 * else, such as its README and workflows, is left alone. `problems` lists
 * everything wrong, each naming its file; the catalog is built only when
 * there are none. Pulled plugins and versions are left out of `plugins`.
 */
export function buildCatalog(files: ReadonlyMap<string, string>): {
  catalog: Catalog | null;
  problems: string[];
} {
  const problems: string[] = [];
  const read = <T>(path: string, schema: z.ZodType<T>): T | null => {
    let json: unknown;
    try {
      json = JSON.parse(files.get(path) ?? '');
    } catch {
      problems.push(`${path} isn’t JSON.`);
      return null;
    }
    const parsed = schema.safeParse(json);
    if (parsed.success) return parsed.data;
    problems.push(`${path} isn’t valid: ${issueText(parsed.error)}`);
    return null;
  };

  const authors: Record<string, CatalogAuthor> = {};
  const pluginFiles: CatalogPluginFile[] = [];
  let removed: CatalogRemoved = { plugins: [], versions: [] };
  for (const path of [...files.keys()].sort()) {
    const author = AUTHOR_FILE.exec(path);
    const plugin = PLUGIN_FILE.exec(path);
    if (author?.[1] !== undefined) {
      const login = author[1];
      const entry = read(path, CatalogAuthor);
      if (!AuthorLogin.safeParse(login).success) {
        problems.push(`${path}: the file name must be the author’s GitHub login, in lowercase.`);
      } else if (entry) authors[login] = entry;
    } else if (plugin?.[1] !== undefined) {
      const entry = read(path, CatalogPluginFile);
      if (entry && entry.id !== plugin[1]) {
        problems.push(`${path}: its id is ${entry.id}; the file must be plugins/${entry.id}.json.`);
      } else if (entry) pluginFiles.push(entry);
    } else if (path === REMOVED_FILE) {
      removed = read(path, CatalogRemoved) ?? removed;
    } else if (path.startsWith('authors/') || path.startsWith('plugins/')) {
      problems.push(`${path}: only <name>.json files belong in ${path.split('/')[0]}/.`);
    }
  }

  const pulledPlugins = new Set(removed.plugins.map(({ id }) => id));
  const pulledVersions = new Set(removed.versions.map(({ hash }) => hash));
  const hashes = new Map<string, string>();
  const plugins: CatalogPlugin[] = [];
  for (const entry of pluginFiles) {
    const path = `plugins/${entry.id}.json`;
    const author = authors[entry.author];
    if (!author) {
      problems.push(`${path}: no authors/${entry.author}.json names its author.`);
      continue;
    }
    const numbers = new Set<string>();
    const versions: CatalogPlugin['versions'] = [];
    for (const version of entry.versions) {
      const at = `${path}, version ${version.version}`;
      if (numbers.has(version.version)) problems.push(`${at}: the version is listed twice.`);
      numbers.add(version.version);
      const other = hashes.get(version.hash);
      if (other) problems.push(`${at}: ${other} has the same hash.`);
      hashes.set(version.hash, at);
      if (!verifyCatalogVersion(author.key, entry.id, version.hash, version.signature)) {
        problems.push(`${at}: the signature isn’t ${entry.author}’s over this hash.`);
      }
      if (!pulledVersions.has(version.hash)) {
        versions.push({ ...version, url: releaseUrl(entry.repo, entry.id, version.version) });
      }
    }
    if (pulledPlugins.has(entry.id) || versions.length === 0) continue;
    versions.sort((a, b) => newestFirst(a.version, b.version));
    plugins.push({ id: entry.id, author: entry.author, repo: entry.repo, versions });
  }
  if (problems.length > 0) return { catalog: null, problems };
  plugins.sort((a, b) => (a.id < b.id ? -1 : 1));
  return { catalog: { format: CATALOG_FORMAT, authors, plugins, removed }, problems };
}

/** A version a catalog change adds, to download and check (`checkCatalogFiles`). */
export type AddedVersion = { id: string; version: string; hash: string; url: string };

/**
 * What a change from catalog `before` (null for an empty one) to `after`
 * needs: `review`, the reasons a person must review it, and `added`, the
 * versions it adds. A change that only adds versions to accepted plugins,
 * by their own authors' keys, needs no person (Scott, 2026-11-28).
 */
export function catalogReview(
  before: Catalog | null,
  after: Catalog,
): { review: string[]; added: AddedVersion[] } {
  const review: string[] = [];
  const added: AddedVersion[] = [];
  const old: Pick<Catalog, 'authors' | 'plugins' | 'removed'> = before ?? {
    authors: {},
    plugins: [],
    removed: { plugins: [], versions: [] },
  };
  for (const [login, author] of Object.entries(after.authors)) {
    const was = old.authors[login];
    if (!was) review.push(`A new author, ${login}.`);
    else if (was.key !== author.key) review.push(`${login}’s key changes.`);
    else if (was.name !== author.name) review.push(`${login}’s name changes.`);
  }
  for (const login of Object.keys(old.authors)) {
    if (!(login in after.authors)) review.push(`${login} is no longer an author.`);
  }
  const oldPlugins = new Map(old.plugins.map((plugin) => [plugin.id, plugin]));
  const newPlugins = new Map(after.plugins.map((plugin) => [plugin.id, plugin]));
  for (const plugin of after.plugins) {
    const was = oldPlugins.get(plugin.id);
    if (!was) review.push(`A new plugin, ${plugin.id}.`);
    else if (was.author !== plugin.author) review.push(`${plugin.id}’s author changes.`);
    else if (was.repo !== plugin.repo) review.push(`${plugin.id}’s repository changes.`);
    const had = new Set(was?.versions.map(({ hash }) => hash));
    for (const version of plugin.versions) {
      if (!had.has(version.hash)) {
        added.push({
          id: plugin.id,
          version: version.version,
          hash: version.hash,
          url: version.url,
        });
      }
    }
    const kept = new Set(plugin.versions.map(({ hash }) => hash));
    if (was?.versions.some(({ hash }) => !kept.has(hash))) {
      review.push(`${plugin.id} loses a version.`);
    }
  }
  for (const id of oldPlugins.keys()) {
    if (!newPlugins.has(id)) review.push(`${id} leaves the catalog.`);
  }
  if (JSON.stringify(old.removed) !== JSON.stringify(after.removed)) {
    review.push('removed.json changes.');
  }
  return { review, added };
}

/** A version's zip or files can't be taken; the message says why. */
export class CatalogFilesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CatalogFilesError';
  }
}

/**
 * A version's files from its zip, within the library's limits: at most 500
 * files and 10 MB unpacked, each path one a library plugin can have, so no
 * way out of the folder. Folders are left out. The sizes the zip claims are
 * checked before anything is unpacked, and the sizes unpacked after.
 */
export function readCatalogZip(bytes: Uint8Array): Map<string, Uint8Array> {
  let count = 0;
  let claimed = 0;
  let refusal: string | null = null;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, {
      filter: (file) => {
        if (file.name.endsWith('/')) return false;
        count += 1;
        claimed += file.originalSize;
        if (count > MAX_VERSION_FILES) refusal = `It holds over ${MAX_VERSION_FILES} files.`;
        else if (claimed > MAX_VERSION_BYTES) refusal = 'It holds over 10 MB.';
        else if (!PluginFile.max(200).safeParse(file.name).success) {
          refusal = `${file.name} isn’t a path a library plugin can have.`;
        }
        return refusal === null;
      },
    });
  } catch (cause) {
    throw new CatalogFilesError(`The zip can’t be read: ${String(cause)}`);
  }
  if (refusal !== null) throw new CatalogFilesError(refusal);
  const files = new Map(Object.entries(entries));
  if (files.size !== count) throw new CatalogFilesError('A file is listed twice.');
  const size = [...files.values()].reduce((total, data) => total + data.length, 0);
  if (size > MAX_VERSION_BYTES) throw new CatalogFilesError('It holds over 10 MB.');
  return files;
}

/** A version's files as the zip a release attaches (`readCatalogZip` reads it back). */
export const catalogZip = (files: ReadonlyMap<string, Uint8Array>) =>
  zipSync(Object.fromEntries(files), { level: 9 });

/**
 * Check a version's files against its catalog entry: a built plugin within
 * the library's limits, of that ID and version, hashing to its hash.
 */
export async function checkCatalogFiles(
  files: ReadonlyMap<string, Uint8Array>,
  entry: { id: string; version: string; hash: string },
): Promise<CheckedPlugin> {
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
