import {
  approvedPlugins,
  pluginOperations,
  type ClientContext,
  type PluginApproval,
} from '@wikistow/client';
import { pluginRoutes, type PluginUploadFile } from '@wikistow/contracts';
import { checkPlugin, noManifest } from '@wikistow/plugin-sdk/files';
import { MANIFEST_FILE, type Manifest } from '@wikistow/plugin-sdk/manifest';
import { libraryRequest as requestFor, offStill } from '@wikistow/client/plugin-manage';
import {
  OtherFiles,
  OtherVisibility,
  uploadVersion,
  type ShownVisibility,
} from '@wikistow/client/workshop';
import { keepPreviousData, queryOptions } from '@tanstack/react-query';
import { ApiError } from '@wikistow/client/api';
import { z } from 'zod';
import { api } from '../api';
import { keptValue, type KeptValue } from '../shell/kept-value';
import { vaultStore, type VaultState } from '../vault/store';
import { tabSafeMode } from './safe-mode';
import { developmentStore } from './development';
import {
  inFrontOfLibrary,
  type AppPluginStore,
  type LibraryRequest,
  type PluginListing,
  type PluginRef,
  type PluginStore,
  type Unavailable,
} from './store';
import { bytes as formatBytes } from '../lib/format';
import { i18n } from '../i18n';

/** What the library says went wrong, in the language shown. */
const said = i18n.getFixedT(null, 'plugins', 'library');

/** What every library query's key starts with, to show the library afresh after a change. */
export const LIBRARY_KEY = ['plugin-library'];

/** What the listing's keys start with, to show the plugins listed afresh before the rest. */
export const LIBRARY_LIST_KEY = [...LIBRARY_KEY, 'list'];

/** The listing's `have`: the hashes the person approved, so the Only me plugins they installed stay listed. */
const have = (approvals: readonly PluginApproval[]) =>
  pluginRoutes.haveQuery(approvals.map(({ hash }) => hash));

const listLibrary = async (approvals: readonly PluginApproval[]) =>
  (
    await api.call(pluginRoutes.listPlugins, {
      query: { have: have(approvals), manifest: pluginRoutes.MANIFEST_READ },
    })
  ).plugins;

/**
 * The server's plugin library (ADR 0002) as the person in `ctx` may see it
 * (ADR 0004): every plugin, newest version first. Keyed by the hashes they
 * approved, so it is listed again as those change, showing the last
 * listing meanwhile.
 */
export const libraryQuery = (ctx: ClientContext) => {
  const approvals = pluginOperations.listPluginApprovals(ctx);
  return queryOptions({
    queryKey: [...LIBRARY_LIST_KEY, have(approvals)],
    queryFn: () => listLibrary(approvals),
    placeholderData: keepPreviousData,
  });
};

/** The IDs of the person's own Only me plugins. */
export const privatePluginsQuery = queryOptions({
  queryKey: [...LIBRARY_KEY, 'private'],
  queryFn: async () => new Set((await api.call(pluginRoutes.privatePlugins)).ids),
});

/**
 * How long reading the catalog details for a removal may take in all, their
 * body included, so an answer that keeps coming slowly doesn't hold it.
 */
export const CATALOG_READ_MS = 15_000;

/**
 * What the library's plugins from the public plugin catalog are (#780):
 * authors, repositories, pulls and conflicts. A server from before it has
 * no such route; it reads as none.
 */
export const catalogQuery = queryOptions({
  queryKey: [...LIBRARY_KEY, 'catalog'],
  // The API gives up an answer that stalls, as it does any read's.
  queryFn: () => readCatalogInfo(),
});

/**
 * The catalog details as the server has them now, in a request of its
 * own, never one already on its way: for what must not hang on an answer
 * from before a plugin's import, as its removal. A server from before the
 * catalog (404) has none; any other failure throws.
 */
export async function readCatalogInfo(signal?: AbortSignal): Promise<pluginRoutes.CatalogInfo> {
  try {
    return await api.call(pluginRoutes.catalogInfo, {}, signal ? { signal } : {});
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
    return { following: false, fetchedAt: null, plugins: [], pulled: [], conflicts: [] };
  }
}

