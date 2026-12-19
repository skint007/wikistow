// Managing plugins under You (#1271), as the web's Settings → Installed,
// Catalog and This server do: what the screens read from the server, the
// changes they make, and how they say what the client library's rules
// (`@wikistow/client/plugin-manage`) decide, in the phone's words. The
// screens are in `screens/PluginScreens.tsx`.
//
// Which plugins the person installed is in their contacts record, read at
// unlock, so everything here is for an open vault's session. Library
// plugins only: the phone installs from no folder.
import type { ClientContext } from '@wikistow/client';
import { ApiError, noAnswer } from '@wikistow/client/api';
import {
  ago,
  deviceTags,
  devicesSaid,
  pluginApprovals,
  updateChanges,
  type Ago,
  type CatalogInfo,
  type Device,
  type InstalledEntry,
  type InstalledFrom,
  type LibraryPlugin,
  type LibraryRequest,
  type Manifest,
  type Platforms,
  type PluginApproval,
  type Standing,
  type TrustLevel,
} from '@wikistow/client/plugin-manage';
import { accountRoutes, pluginRoutes } from '@wikistow/contracts';
import { filled, type Words } from './words';

/** The device the phone is, as a manifest's `platforms` names it. */
export const DEVICE: Device = 'phone';

/** What every query here starts with, to read the library afresh after a change. */
export const PLUGINS_KEY = ['plugins'];

/** The approvals in the open account's record, as this session last read or wrote it. */
export const approvalsOf = (ctx: ClientContext): PluginApproval[] =>
  pluginApprovals(ctx.contacts.book.payloads.private);

/**
 * The library's listing, as the person may see it: keyed by the hashes they
 * approved, which keep the Only me plugins they installed listed.
 */
export const libraryOptions = (ctx: ClientContext) => {
  const have = pluginRoutes.haveQuery(approvalsOf(ctx).map(({ hash }) => hash));
  return {
    queryKey: [...PLUGINS_KEY, 'library', have],
    queryFn: async (): Promise<LibraryPlugin[]> =>
      (
        await ctx.api.call(pluginRoutes.listPlugins, {
          query: { have, manifest: pluginRoutes.MANIFEST_READ },
        })
      ).plugins,
  };
};

/** How long reading the catalog details for a removal may take in all, its body included. */
export const CATALOG_READ_MS = 15_000;

/**
 * The catalog details as the server has them now. A server from before
 * the catalog (404) has none; any other failure throws.
 */
export async function readCatalog(ctx: ClientContext, signal?: AbortSignal): Promise<CatalogInfo> {
  try {
    return await ctx.api.call(pluginRoutes.catalogInfo, {}, signal ? { signal } : {});
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
    return { following: false, fetchedAt: null, plugins: [], pulled: [], conflicts: [] };
  }
}

export const catalogOptions = (ctx: ClientContext) => ({
  queryKey: [...PLUGINS_KEY, 'catalog'],
  queryFn: () => readCatalog(ctx),
});

/** The IDs of the person's own Only me plugins. */
export const onlyMeOptions = (ctx: ClientContext) => ({
  queryKey: [...PLUGINS_KEY, 'private'],
  queryFn: async () => new Set((await ctx.api.call(pluginRoutes.privatePlugins)).ids),
});

/** Whether the person is the server's administrator, who removes anyone's plugin and hears of catalog conflicts. */
export const adminOptions = (ctx: ClientContext) => ({
  queryKey: [...PLUGINS_KEY, 'admin'],
  queryFn: async () => (await ctx.api.call(accountRoutes.me)).account.role === 'admin',
});

/** A version's README, as the server gives it. */
export const readmeOptions = (ctx: ClientContext, pluginId: string, hash: string) => ({
  queryKey: [...PLUGINS_KEY, 'readme', pluginId, hash],
  staleTime: Infinity,
  queryFn: () =>
    ctx.api.call(pluginRoutes.versionReadme, {
      params: { pluginId: pluginId as never, hash: hash as never },
    }),
});

// The changes, each through the client library, as the web's store makes them.

/**
 * The change to plugins under way in a session, whichever screen began it:
 * one at a time, from a removal's check through its confirmation to its
 * request, so a screen opened again meanwhile can't start another against
 * what the first is changing.
 */
export class PluginWork {
  #what: string | null = null;
  readonly #listeners = new Set<() => void>();

