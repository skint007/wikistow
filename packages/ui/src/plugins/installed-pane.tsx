import type { ClientContext } from '@wikistow/client';
import type { InstalledPlugin, PluginCandidate } from '@wikistow/contracts';
import { Link, useNavigate } from '@tanstack/react-router';
import { ChevronLeft } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { FormMessage } from '@/components/layout/auth-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { desktop } from '../desktop';
import { errorMessage } from '../errors';
import { THIS_DEVICE, useKeptInSettings } from '../settings/rows';
import { useAppPlugins } from './app-plugins';
import { CatalogNote } from './catalog-note';
import { ChooseFolder } from './choose-folder';
import { CommandShortcuts } from './command-shortcuts';
import { DeviceTags } from './devices';
import {
  entryFor,
  paneSearch,
  useInstalled,
  type Installed,
  type InstalledEntry,
} from './installed';
import { useInstalledActions, type InstalledActions } from './installed-actions';
import { EntryBadge, KindBadge, OPENED_KEY } from './installed-list';
import { Notice, PaneCard, PaneLine } from './installed-parts';
import { libraryRequest, readUpload, size, uploadAndInstall, type PluginUpload } from './library';
import { ConfirmUpload } from './library-settings';
import { PageAccessEditor } from './page-access';
import { ACCESS, Approval, LEVELS, SafeModeNotice } from './plugin-settings';
import { usePluginSettingsDialog } from './plugin-settings-dialog';
import { usePlugins } from './runtime';
import { TakesOver } from './takes-over';

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Who an entry is by, or where it is from, as the line under its name starts. */
function byline({ from }: InstalledEntry) {
  if (from.kind === 'catalog')
    return from.listed.author ? `By ${from.listed.author.name}` : 'From the plugin catalog';
  if (from.kind === 'server') return `Uploaded by ${from.owner}${from.mine ? ' (you)' : ''}`;
  if (from.kind === 'library') return 'From the library';
  return from.development ? 'A development folder' : 'A folder on this computer';
}

/**
 * One installed plugin's pane in Settings → Installed, at
 * `/settings/installed/<pluginId>`, with a link back to the list: its name,
 * kind, who it is by, when its version was added and its description; any
 * notice about it, with the action that fixes it; then **Runs on** (its
 * on/off, for a library plugin for the account and for this device),
 * **Page access**, **Shortcuts**, **Takes over**, its **Settings**, which
 * open in a dialog, **Share to library…** for a folder install in the
 * desktop app, **Remove**, and **About this plugin**, closed until asked for.
 *
 * One ID can be installed twice on a device, from the library and from a
 * folder, the folder's running. The address alone shows the one that runs
 * here, where its settings, shortcuts and page access are; `from: 'library'`
 * shows the library's, which keeps its on/off for the account, its update
 * and Remove. Each says the other is there, and links to it.
 *
 * `settings` opens the plugin's settings dialog at once, as the plugin or
 * the **_Plugin_ settings…** command asked; `onSettingsOpened` forgets it.
 */