export type LibraryPlugin = pluginRoutes.LibraryPlugin;
export type LibraryVersion = pluginRoutes.LibraryVersion;

/**
 * What the approval dialog asks about for a library version (or an upload
 * of one), as an update of `installed`, the version approved now, if given.
 */
export const libraryRequest = (
  version: { manifest: Manifest; hash: string },
  installed: Manifest | null = null,
): LibraryRequest => requestFor(version, installed);

/** A built plugin's files to upload, read and hashed here as the server will: what the confirmation shows. */
export type PluginUpload = {
  files: readonly PluginUploadFile[];
  manifest: Manifest;
  hash: string;
};

/** A file of a chosen folder: its path from the folder's top, and as the person sees it. */
export type FolderFile = { file: File; path: string; shown: string };

/**
 * A chosen folder's files as an upload. Paths are checked here as the
 * server checks them, naming the first bad file, and so are the limits,
 * before anything is sent.
 */
export async function readFolder(chosen: readonly FolderFile[]): Promise<PluginUploadFile[]> {
  if (chosen.length > pluginRoutes.MAX_VERSION_FILES)
    throw new Error(said('tooManyFiles', { count: pluginRoutes.MAX_VERSION_FILES }));
  const bytes = chosen.reduce((total, { file }) => total + file.size, 0);
  if (bytes > pluginRoutes.MAX_VERSION_BYTES)
    throw new Error(said('tooLarge', { size: formatBytes(pluginRoutes.MAX_VERSION_BYTES) }));
  for (const { path, shown } of chosen) {
    if (pluginRoutes.uploadPathProblem(path, shown))
      throw new Error(said('badPath', { name: shown }));
  }
  return Promise.all(
    chosen.map(async ({ file, path }) => ({
      path,
      data: new Uint8Array(await file.arrayBuffer()),
    })),
  );
}

/** Check `files` as one built plugin folder (`checkPlugin`), throwing what is wrong with it. */
export async function readUpload(files: readonly PluginUploadFile[]): Promise<PluginUpload> {
  const { manifest, hash } = await checkPlugin(
    new Map(files.map(({ path, data }) => [path, data])),
  ).catch((error: unknown) => {
    // The SDK's words for a folder with no manifest, said in the language shown.
    throw error instanceof Error && error.message === noManifest().message
      ? new Error(said('noManifest', { manifest: MANIFEST_FILE }))
      : error;
  });
  return { files, manifest, hash };
}

/**
 * Upload `upload` to the library as a version of its ID, seen by whom the
 * person was `shown` (`uploadVersion`), then install it for the person (ADR 0004) through `store`: approved,
 * or for an ID they installed approved in place of the older hash.
 * Nothing is approved unless the server answers the hash computed here,
 * which the person was shown.
 */
export async function uploadAndInstall(
  store: PluginStore<LibraryRequest>,
  { files, manifest, hash }: PluginUpload,
  shown: ShownVisibility,
) {
  // Before it is shared, as it couldn't be installed (`approve`).
  openToInstall();
  let version: Awaited<ReturnType<typeof uploadVersion>>;
  try {
    version = await uploadVersion(api, { pluginId: manifest.id, files, hash }, shown);
  } catch (error) {
    if (error instanceof OtherFiles) throw new Error(said('otherFiles'));
    if (error instanceof OtherVisibility) {
      const who = i18n.t(error.visibility === 'private' ? 'upload.onlyMe' : 'upload.shared', {
        ns: 'plugins',
      });
      throw new Error(said('otherVisibility', { who }));
    }
    throw error;
  }
  await store.approve(libraryRequest({ manifest, hash }));
  return version;
}

/** Each approval whose version the library still has, as the runtime runs it. */
export { approvedPlugins };

const openCtx = () => {
  const vault = vaultStore.get();
  if (vault.status !== 'unlocked') throw new Error(said('locked'));
  return vault.ctx;
};

/** `openCtx`, to install into: not by a record out of date, which may not say it is installed already. */
const openToInstall = () => {
  const ctx = openCtx();
  if (ctx.trust.byOwnOnly) throw new Error(i18n.t('installed.waiting', { ns: 'plugins' }));
  return ctx;
};

