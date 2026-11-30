import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { FormMessage } from '@/components/layout/auth-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { desktop } from '../desktop';
import { errorMessage } from '../errors';
import { SettingsPage, useKeptInSettings } from '../settings/rows';
import { useAppPlugins } from './app-plugins';
import {
  fromLine,
  needsAttention,
  paneSearch,
  runsHere,
  useInstalled,
  type InstalledEntry,
} from './installed';
import { useInstalledActions, type InstalledActions } from './installed-actions';
import { Notice, StateBadge } from './installed-parts';
import { libraryRequest } from './library';
import { LEVELS, matches, SafeModeNotice } from './plugin-settings';
import { ClaimNotices } from './takes-over';

/** Which plugin's pane is open, so its row takes the focus on the way back from it. */
export const OPENED_KEY = 'installed-opened';

/** The safe mode shortcut, said under the list. */
export const SAFE_MODE_LINE = desktop
  ? 'If a plugin breaks the app, Ctrl+Shift+Alt+P restarts it without plugins.'
  : 'If a plugin breaks the app, Ctrl+Shift+Alt+P, or ?safe-mode in the address, opens this tab without plugins.';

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
  const { entries, ctx, loading, listError, safeMode } = useInstalled();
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
      note={
        count > 0
          ? `${count === 1 ? '1 plugin' : `${count} plugins`}, ${safeMode ? 0 : on} on. Click one for its pages, shortcuts and settings.`
          : undefined
      }
      action={
        entries.length > 0 && (
          <Input
            type="search"
            aria-label="Filter installed"
            placeholder="Filter installed"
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
            aria-label="Installed plugins"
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
          <p className="px-1.5 text-sm text-muted-foreground">No installed plugin matches.</p>
        ))}
      {entries.length === 0 && ctx && !loading && !listError && (
        <p className="px-1.5 text-sm text-muted-foreground">No plugins are installed.</p>
      )}
      {!ctx && (
        <p className="px-1.5 text-sm text-muted-foreground">
          {pluginStore.folders
            ? 'Unlock your vault to see the plugins you installed from the library. Which ones you installed is encrypted.'
            : 'Unlock your vault to see your plugins. Which ones you installed is encrypted.'}
        </p>
      )}
      <p className="px-1.5 text-[13px] text-muted-foreground">{SAFE_MODE_LINE}</p>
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
  return (
    entry.plugin && (
      <Badge variant={outline ? 'outline' : 'secondary'}>{LEVELS[entry.plugin.level].label}</Badge>
    )
  );
}

/** The badge an entry's state earns: Needs attention, or else Update. */
export function EntryBadge({ entry }: { entry: InstalledEntry }) {
  if (needsAttention(entry)) return <StateBadge state="attention" />;
  return entry.update && <StateBadge state="update" />;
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
          {fromLine(entry)}
        </div>
      </div>
      {entry.plugin && (
        <Switch
          // Above the row's link, which covers the row.
          className="relative"
          checked={entry.plugin.enabled}
          aria-label={`${entry.name} enabled`}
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

/** What the plugin catalog pulling an entry's version says, in a notice above the list. */
const pulledText = (entry: InstalledEntry) =>
  entry.pulled && `The plugin catalog pulled the version you installed: ${entry.pulled}`;

/** Why an entry needs the person, in one line for its notice above the list. */
function attentionText(entry: InstalledEntry) {
  const pulled = pulledText(entry);
  if (!entry.plugin)
    return `doesn’t load. ${pulled ?? 'The version you installed is no longer in the library.'}`;
  // Its load problem is said after this, as an alert of its own.
  return ['needs attention.', pulled].filter(Boolean).join(' ');
}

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
  const details = (entry: InstalledEntry, describes: string) => (
    <Button size="sm" variant="outline" asChild>
      <Link
        to="/settings/installed/$pluginId"
        params={{ pluginId: entry.ref.id }}
        search={paneSearch(entry)}
        aria-describedby={describes}
      >
        Details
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
        {entry.plugin ? 'Update…' : `Install ${entry.update.manifest.version}…`}
      </Button>
    );
  const where = (entry: InstalledEntry) => (entry.from.kind === 'catalog' ? 'catalog' : 'library');
  /** The newer version waiting, named where its Update… sits in a notice about something else. */
  const newer = (entry: InstalledEntry) =>
    entry.plugin &&
    entry.update &&
    ` Version ${entry.update.manifest.version} is in the ${where(entry)}.`;
  const items = entries.flatMap((entry) => [
    ...(needsAttention(entry)
      ? [
          <li key={`${entry.key}:attention`}>
            <Notice
              tone="attention"
              actions={(describes) => (
                <>
                  {update(entry, describes)}
                  {/* It can't load: taking it out is the other way to settle it. */}
                  {!entry.plugin && (
                    <Button
                      size="sm"
                      variant="outline"
                      aria-describedby={describes}
                      onClick={() => onRemove(entry)}
                    >
                      Remove
                    </Button>
                  )}
                  {details(entry, describes)}
                </>
              )}
            >
              <strong>{entry.name}</strong> {attentionText(entry)}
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
      : entry.pulled
        ? [
            // Still running, from the copy this device keeps or until the server drops it.
            <li key={`${entry.key}:pulled`}>
              <Notice
                tone="update"
                actions={(describes) => (
                  <>
                    {update(entry, describes)}
                    {details(entry, describes)}
                  </>
                )}
              >
                <strong>{entry.name}</strong>: {pulledText(entry)}
                {newer(entry)}
              </Notice>
            </li>,
          ]
        : entry.update
          ? [
              <li key={`${entry.key}:update`}>
                <Notice tone="update" actions={(describes) => update(entry, describes)}>
                  <strong>{entry.name}</strong> {entry.update.manifest.version} is in the{' '}
                  {where(entry)}.
                </Notice>
              </li>,
            ]
          : []),
    ...(entry.replaced
      ? [
          <li key={`${entry.key}:replaced`}>
            <Notice actions={(describes) => details(entry, describes)}>
              <strong>{entry.name}</strong> from the library doesn’t run here.{' '}
              {desktop
                ? 'A plugin installed from a folder on this computer replaces it, until you remove that one.'
                : 'A development folder loaded in this tab replaces it, until you remove that one.'}
            </Notice>
          </li>,
        ]
      : []),
  ]);
  return (
    <ul aria-label="Plugin notices" className="grid gap-2 empty:hidden">
      {items}
      <ClaimNotices />
    </ul>
  );
}
