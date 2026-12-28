import type { ClientContext } from '@wikistow/client';
import {
  installedEntries as entriesOf,
  installedOf as installedEntryOf,
  type InstalledEntry,
  type InstalledKnown,
} from '@wikistow/client/plugin-manage';
import { skipToken, useQuery, type UseQueryOptions } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useEffect } from 'react';
import { desktop } from '../desktop';
import { i18n } from '../i18n';
import { useVault } from '../vault/store';
import { useAppPlugins } from './app-plugins';
import {
  catalogQuery,
  LIBRARY_KEY,
  libraryQuery,
  privatePluginsQuery,
  type LibraryPlugin,
} from './library';
import { usePlugins, type PluginStatus } from './runtime';
import type { Unavailable } from './store';

export {
  entryFor,
  libraryFrom,
  matches,
  needsAttention,
  pulledWhy,
  runsHere,
  standingOf,
  type InstalledEntry,
  type InstalledFrom,
  type Standing,
} from '@wikistow/client/plugin-manage';

/**
 * Every installed plugin, by name (`installedEntries` in the client
 * library), with why one can't load said in the language shown.
 */
export const installedEntries = (
  known: Omit<Parameters<typeof entriesOf>[0], 'unavailableText'>,
): InstalledEntry[] => entriesOf({ ...known, unavailableText });

/**
 * The library plugin `plugin` as the person installed it, or null where
 * they haven't (`installedOf` in the client library), with why one can't
 * load said in the language shown.
 */
export const installedOf = (
  plugin: LibraryPlugin,
  known: Omit<InstalledKnown, 'unavailableText'>,
): InstalledEntry | null => installedEntryOf(plugin, { ...known, unavailableText });

/** Why a library plugin can't load here (`Unavailable`), in the language shown. */
export function unavailableText(why: Unavailable): string {
  const say = i18n.getFixedT(null, 'plugins', 'library');
  switch (why) {
    case 'gone':
      return say('gone');
    case 'not-listed':
      return say('notHere');
    case 'mismatch':
      return say('mismatch');
    case 'not-downloaded':
      return say('notDownloaded');
  }
}

/** An entry's one line of where it came from, as the list says it. */
export function fromLine(
  t: TFunction<'plugins'>,
  { from, replaced, offHere, plugin }: InstalledEntry,
) {
  const parts: string[] = [];
  if (from.kind === 'catalog')
    parts.push(
      t('from.catalog'),
      ...(from.listed.author ? [t('from.by', { name: from.listed.author.name })] : []),
    );
  else if (from.kind === 'server')
    parts.push(from.onlyMe ? t('from.serverOnlyYou') : t('from.server'));
  else if (from.kind === 'library') parts.push(t('from.library'));
  else if (from.development)
    parts.push(desktop ? t('from.developmentComputer') : t('from.developmentTab'));
  else parts.push(t('from.folder'));
  if (replaced) parts.push(desktop ? t('from.replacedByFolder') : t('from.replacedByDevelopment'));
  if (offHere && plugin?.enabled)
    parts.push(desktop ? t('from.offComputer') : t('from.offBrowser'));
  return parts.join(' · ');
}

/** The search that names an entry's pane, beside its ID: only the replaced library install needs one. */
export const paneSearch = (entry: InstalledEntry): { from?: 'library' } =>
  entry.replaced ? { from: 'library' } : {};

const NONE: readonly PluginStatus[] = [];

/** The library, not asked for while the vault is locked: which plugins are installed is encrypted. */
const lockedLibrary: LibraryOptions = { queryKey: [...LIBRARY_KEY, 'locked'], queryFn: skipToken };

type LibraryOptions = UseQueryOptions<LibraryPlugin[], Error, LibraryPlugin[], string[]>;

/**
 * What Settings → Installed lists (`installedEntries`), read from the
 * running plugins, the account's approvals, the server's library and what
 * it says of the public plugin catalog. Library plugins are known only
 * while the vault is open.
 */
export function useInstalled() {
  const { store, runtime } = useAppPlugins();
  const vault = useVault();
  const ctx: ClientContext | null = vault.status === 'unlocked' ? vault.ctx : null;
  // Its problems, and drawn again as each change lands.
  const { plugins, listed, unavailable, offHere, safeMode } = usePlugins();
  // A browser shows nothing of its plugins while the vault is locked, a
  // development folder loaded in this tab included, though the runtime may
  // take a moment to forget it. The desktop app's folder installs stay.
  const running = ctx || store.folders ? plugins : NONE;
  const asked: LibraryOptions = ctx ? libraryQuery(ctx) : lockedLibrary;
  const listing = useQuery(asked);
  // Not the last account's listing, kept as a placeholder, once locked.
  const library = ctx ? listing.data : undefined;
  const { data: onlyMe } = useQuery({ ...privatePluginsQuery, enabled: ctx !== null });
  const { data: catalog, isError: catalogUnknown } = useQuery({
    ...catalogQuery,
    enabled: ctx !== null,
  });
  // The runtime lists the library at unlock; if that failed, the library
  // shown here means the server answers again.
  useEffect(() => {
    if (library && !listed) void runtime.refresh();
  }, [library, listed, runtime]);
  const approvals = ctx ? store.approvals() : [];
  const waiting = ctx !== null && ctx.trust.byOwnOnly;
  const entries = installedEntries({
    running,
    approvals,
    library,
    catalog: ctx ? catalog : undefined,
    onlyMe: ctx ? onlyMe : undefined,
    unavailable,
    offHere,
  });
  // Approved, but not listed above: the library, which says what each is, hasn't answered.
  const shown = new Set(entries.filter(({ ref }) => ref.library).map(({ ref }) => ref.id));
  const unknown = new Set(approvals.map(({ id }) => id).filter((id) => !shown.has(id)));
  return {
    entries,
    /** The open vault's session, or null while it is locked. */
    ctx,
    /** Library plugins wait for the connection: the choices kept here are out of date (`openApprovals`). */
    waiting,
    /**
     * The approved library plugins `entries` leaves out, by ID, as the
     * library hasn't said what they are: still on its way, or it failed
     * (`listError`). They are installed all the same.
     */
    unknown,
    /** Rows wait for the library, which says what each approval is, and for the plugins to be listed. */
    loading: ctx !== null && !waiting && (unknown.size > 0 || !listed) && !listing.error,
    listError: ctx && !waiting ? listing.error : null,
    /** Whether the server has said which plugins are the catalog's, is yet to, or couldn't. */
    provenance:
      ctx && catalog
        ? ('known' as const)
        : ctx && catalogUnknown
          ? ('unavailable' as const)
          : ('checking' as const),
    safeMode,
  };
}

export type Installed = ReturnType<typeof useInstalled>;
