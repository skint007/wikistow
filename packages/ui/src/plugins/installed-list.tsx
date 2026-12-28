import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { Trans } from 'react-i18next';
import { FormMessage } from '@/components/layout/auth-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { desktop } from '../desktop';
import { errorMessage } from '../errors';
import { useT } from '../i18n';
import { SettingsPage, useKeptInSettings } from '../settings/rows';
import { useAppPlugins } from './app-plugins';

import {
  fromLine,
  matches,
  needsAttention,
  paneSearch,
  runsHere,
  standingOf,
  useInstalled,
  type InstalledEntry,
} from './installed';
import { useInstalledActions, type InstalledActions } from './installed-actions';
import { Notice, StandingBadge } from './installed-parts';
import { libraryRequest } from './library';
import { SafeModeNotice } from './safe-mode-banner';
import { ClaimNotices } from './takes-over';

/** Which plugin's pane is open, so its row takes the focus on the way back from it. */
export const OPENED_KEY = 'installed-opened';

/**
 * Settings → Installed: every plugin installed here as one plain list,
 * library and folder installs together, filtered by name and description.
 * A row is the plugin's name, kind, where it came from and its on/off
 * switch, and opens the plugin's pane (`PluginPane`), which holds the rest:
 * its pages, shortcuts, settings and what it takes over.
 *
 * Above the list, one notice for each plugin that needs the person, with
 * the action that fixes it, one for each update waiting, and one for each
 * part of the app two enabled plugins claim. Library plugins show only
 * while the vault is open: which ones are installed is encrypted.
 */