/**
 * The approvals of the open account, none while the vault is locked, nor
 * while the contacts record kept here is out of date (`byOwnOnly`, #1560):
 * a plugin may have been turned off, or given fewer pages, since.
 */
export const openApprovals = () => {
  const vault = vaultStore.get();
  return vault.status === 'unlocked' && !vault.ctx.trust.byOwnOnly
    ? pluginOperations.listPluginApprovals(vault.ctx)
    : [];
};

/**
 * Where a library store's plugins run from: the browser's library
 * listing, or the desktop's copies. Null when that isn't known now.
 */
type LibraryFiles = (
  ctx: ClientContext,
  approvals: readonly PluginApproval[],
) => Promise<Pick<PluginListing, 'plugins' | 'unavailable'> | null>;

type Unlocked = Extract<VaultState, { status: 'unlocked' }>;

/**
 * Where a device keeps the library plugins the open account turned off on
 * it only (#312), by ID: browser storage, or the desktop's `plugins.json`.
 * Never the contacts record, so the other devices keep them on.
 */
export type OffHere = {
  get(vault: Unlocked): Promise<readonly string[]>;
  set(vault: Unlocked, pluginIds: readonly string[]): Promise<void>;
};

/**
 * The library plugins the account approved, kept in its contacts record
 * (ADR 0002) with their on/off, own parts, page access and settings, so they follow
 * the person to every device and are known only while the vault is open.
 * `files` says which of them can run here. `offHere` keeps those turned
 * off on this device only: listed as off (`enabled` false), as if turned
 * off for the account, and named in the listing's `offHere`. While that
 * record is known to be out of date (`byOwnOnly`, #1560), it is as if the
 * vault were locked: none runs, `files` isn't asked, so the desktop deletes
 * no copy, and what is off here stays noted.
 */
export function libraryStore(files: LibraryFiles, offHere: OffHere): PluginStore<LibraryRequest> {
  /** What is off here, forgetting any no longer approved, so a later install starts on. */
  const offNow = async (vault: Unlocked, approvals: readonly PluginApproval[]) => {
    const kept = await offHere.get(vault);
    const off = offStill(kept, approvals);
    if (off.length < kept.length) await offHere.set(vault, off);
    return off;
  };
  return {
    async list() {
      const safeMode = tabSafeMode.on();
      const vault = vaultStore.get();
      if (vault.status !== 'unlocked' || vault.ctx.trust.byOwnOnly)
        return {
          safeMode,
          plugins: null,
          access: {},
          settings: {},
          offHere: [],
          unavailable: {},
        };
      const approvals = pluginOperations.listPluginApprovals(vault.ctx);
      const access = Object.fromEntries(approvals.map(({ id, access }) => [id, access]));
      const settings = Object.fromEntries(approvals.map(({ id, settings }) => [id, settings]));
      const off = await offNow(vault, approvals);
      // Off here runs nowhere here: the desktop's main doesn't serve its files either.
      const held = await files(
        vault.ctx,
        approvals.map((approval) =>
          off.includes(approval.id) ? { ...approval, enabled: false } : approval,
        ),
      );
      // The record's choices, whichever copy runs: the desktop's main keeps none of them.
      const plugins =
        held?.plugins?.map((plugin) => ({
          ...plugin,
          ownParts: approvals.find(({ id }) => id === plugin.manifest.id)?.ownParts ?? [],
        })) ?? null;
      return { safeMode, unavailable: {}, ...held, plugins, access, settings, offHere: off };
    },
    // A new install is turned on with no page access; for an ID already
    // approved, the new hash replaces the old, keeping access and on/off.
    async approve(version) {
      await pluginOperations.installLibraryPlugin(openToInstall(), version);
    },
    async enable({ id }, on) {
      await pluginOperations.setPluginEnabled(openCtx(), id, on);
    },
    async setAccess({ id }, scopes) {
      await pluginOperations.setPluginAccess(openCtx(), id, scopes);
    },
    async setOwnParts({ id }, regions) {
      await pluginOperations.setPluginOwnParts(openCtx(), id, regions);
    },
    async setSettings({ id }, settings) {
      await pluginOperations.setPluginSettings(openCtx(), id, settings);
    },
    async remove({ id }) {
      await pluginOperations.removePlugin(openCtx(), id);
      await turnOffHere(id, false);
    },
    setOffHere: ({ id }, off) => turnOffHere(id, off),
  };

  async function turnOffHere(id: string, off: boolean) {
    const vault = vaultStore.get();
    if (vault.status !== 'unlocked') throw new Error(said('locked'));
    const others = (await offHere.get(vault)).filter((each) => each !== id);
    await offHere.set(vault, off ? [...others, id] : others);
  }
}