  /** What runs now, by name, or null. */
  busy = (): string | null => this.#what;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /** Run `action`, named `what`, unless another runs. False where it didn't run. */
  async run(what: string, action: () => Promise<void>): Promise<boolean> {
    if (this.#what !== null) return false;
    this.#set(what);
    try {
      await action();
      return true;
    } finally {
      this.#set(null);
    }
  }

  #set(what: string | null) {
    this.#what = what;
    for (const listener of [...this.#listeners]) listener();
  }
}

const works = new WeakMap<ClientContext, PluginWork>();

/** The session's `PluginWork`. */
export function workIn(ctx: ClientContext): PluginWork {
  let work = works.get(ctx);
  if (!work) {
    work = new PluginWork();
    works.set(ctx, work);
  }
  return work;
}

/** What a change answers when it changed nothing after all, as a removal declined. */
export const UNCHANGED = Symbol('unchanged');

/** Why a change didn't go through, already in the phone's words. */
export class PluginSaid extends Error {}

const client = () => import('@wikistow/client');

/** Install or update to `request`'s version, as Install… and Update… confirm it. */
export async function install(ctx: ClientContext, request: Pick<LibraryRequest, 'id' | 'hash'>) {
  const { pluginOperations } = await client();
  await pluginOperations.installLibraryPlugin(ctx, { id: request.id, hash: request.hash });
}

/** Turn an installed plugin on or off, on every device. */
export async function enable(ctx: ClientContext, pluginId: string, on: boolean) {
  const { pluginOperations } = await client();
  await pluginOperations.setPluginEnabled(ctx, pluginId, on);
}

/** Remove the person's install of a plugin, on every device. Pages keep its blocks. */
export async function uninstall(ctx: ClientContext, pluginId: string) {
  const { pluginOperations } = await client();
  await pluginOperations.removePlugin(ctx, pluginId);
}

/** Make the person's own plugin Shared or Only me. */
export const setVisibility = (
  ctx: ClientContext,
  pluginId: string,
  visibility: pluginRoutes.PluginVisibility,
) =>
  ctx.api.call(pluginRoutes.setVisibility, {
    params: { pluginId: pluginId as never },
    body: { visibility },
  });

/** Remove a whole plugin, or one version of it, from the server's library, for everyone. */
export async function removeFromLibrary(ctx: ClientContext, pluginId: string, hash: string | null) {
  const params = { pluginId: pluginId as never };
  if (hash)
    await ctx.api.call(pluginRoutes.removeVersion, { params: { ...params, hash: hash as never } });
  else await ctx.api.call(pluginRoutes.removePlugin, { params });
}

// How the phone says it.

export type PluginWords = Words['plugins'];

/** A trust level's name: Theme, Script or App. */
export const kindLabel = (w: PluginWords, kind: TrustLevel) =>
  ({ theme: w.kindTheme, script: w.kindScript, app: w.kindApp })[kind];

/** What a trust level trusts the plugin with, as the approval says it. */
export const kindTrust = (w: PluginWords, kind: TrustLevel) =>
  ({ theme: w.trustTheme, script: w.trustScript, app: w.trustApp })[kind];

/** How a plugin the person installed stands: Installed, Update or Needs attention. */
export const standingLabel = (w: PluginWords, standing: Standing) =>
  ({ installed: w.standingInstalled, update: w.standingUpdate, attention: w.standingAttention })[
    standing
  ];

/** The page access a manifest asks for, in a phrase: "reading the pages you choose". */
export const accessPhrase = (w: PluginWords, access: Manifest['access']) =>
  ({ none: w.accessNone, read: w.accessRead, write: w.accessWrite })[access];

/** What a plugin asks for, as a fact: "Reading the pages you choose." */
export const asksFact = (w: PluginWords, access: Manifest['access']) =>
  ({ none: w.asksForNone, read: w.asksForRead, write: w.asksForWrite })[access];

/** What a plugin asks for, as the approval says it: "It asks for …". */
export const asksSentence = (w: PluginWords, access: Manifest['access']) =>
  ({ none: w.asksNone, read: w.asksRead, write: w.asksWrite })[access];

const DEVICE_WORD = {
  desktop: 'Desktop',
  browser: 'Browser',
  phone: 'Phone',
} as const;

/** `platforms` as tags, in words: "Desktop app only", "Phone partial", "All devices". */
export function deviceTagTexts(w: PluginWords, platforms: Platforms | undefined): string[] {
  return deviceTags(platforms).map((tag) => {
    if (tag.kind === 'notStated') return w.devicesNotStated;
    if (tag.kind === 'all') return w.devicesAll;
    if (tag.kind === 'none') return w.devicesNone;
    const device = DEVICE_WORD[tag.device];
    const key =
      tag.kind === 'only'
        ? (`only${tag.partial ? 'Partial' : ''}${device}` as const)
        : (`tag${tag.partial ? 'Partial' : ''}${device}` as const);
    return w[key];
  });
}

/** The tags in one line, as a card adds them: "Desktop app only", in `language`'s way. */
export const deviceTagLine = (
  w: PluginWords,
  platforms: Platforms | undefined,
  language?: string,
) => listOf(deviceTagTexts(w, platforms), 'unit', language);

/**
 * The devices a plugin is for, where it says it doesn't work on a phone,
 * as a card's line adds them. Null where it works here, or doesn't say.
 */
export const forOtherDevices = (
  w: PluginWords,
  manifest: Manifest,
  language?: string,
): string | null =>
  manifest.platforms?.[DEVICE] === 'none' ? deviceTagLine(w, manifest.platforms, language) : null;

/** `platforms` as a sentence: "It says it works fully in the desktop app, partly …". */
export function devicesSentence(
  w: PluginWords,
  platforms: Platforms | undefined,
  language?: string,
): string {
  const said = devicesSaid(platforms);
  if (said.kind === 'unstated') return w.devicesUnstated;
  if (said.kind === 'allFull') return w.devicesAllFull;
  const HOW = { fully: 'Fully', partly: 'Partly', not: 'Not' } as const;
  const parts = said.parts.map(
    ({ device, how }) => w[`works${HOW[how]}${DEVICE_WORD[device]}` as const],
  );
  return filled(w.devicesList, { list: listOf(parts, 'conjunction', language) });
}

/** Items in a list, as `language` (the language shown) joins them: "a, b and c". */
export function listOf(
  items: readonly string[],
  type: 'conjunction' | 'unit',
  language?: string,
): string {
  try {
    return new Intl.ListFormat(language, {
      type,
      style: type === 'unit' ? 'short' : 'long',
    }).format(items);
  } catch {
    // Hermes without `Intl.ListFormat`.
    return items.join(', ');
  }
}

/** How long ago, in words: "today", "3 days ago". */
export function agoText(w: PluginWords, time: number, now: number): string {
  const said: Ago = ago(time, now);
  switch (said.unit) {
    case 'today':
      return w.agoToday;
    case 'yesterday':
      return w.agoYesterday;
    case 'years':
      return said.count === 1 ? w.agoYear : filled(w.agoYears, { count: String(said.count) });
    default:
      return filled({ days: w.agoDays, weeks: w.agoWeeks, months: w.agoMonths }[said.unit], {
        count: String(said.count),
      });
  }
}

/** An installed plugin's one line of where it came from, as the Installed list says it. */
export function fromLine(w: PluginWords, { from }: Pick<InstalledEntry, 'from'>): string {
  if (from.kind === 'catalog')
    return from.listed.author
      ? `${w.fromCatalog} · ${filled(w.fromBy, { name: from.listed.author.name })}`
      : w.fromCatalog;
  if (from.kind === 'server') return from.onlyMe ? w.fromServerOnlyYou : w.fromServer;
  return w.fromLibrary;
}

/** Who a plugin is by, or where it is from, as a pane's line under its name starts. */
export function byline(w: PluginWords, from: InstalledFrom): string {
  if (from.kind === 'catalog')
    return from.listed.author ? filled(w.by, { name: from.listed.author.name }) : w.paneFromCatalog;
  if (from.kind === 'server')
    return filled(from.mine ? w.uploadedByMe : w.uploadedBy, { owner: from.owner });
  return w.paneFromLibrary;
}

/** Why an approved plugin can't load on the phone: its version left the library. */
export const unavailableText = (w: PluginWords) => () => w.gone;

/** What an update changes, as the approval says it: the version it replaces, and its level or access. */
export function updateText(w: PluginWords, request: LibraryRequest): string | null {
  const changes = updateChanges(request);
  if (!request.replaces || !changes) return null;
  const parts = [filled(w.replacesVersion, { version: request.replaces.version })];
  if (changes.level)
    parts.push(
      filled(w.levelChanges, {
        from: kindLabel(w, changes.level.from),
        to: kindLabel(w, changes.level.to),
      }),
    );
  if (changes.access)
    parts.push(
      filled(w.accessChanges, {
        from: accessPhrase(w, changes.access.from),
        to: accessPhrase(w, changes.access.to),
      }),
    );
  if (!changes.level && !changes.access) parts.push(w.same);
  return parts.join(' ');
}

/** Where a catalog plugin comes from, as the approval and its From say it, with who signed version `hash`. */
export function catalogNote(
  w: PluginWords,
  plugin: CatalogInfo['plugins'][number],
  hash?: string,
): string {
  const { author } = plugin;
  const parts = [
    author
      ? author.login
        ? filled(w.noteByLogin, { name: author.name, login: author.login })
        : filled(w.noteBy, { name: author.name })
      : w.noteNoAuthor,
  ];
  if (hash) {
    const signer = plugin.versions.find((each) => each.hash === hash)?.signedBy ?? null;
    parts.push(
      signer ? filled(w.signedBy, { name: signer.name, login: signer.login }) : w.signedUnknown,
    );
  }
  parts.push(plugin.repo ? filled(w.source, { repo: plugin.repo }) : w.noSource);
  return parts.join(' ');
}

/** The bytes a version takes, as the phone writes a size. */
export function sizeText(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const shown = unit === 0 ? String(size) : size.toFixed(size < 10 ? 1 : 0);
  return `${shown} ${units[unit]}`;
}

/** Why a change didn't go through, in the phone's words. */
export function pluginMessage(words: Words, error: unknown): string {
  if (error instanceof PluginSaid) return error.message;
  if (noAnswer(error)) return words.authErrors.network;
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
    return words.authErrors.network;
  if (error instanceof ApiError && error.code === 'forbidden') return words.plugins.forbidden;
  if (error instanceof ApiError && error.code === 'not-found') return words.plugins.notFound;
  return words.authErrors.generic;
}