export function InstalledSection() {
  const { t } = useT('plugins');
  const { entries, ctx, waiting, loading, listError, safeMode } = useInstalled();
  const actions = useInstalledActions();
  const { store: pluginStore } = useAppPlugins();
  const [query, setQuery] = useKeptInSettings('installed-filter', '');
  const [opened, setOpened] = useKeptInSettings<string | null>(OPENED_KEY, null);
  const list = useRef<HTMLUListElement>(null);

  // Straight back from a plugin's pane, whose link went with it: its row
  // takes the focus, or the pane if the plugin is gone. The pane names
  // itself only while it shows, so coming from anywhere else, and from a
  // link still on the screen, such as the sidebar's, leaves the focus be.
  useEffect(() => {
    if (opened === null) return;
    // Used once: a plugin removed from its pane leaves its name here, with no pane to take it back.
    setOpened(null);
    if (document.activeElement !== document.body) return;
    const row = [...(list.current?.querySelectorAll<HTMLElement>('a[data-entry]') ?? [])].find(
      (link) => link.dataset['entry'] === opened,
    );
    (row ?? document.querySelector<HTMLElement>('[data-settings-pane]'))?.focus();
  }, []);

  const shown = entries.filter((entry) => matches(query, entry.text));
  const count = new Set(entries.map((entry) => entry.ref.id)).size;
  const on = new Set(entries.filter(runsHere).map((entry) => entry.ref.id)).size;

  return (
    <SettingsPage
      id="installed"
      note={count > 0 ? t('installed.note', { count, on: safeMode ? 0 : on }) : undefined}
      action={
        entries.length > 0 && (
          <Input
            type="search"
            aria-label={t('installed.filter')}
            placeholder={t('installed.filter')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            // On the pane's own background, not in a card: the card's colour sets it off.
            className="w-auto min-w-48 flex-1 rounded-row border-0 bg-card shadow-card sm:max-w-64"
          />
        )
      }
    >
      <SafeModeNotice />
      {actions.said}
      {listError && <FormMessage>{errorMessage(listError)}</FormMessage>}
      <Notices
        entries={entries}
        actions={actions}
        onRemove={(entry) => void actions.act(() => pluginStore.remove(entry.ref))}
      />
      {entries.length > 0 &&
        (shown.length > 0 ? (
          <ul
            ref={list}
            aria-label={t('installed.list')}
            className="divide-y divide-border rounded-card bg-card shadow-card"
          >
            {shown.map((entry) => (
              <Row
                key={entry.key}
                entry={entry}
                onEnabled={(enabled) =>
                  void actions.act(() => pluginStore.enable(entry.ref, enabled))
                }
              />
            ))}
          </ul>
        ) : (
          <p className="px-1.5 text-sm text-muted-foreground">{t('installed.noMatch')}</p>
        ))}
      {waiting && <p className="px-1.5 text-sm text-muted-foreground">{t('installed.waiting')}</p>}
      {entries.length === 0 && ctx && !waiting && !loading && !listError && (
        <p className="px-1.5 text-sm text-muted-foreground">{t('installed.none')}</p>
      )}
      {!ctx && (
        <p className="px-1.5 text-sm text-muted-foreground">
          {pluginStore.folders ? t('installed.lockedLibrary') : t('installed.locked')}
        </p>
      )}
      <p className="px-1.5 text-[13px] text-muted-foreground">
        {desktop ? t('installed.safeModeDesktop') : t('installed.safeModeBrowser')}
      </p>
      {actions.dialog}
    </SettingsPage>
  );
}

/**
 * A plugin's kind, as its trust level's badge says it: Theme, Script or
 * App. `outline` is for one drawn on the pane's own background, where the
 * filled badge wouldn't show.
 */
export function KindBadge({
  entry,
  outline = false,
}: {
  entry: InstalledEntry;
  outline?: boolean;
}) {
  const { t } = useT('plugins');
  return (
    entry.plugin && (
      <Badge variant={outline ? 'outline' : 'secondary'}>
        {t(`levels.${entry.plugin.level}.label`)}
      </Badge>
    )
  );
}

/** The badge an entry's standing earns among the installed: Needs attention, or Update, or none. */
export function EntryBadge({ entry }: { entry: InstalledEntry }) {
  const standing = standingOf(entry);
  return standing !== 'installed' && <StandingBadge standing={standing} />;
}

/**
 * One installed plugin in the list. The whole row opens its pane: its
 * name is the link, stretched over the row, with the switch above it.
 * The switch is the plugin's on/off, for a library plugin the account's.
 * A plugin whose version left the library has none: it can't run.
 */
function Row({
  entry,
  onEnabled,
}: {
  entry: InstalledEntry;
  onEnabled: (enabled: boolean) => void;
}) {
  const { t } = useT('plugins');
  const badges = useId();
  const from = useId();
  return (
    <li
      aria-label={entry.name}
      className="relative flex items-center gap-3 px-4 py-2.5 first:rounded-t-card last:rounded-b-card hover:tint"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            to="/settings/installed/$pluginId"
            params={{ pluginId: entry.ref.id }}
            search={paneSearch(entry)}
            data-entry={entry.key}
            // Read after its name: its kind, any badge, and where it came from.
            aria-describedby={`${badges} ${from}`}
            className="font-bold wrap-anywhere outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
          >
            {entry.name}
          </Link>
          <span id={badges} className="contents">
            <KindBadge entry={entry} />
            <EntryBadge entry={entry} />
          </span>
        </div>
        <div id={from} className="text-[13px] wrap-anywhere text-muted-foreground">
          {fromLine(t, entry)}
        </div>
      </div>
      {entry.plugin && (
        <Switch
          // Above the row's link, which covers the row.
          className="relative"
          checked={entry.plugin.enabled}
          aria-label={t('installed.enabled', { name: entry.name })}
          onCheckedChange={onEnabled}
        />
      )}
      <ChevronRight
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground"
        strokeWidth={1.75}
      />
    </li>
  );
}

/**
 * Why an entry needs the person, in one line for its notice above the
 * list, after its name in bold: as when the plugin catalog pulled its version.
 */
const attentionKey = (entry: InstalledEntry) =>
  entry.plugin
    ? entry.pulled
      ? 'notices.needsPulled'
      : 'notices.needs'
    : entry.pulled
      ? 'notices.noLoadPulled'
      : 'notices.noLoad';

/**
 * The notices above the list: for each plugin that needs the person, why,
 * with what fixes it (the newest version to install or update to) and
 * **Details**, which opens its pane; for each other plugin with a newer
 * version in the library, **Update…**; for each library plugin another
 * install replaces here, a line saying so; and what two plugins both claim.
 */
function Notices({
  entries,
  actions,
  onRemove,
}: {
  entries: readonly InstalledEntry[];
  actions: InstalledActions;
  onRemove: (entry: InstalledEntry) => void;
}) {
  const { t } = useT('plugins');
  const named = (entry: InstalledEntry) => ({ 1: <strong>{entry.name}</strong> });
  const details = (entry: InstalledEntry, describes: string) => (
    <Button size="sm" variant="outline" asChild>
      <Link
        to="/settings/installed/$pluginId"
        params={{ pluginId: entry.ref.id }}
        search={paneSearch(entry)}
        aria-describedby={describes}
      >
        {t('notices.details')}
      </Link>
    </Button>
  );
  const update = (entry: InstalledEntry, describes: string) =>
    entry.update && (
      <Button
        size="sm"
        aria-describedby={describes}
        onClick={() =>
          entry.update && actions.ask(libraryRequest(entry.update, entry.plugin?.manifest ?? null))
        }
      >
        {entry.plugin
          ? t('notices.update')
          : t('notices.install', { version: entry.update.manifest.version })}
      </Button>
    );
  const inCatalog = (entry: InstalledEntry) => entry.from.kind === 'catalog';
  /** The newer version waiting, named where its Update… sits in a notice about something else. */
  const newer = (entry: InstalledEntry) =>
    entry.plugin &&
    entry.update &&
    ` ${t(inCatalog(entry) ? 'notices.newerCatalog' : 'notices.newerLibrary', { version: entry.update.manifest.version })}`;
  const items = entries.flatMap((entry) => [
    ...(needsAttention(entry)
      ? [
          <li key={`${entry.key}:attention`}>
            <Notice
              tone="attention"
              actions={(describes) => (
                <>
                  {update(entry, describes)}
                  {/* Taking it out is the other way to settle it, as its row offered. */}
                  <Button
                    size="sm"
                    variant="outline"
                    aria-describedby={describes}
                    onClick={() => onRemove(entry)}
                  >
                    {t('notices.remove')}
                  </Button>
                  {details(entry, describes)}
                </>
              )}
            >
              <Trans
                t={t}
                i18nKey={attentionKey(entry)}
                components={{ ...named(entry), 2: <>{entry.pulled}</> }}
              />
              {/* Announced as it happens, as a plugin failing while this list shows. */}
              {entry.plugin && entry.problem && (
                <>
                  {' '}
                  <span role="alert">{entry.problem}</span>
                </>
              )}
              {newer(entry)}
            </Notice>
          </li>,
        ]
      : entry.update
        ? [
            <li key={`${entry.key}:update`}>
              <Notice tone="update" actions={(describes) => update(entry, describes)}>
                <Trans
                  t={t}
                  i18nKey={inCatalog(entry) ? 'notices.updateCatalog' : 'notices.updateLibrary'}
                  values={{ version: entry.update.manifest.version }}
                  components={named(entry)}
                />
              </Notice>
            </li>,
          ]
        : []),
    ...(entry.replaced
      ? [
          <li key={`${entry.key}:replaced`}>
            <Notice actions={(describes) => details(entry, describes)}>
              <Trans
                t={t}
                i18nKey={desktop ? 'notices.replacedByFolder' : 'notices.replacedByDevelopment'}
                components={named(entry)}
              />
            </Notice>
          </li>,
        ]
      : []),
  ]);
  return (
    <ul aria-label={t('notices.label')} className="grid gap-2 empty:hidden">
      {items}
      <ClaimNotices />
    </ul>
  );
}