/**
 * The browser's library plugins off here (#312): kept in this browser's
 * storage per server and account, under `wikistow.pluginsOffHere.`, for
 * every tab, until turned back on. Another tab's change is heard, but shows
 * at the next listing, as one on the desktop or in the account's record
 * from another device does: the listing reads it.
 */
const browserOffHere: OffHere = {
  // Read afresh: a toggle builds on it, and must keep another tab's.
  get: async ({ ctx, vault }) => offHereIn(ctx, vault).fresh(),
  // Where storage refuses it (some private windows), only for this run.
  set: async ({ ctx, vault }, ids) => offHereIn(ctx, vault).set([...ids]),
};
// Lenient: an ID that isn't a string is dropped, not the rest.
const OffHereIds = z
  .array(z.unknown())
  .transform((ids) => ids.filter((id): id is string => typeof id === 'string'))
  .catch([]);
const offHereKept = new Map<string, KeptValue<string[]>>();
function offHereIn(ctx: ClientContext, vault: Unlocked['vault']): KeptValue<string[]> {
  const key = `wikistow.pluginsOffHere.${ctx.installationId}.${vault.accountId}`;
  const kept = offHereKept.get(key) ?? keptValue(key, OffHereIds, []);
  offHereKept.set(key, kept);
  return kept;
}

/** The library as last listed, with the session it was listed in. */
let lastListed: { ctx: ClientContext; library: LibraryPlugin[] } | null = null;

/**
 * The browser's plugins: the library versions the person approved, and
 * the development folders loaded in this tab (`developmentStore`), one of
 * which replaces the library plugin of its ID here. Files come from the
 * server's `/plugins/<id>/<hash>/…` (or `dev-<hash>-<n>`), unhashed: the
 * browser trusts the server for them as for the app's own code.
 */
export function browserStore(): AppPluginStore {
  const library = libraryStore(async (ctx, approvals) => {
    // Nothing approved needs no request.
    if (approvals.length === 0) return { plugins: [], unavailable: {} };
    try {
      lastListed = { ctx, library: await listLibrary(approvals) };
    } catch {
      // The server is away: the library as this session last saw it, so
      // what runs keeps running. Before any listing, nothing is known.
      if (lastListed?.ctx !== ctx) return null;
    }
    const plugins = approvedPlugins(lastListed.library, approvals);
    // Approved, but its version left the library: it can't load.
    const unavailable = Object.fromEntries(
      approvals
        .filter(({ id }) => !plugins.some((plugin) => plugin.manifest.id === id))
        .map(({ id }): [string, Unavailable] => [id, 'gone']),
    );
    return { plugins, unavailable };
  }, browserOffHere);
  const own = developmentStore();
  const pick = (ref: PluginRef) => (ref.library ? library : own);
  return {
    async list() {
      const held = await library.list();
      // Not known now (locked, or the server away before any listing):
      // nor are this tab's development folders, which need both.
      if (held.plugins === null) return held;
      return { safeMode: held.safeMode, ...inFrontOfLibrary(await own.list(), held) };
    },
    async approve(version) {
      if ('token' in version) await own.approve(version);
      else await library.approve(version);
    },
    enable: (ref, on) => pick(ref).enable(ref, on),
    setAccess: (ref, scopes) => pick(ref).setAccess(ref, scopes),
    setSettings: (ref, settings) => pick(ref).setSettings(ref, settings),
    setOwnParts: (ref, regions) => pick(ref).setOwnParts(ref, regions),
    setOffHere: (ref, off) => pick(ref).setOffHere(ref, off),
    remove: (ref) => pick(ref).remove(ref),
    folders: null,
    development: own.development,
    approvals: openApprovals,
  };
}