export function PluginPane({
  pluginId,
  from,
  settings = false,
  onSettingsOpened,
}: {
  pluginId: string;
  from?: 'library' | undefined;
  settings?: boolean;
  onSettingsOpened?: () => void;
}) {
  const installed = useInstalled();
  const actions = useInstalledActions();
  const { store: pluginStore } = useAppPlugins();
  const navigate = useNavigate();
  /** The entry being removed, by its key, until that fails or the list takes over. */
  const [removing, setRemoving] = useState<string | null>(null);
  const found = entryFor(installed.entries, pluginId, from);
  // Being removed, it stays in view until it is gone, with what went wrong
  // if it wasn't. Then nothing shows on the way out: not the other install
  // of the ID either, which would otherwise take its place for a moment.
  const entry = removing !== null && found.entry?.key !== removing ? null : found.entry;
  const { other } = found;
  const [, setOpened] = useKeptInSettings<string | null>(OPENED_KEY, null);
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const key = entry?.key ?? null;

  // The row that opened it went with the list: the plugin's name takes the
  // focus, unless something in the pane, such as its settings, already has.
  // The list gives the focus back to that row on the way straight back, so
  // the pane names itself only while it shows.
  useEffect(() => {
    if (key === null) return;
    setOpened(key);
    if (document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
    return () => setOpened(null);
  }, [key]);

  // Whether this pane still shows, for what finishes after the person left it.
  const shows = useRef(true);
  useEffect(() => {
    shows.current = true;
    return () => {
      shows.current = false;
    };
  }, []);
  const remove = async (target: InstalledEntry) => {
    setRemoving(target.key);
    const removed = await actions.act(() => pluginStore.remove(target.ref));
    // Back to the list, unless the person went elsewhere meanwhile. Its
    // row is gone, so the list hands the focus to the pane around it.
    if (removed && shows.current) {
      setOpened(target.key);
      await navigate({ to: '/settings/installed', replace: true });
    }
    setRemoving(null);
  };

  return (
    <section aria-labelledby={headingId} className="grid max-w-[45rem] content-start gap-3 pb-10">
      <Link
        to="/settings/installed"
        // Installed's own page: by its start alone, this pane's address is "it" too.
        activeOptions={{ exact: true }}
        className="-mb-1 inline-flex min-h-9 items-center gap-1 justify-self-start rounded-row pr-2.5 pl-1 text-sm font-bold text-subtle-foreground hover:tint active:tint-strong"
      >
        <ChevronLeft className="size-4" strokeWidth={1.75} />
        Installed
      </Link>
      {entry ? (
        <>
          <div className="px-1.5">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <h2
                ref={heading}
                id={headingId}
                tabIndex={-1}
                className="text-[28px] leading-tight font-extrabold wrap-anywhere outline-none"
              >
                {entry.name}
              </h2>
              <KindBadge entry={entry} outline />
              <EntryBadge entry={entry} />
            </div>
            <p className="pt-1 text-sm wrap-anywhere text-muted-foreground">
              {[
                byline(entry),
                entry.version && `Updated ${day(entry.version.uploadedAt)}`,
                entry.plugin && `Version ${entry.plugin.manifest.version}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {entry.plugin?.manifest.description && (
              <p className="pt-3 text-[15px] wrap-anywhere">{entry.plugin.manifest.description}</p>
            )}
          </div>
          <SafeModeNotice />
          {actions.said}
          {installed.listError && <FormMessage>{errorMessage(installed.listError)}</FormMessage>}
          {entry.plugin ? (
            <PaneBody
              // Another plugin's pane starts afresh: its dialogs and what it was asked.
              key={entry.key}
              entry={entry}
              plugin={entry.plugin}
              other={other}
              actions={actions}
              ctx={installed.ctx}
              provenance={installed.provenance}
              asked={settings}
              onAsked={onSettingsOpened}
              onRemove={() => void remove(entry)}
            />
          ) : (
            <Gone
              entry={entry}
              other={other}
              actions={actions}
              onRemove={() => void remove(entry)}
            />
          )}
        </>
      ) : (
        // Nothing while it isn't known yet, or on the way out after Remove.
        !(installed.loading || removing !== null) && (
          <div className="grid gap-2 px-1.5">
            <h2 id={headingId} className="text-[28px] leading-tight font-extrabold wrap-anywhere">
              {!installed.ctx
                ? 'Vault locked'
                : installed.unknown.has(pluginId)
                  ? pluginId
                  : 'Not installed'}
            </h2>
            <SafeModeNotice />
            {actions.said}
            {installed.listError && <FormMessage>{errorMessage(installed.listError)}</FormMessage>}
            <p className="text-sm text-muted-foreground">
              {!installed.ctx ? (
                'Unlock your vault to see this plugin. Which ones you installed is encrypted.'
              ) : installed.unknown.has(pluginId) ? (
                // Installed, as the account's record says: the library, which failed, says what it is.
                'You installed this plugin, but the server didn’t say what it is, so it can’t be shown now.'
              ) : from === 'library' && other ? (
                <>
                  No plugin with the ID <code>{pluginId}</code> is installed from the library.
                </>
              ) : (
                <>
                  No plugin with the ID <code>{pluginId}</code> is installed.
                </>
              )}
            </p>
            {/* Listed while the vault is locked too, in the desktop app. */}
            {other && (
              <Button size="sm" variant="outline" className="justify-self-start" asChild>
                <Link
                  to="/settings/installed/$pluginId"
                  params={{ pluginId }}
                  search={paneSearch(other)}
                  activeOptions={{ exact: true }}
                >
                  Open the one installed from a folder
                </Link>
              </Button>
            )}
          </div>
        )
      )}
      {actions.dialog}
    </section>
  );
}

/** The pane of a plugin whose version left the library, so it doesn't load: why, the newest to install, and Remove. */
function Gone({
  entry,
  other,
  actions,
  onRemove,
}: {
  entry: InstalledEntry;
  /** The other install of its ID on this device, if there is one. */
  other: InstalledEntry | null;
  actions: InstalledActions;
  onRemove: () => void;
}) {
  const newest = entry.update;
  return (
    <>
      <Notice
        tone="attention"
        actions={(describes) =>
          newest && (
            <Button
              size="sm"
              aria-describedby={describes}
              onClick={() => actions.ask(libraryRequest(newest))}
            >
              Install {newest.manifest.version}…
            </Button>
          )
        }
      >
        The version you installed is no longer in the library, so it doesn’t load. Pages keep its
        blocks.
        {entry.pulled && ` The plugin catalog pulled it: ${entry.pulled}`}
      </Notice>
      <Replaced entry={entry} other={other} />
      <div className="flex flex-wrap gap-2 px-1.5">
        <RemoveButton name={entry.name} onRemove={onRemove} />
      </div>
    </>
  );
}

/** Says another install of the ID runs here in a library plugin's place, with the way to that one. */
function Replaced({ entry, other }: { entry: InstalledEntry; other: InstalledEntry | null }) {
  if (!entry.replaced) return null;
  return (
    <Notice
      actions={(describes) =>
        other && (
          <Button size="sm" variant="outline" asChild>
            <Link
              to="/settings/installed/$pluginId"
              params={{ pluginId: entry.ref.id }}
              search={paneSearch(other)}
              // The other install's pane, at this path too: by the search, it isn't this page.
              activeOptions={{ exact: true }}
              aria-describedby={describes}
            >
              Open that one
            </Link>
          </Button>
        )
      }
    >
      {desktop
        ? 'A plugin installed from a folder on this computer replaces it here, until you remove that one.'
        : 'A development folder loaded in this tab replaces it here, until you remove that one.'}
    </Notice>
  );
}

function RemoveButton({ name, onRemove }: { name: string; onRemove: () => void }) {
  return (
    <Button
      aria-label={`Remove ${name}`}
      size="sm"
      variant="outline"
      className="text-destructive"
      onClick={onRemove}
    >
      Remove
    </Button>
  );
}

/** The pane of a plugin that shows as installed: one that runs here, or the library's where a folder's replaces it. */
function PaneBody({
  entry,
  plugin,
  other,
  actions,
  ctx,
  provenance,
  asked,
  onAsked,
  onRemove,
}: {
  entry: InstalledEntry;
  plugin: InstalledPlugin;
  /** The other install of its ID on this device, if there is one. */
  other: InstalledEntry | null;
  actions: InstalledActions;
  /** The open vault's session, or null while it is locked. */
  ctx: ClientContext | null;
  /** Whether the server has said which plugins are the catalog's. */
  provenance: Installed['provenance'];
  asked: boolean;
  onAsked: (() => void) | undefined;
  onRemove: () => void;
}) {
  const { store: pluginStore } = useAppPlugins();
  const { themes, safeMode } = usePlugins();
  const { manifest } = plugin;
  const { ref, update } = entry;
  // Where another install of the ID runs instead, it has no page access,
  // shortcuts, settings or parts of its own here.
  const here = !entry.replaced;
  const own = usePluginSettingsDialog(plugin, { here, asked, onAsked });
  const [candidate, setCandidate] = useState<PluginCandidate | null>(null);
  const [sharing, setSharing] = useState<PluginUpload | null>(null);
  const { folders, development } = pluginStore;
  const enable = (on: boolean) => void actions.act(() => pluginStore.enable(ref, on));
  const onSwitch = (
    <Switch
      checked={plugin.enabled}
      aria-label={`${manifest.name} enabled`}
      onCheckedChange={enable}
    />
  );
  const offHere = desktop ? 'on this computer' : 'in this browser';

  return (
    <>
      {entry.problem && (
        <Notice tone="attention">
          <span role="alert">{entry.problem}</span>
        </Notice>
      )}
      {entry.pulled && (
        <Notice tone="attention">The plugin catalog pulled this version: {entry.pulled}</Notice>
      )}
      <Replaced entry={entry} other={other} />
      {other?.replaced && (
        <Notice
          actions={(describes) => (
            <Button size="sm" variant="outline" asChild>
              <Link
                to="/settings/installed/$pluginId"
                params={{ pluginId: ref.id }}
                search={paneSearch(other)}
                activeOptions={{ exact: true }}
                aria-describedby={describes}
              >
                Open the library’s
              </Link>
            </Button>
          )}
        >
          You also installed {other.name} from the library. This one replaces it here, until you
          remove this one.
        </Notice>
      )}
      {update && (
        <Notice
          tone="update"
          actions={(describes) => (
            <Button
              size="sm"
              aria-describedby={describes}
              onClick={() => actions.ask(libraryRequest(update, manifest))}
            >
              Update…
            </Button>
          )}
        >
          Version {update.manifest.version} is in the{' '}
          {entry.from.kind === 'catalog' ? 'catalog' : 'library'}.
        </Notice>
      )}

      <PaneCard title="Runs on">
        {ref.library ? (
          <>
            <PaneLine name="Your account" note="Every device you sign in on">
              {onSwitch}
            </PaneLine>
            {here && plugin.enabled && (
              <PaneLine
                name={THIS_DEVICE}
                note={
                  entry.offHere
                    ? `Off ${offHere}. Your other devices still run it.`
                    : 'Off here leaves your other devices alone'
                }
              >
                <Switch
                  checked={!entry.offHere}
                  aria-label={`${manifest.name} on ${THIS_DEVICE.toLowerCase()}`}
                  onCheckedChange={(on) => void actions.act(() => pluginStore.setOffHere(ref, !on))}
                />
              </PaneLine>
            )}
          </>
        ) : plugin.development ? (
          <PaneLine
            name={desktop ? 'This computer only' : 'This tab only'}
            note={
              development && !development.keepsFolder ? (
                <>
                  You choose <code>{plugin.development}</code> again at each Reload
                </>
              ) : (
                <>
                  Read from <code>{plugin.development}</code> again at each Reload
                </>
              )
            }
          >
            <Reload
              pluginId={manifest.id}
              name={manifest.name}
              act={actions.act}
              onAsks={setCandidate}
            />
            {onSwitch}
          </PaneLine>
        ) : (
          <PaneLine name={THIS_DEVICE} note="Installed from a folder on this computer">
            {onSwitch}
          </PaneLine>
        )}
      </PaneCard>
      {here && manifest.access !== 'none' && (
        <PageAccessEditor plugin={ref} most={manifest.access} />
      )}
      {here && <CommandShortcuts pluginId={manifest.id} />}
      {here && !safeMode && themes.some((theme) => theme.pluginId === manifest.id) && (
        <PaneCard title="Themes">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <p className="min-w-40 flex-1">
              Choose one under Appearance, where you can preview it first.
            </p>
            <Button size="sm" variant="outline" asChild>
              <Link to="/settings/appearance">Open Appearance</Link>
            </Button>
          </div>
        </PaneCard>
      )}
      {here && <TakesOver plugin={plugin} />}

      {own.failures}
      <div className="flex flex-wrap gap-2 px-1.5">
        {own.button}
        {folders && ctx && !ref.library && !plugin.development && (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void actions.act(async () =>
                setSharing(await readUpload(await folders.files(manifest.id))),
              )
            }
          >
            Share to library…
          </Button>
        )}
        <RemoveButton name={manifest.name} onRemove={onRemove} />
      </div>

      <details className="px-1.5 text-sm">
        <summary className="cursor-pointer justify-self-start text-subtle-foreground">
          About this plugin
        </summary>
        <dl className="mt-3 grid gap-2.5">
          <Fact name="Kind">
            <Badge variant="secondary">{LEVELS[plugin.level].label}</Badge>{' '}
            {LEVELS[plugin.level].trust}
          </Fact>
          <Fact name="Asks for">{capitalized(ACCESS[manifest.access])}.</Fact>
          <Fact name="Works on">
            <span className="flex flex-wrap gap-1.5">
              <DeviceTags platforms={manifest.platforms} />
            </span>
            {manifest.platforms?.note && (
              <span className="mt-1 block text-muted-foreground">{manifest.platforms.note}</span>
            )}
          </Fact>
          <Fact name="From">
            {entry.from.kind === 'catalog' ? (
              <CatalogNote plugin={entry.from.listed} hash={plugin.key} />
            ) : entry.from.kind === 'server' ? (
              `This server’s library. Uploaded by ${entry.from.owner}${entry.from.mine ? ' (you)' : ''}.${entry.from.onlyMe ? ' Only you see it in the library.' : ''}`
            ) : entry.from.kind === 'library' ? (
              // Known, it is one the library no longer lists, which says nothing more of it.
              `This server’s library.${
                provenance === 'unavailable'
                  ? ' This server couldn’t say whether it comes from the public plugin catalog.'
                  : provenance === 'checking'
                    ? ' Checking whether it comes from the public plugin catalog…'
                    : ''
              }`
            ) : plugin.development ? (
              <>
                The development folder <code>{plugin.development}</code>, read again at each Reload.
              </>
            ) : (
              'A folder on this computer.'
            )}
          </Fact>
          <Fact name="ID">
            <code>{manifest.id}</code>
          </Fact>
          {entry.listing && (
            <Fact name="Versions">
              <ul className="grid gap-2" aria-label={`${manifest.name} versions`}>
                {entry.listing.versions.map((version) => (
                  <li key={version.hash} className="grid gap-0.5">
                    <span>
                      {version.manifest.version}, {day(version.uploadedAt)}, {size(version.size)}
                      {version.hash === plugin.key && ', installed'}
                    </span>
                    <code className="text-xs break-all text-muted-foreground">{version.hash}</code>
                  </li>
                ))}
              </ul>
            </Fact>
          )}
        </dl>
      </details>

      {own.dialog}
      <Approval
        candidate={candidate}
        onDone={() => setCandidate(null)}
        onApprove={(chosen) => actions.act(() => pluginStore.approve(chosen)).then(() => {})}
      />
      {folders && ctx && (
        <ConfirmUpload
          ctx={ctx}
          upload={sharing}
          onDone={() => setSharing(null)}
          onUpload={(upload, visibility) =>
            actions
              .act(async () => {
                const shared = await uploadAndInstall(pluginStore, upload, visibility);
                return `Shared ${shared.manifest.name} ${shared.manifest.version} to the library and installed it on all your devices.`;
              })
              .then(() => {})
          }
        />
      )}
    </>
  );
}

/** One line of About this plugin: what it is about, and what it says. */
function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2.5">
      <dt className="text-[13px] leading-5 text-muted-foreground">{name}</dt>
      <dd className="wrap-anywhere">{children}</dd>
    </div>
  );
}

/**
 * Reload for a development plugin: the desktop and a browser that kept
 * the folder read it again; any other browser asks for it again.
 */
function Reload({
  pluginId,
  name,
  act,
  onAsks,
}: {
  pluginId: string;
  name: string;
  act: InstalledActions['act'];
  onAsks: (candidate: PluginCandidate) => void;
}) {
  const { store: pluginStore } = useAppPlugins();
  const { folders, development } = pluginStore;
  const reload = (read: () => Promise<PluginCandidate | null> | undefined) =>
    act(async () => {
      const asks = await read();
      if (asks) onAsks(asks);
    });
  if (development && !development.keepsFolder)
    return (
      <ChooseFolder
        label="Reload…"
        name={`${name}’s folder`}
        phone="Reloading needs a computer."
        onFolder={(files) => reload(() => development.reload(pluginId, { files })).then(() => {})}
      />
    );
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() =>
        void reload(() => folders?.reload(pluginId) ?? development?.reload(pluginId, null))
      }
    >
      Reload
    </Button>
  );
}
