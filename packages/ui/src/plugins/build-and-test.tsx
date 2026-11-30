import type { PluginCandidate } from '@wikistow/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { aiStatusQuery } from '../ai/session';
import { desktop } from '../desktop';
import { SettingRow, SettingsCard, SettingsPage } from '../settings/rows';
import { useAppPlugins } from './app-plugins';
import { Approval } from './approval';
import { ChooseFolder, useChoosesFolders } from './choose-folder';
import { pickFolder } from './development';
import { paneSearch, useInstalled, type InstalledEntry } from './installed';
import { useInstalledActions, type InstalledActions } from './installed-actions';
import { EntryBadge, KindBadge } from './installed-list';
import { Reload } from './installed-pane';

/** A folder read for approval, and whether approving it opens the plugin's pane. */
type Asked = { candidate: PluginCandidate; opens: boolean };

/**
 * Settings' Build and test section (#795), for whoever makes plugins and
 * for when one misbehaves:
 *
 * - **Build one with the assistant** opens the plugin workshop, where
 *   there is one now: not in safe mode, and not on a server without AI.
 * - **Install a plugin from a folder**, in the desktop app, and **Load a
 *   development folder**, there and in a computer's browser while the
 *   vault is open. Each asks for approval first, and once approved opens
 *   the plugin's pane under Installed, where its pages are chosen.
 * - The development folders loaded here, each with **Reload**. One opens
 *   as the installed plugin it is.
 * - **Open without plugins**: the safe mode shortcut, and a button that
 *   does the same. While safe mode is on, the button turns plugins back on.
 */
export function BuildAndTestSection() {
  const { store: pluginStore, runtime: pluginRuntime } = useAppPlugins();
  const { entries, ctx, safeMode } = useInstalled();
  const actions = useInstalledActions();
  const { data: ai } = useQuery(aiStatusQuery);
  const computer = useChoosesFolders();
  const navigate = useNavigate();
  const [asked, setAsked] = useState<Asked | null>(null);
  // Whether this section still shows, for an approval that finishes after the person left it.
  const shows = useRef(true);
  useEffect(() => {
    shows.current = true;
    return () => {
      shows.current = false;
    };
  }, []);
  // The approval open now, for one that finishes after the person dismissed it or went on to another.
  const open = useRef<Asked | null>(null);
  useEffect(() => {
    open.current = asked;
  }, [asked]);

  const { folders, development } = pluginStore;
  // A browser's development folders are the open account's: locked, the
  // approval goes at once, and stays gone. The desktop app's folders stay.
  const locked = !folders && !ctx;
  useEffect(() => {
    if (locked) setAsked(null);
  }, [locked]);
  /** Read a folder the person chose, and ask them to approve what it holds. */
  const ask = (read: () => Promise<PluginCandidate | null | undefined>) =>
    actions.act(async () => {
      const candidate = await read();
      if (candidate) setAsked({ candidate, opens: true });
    });
  const loaded = entries.filter(
    (entry) => entry.from.kind === 'folder' && entry.from.development !== null,
  );

  return (
    <SettingsPage id="build-and-test">
      {actions.said}
      <SettingsCard>
        {ai?.enabled && !safeMode && (
          <SettingRow
            name="Build one with the assistant"
            state="Describe a plugin, and the assistant writes it in the workshop"
            action={
              <Button size="sm" variant="outline" asChild>
                <Link to="/workshop">Open the workshop</Link>
              </Button>
            }
          />
        )}
        {folders && (
          <SettingRow
            name="Install a plugin from a folder"
            state="A built plugin in a folder on this computer, to run on this computer only"
            action={
              <Button
                size="sm"
                variant="outline"
                // Two rows choose a folder: this says what for.
                aria-label="Choose folder to install…"
                onClick={() => void ask(() => folders.pick('install'))}
              >
                Choose folder…
              </Button>
            }
          />
        )}
        <SettingRow
          name="Load a development folder"
          state={
            folders
              ? 'Runs a plugin from a folder on this computer, read again at each Reload'
              : !computer
                ? 'Loading a development folder needs a computer.'
                : !ctx
                  ? 'Unlock your vault to load one.'
                  : 'Runs a plugin from a folder on this computer, in this tab only'
          }
          action={
            folders ? (
              <Button
                size="sm"
                variant="outline"
                aria-label="Choose folder to load…"
                onClick={() => void ask(() => folders.pick('development'))}
              >
                Choose folder…
              </Button>
            ) : (
              development &&
              computer &&
              ctx && (
                <ChooseFolder
                  label="Choose folder…"
                  called="Choose folder to load…"
                  name="Development folder"
                  onFolder={async (files) => {
                    await ask(() => development.load({ files }));
                  }}
                  onPick={
                    development.keepsFolder
                      ? () =>
                          void ask(async () => {
                            const chosen = await pickFolder();
                            return chosen && development.load(chosen);
                          })
                      : undefined
                  }
                />
              )
            )
          }
        />
      </SettingsCard>
      {loaded.length > 0 && (
        <SettingsCard title={folders ? 'Loaded on this computer' : 'Loaded in this tab'}>
          <ul aria-label="Development folders" className="divide-y divide-border">
            {loaded.map((entry) => (
              <LoadedRow
                key={entry.key}
                entry={entry}
                keepsFolder={development?.keepsFolder ?? true}
                act={actions.act}
                onAsks={(candidate) => setAsked({ candidate, opens: false })}
              />
            ))}
          </ul>
        </SettingsCard>
      )}
      <SettingsCard title="If something breaks">
        <SettingRow
          name="Open without plugins"
          state={
            safeMode
              ? desktop
                ? 'Safe mode is on: no plugins are running.'
                : 'Safe mode is on in this tab: no plugins are running.'
              : desktop
                ? 'Ctrl+Shift+Alt+P restarts the app without plugins'
                : 'Ctrl+Shift+Alt+P, or ?safe-mode in the address, opens this tab without plugins'
          }
          action={
            // One button either way, so the focus stays on it as safe mode comes and goes.
            <Button
              size="sm"
              variant="outline"
              onClick={() => void pluginRuntime.setSafeMode(!safeMode)}
            >
              {safeMode
                ? 'Turn plugins back on'
                : desktop
                  ? 'Restart without plugins'
                  : 'Reload without plugins'}
            </Button>
          }
        />
      </SettingsCard>
      <Approval
        candidate={locked ? null : (asked?.candidate ?? null)}
        // Only the approval this was drawn for closes, not one opened since.
        onDone={() => setAsked((now) => (now === asked ? null : now))}
        onApprove={async (chosen) => {
          const approved = await actions.act(() => pluginStore.approve(chosen));
          // A folder newly installed or loaded opens as the installed plugin
          // it now is, unless the person left this section meanwhile, or
          // dismissed the approval and went on to something else here. One
          // read again, which asks for more than before, stays in the list.
          if (approved && asked?.opens && shows.current && open.current === asked)
            await navigate({
              to: '/settings/installed/$pluginId',
              params: { pluginId: chosen.manifest.id },
            });
        }}
      />
    </SettingsPage>
  );
}

/**
 * One development folder loaded here: the plugin's name, kind and folder,
 * and **Reload**. The whole row opens the plugin's pane under Installed:
 * its name is the link, stretched over the row, with Reload above it.
 */
function LoadedRow({
  entry,
  keepsFolder,
  act,
  onAsks,
}: {
  entry: InstalledEntry;
  /** Whether Reload reads the folder again by itself, or the person chooses it again. */
  keepsFolder: boolean;
  act: InstalledActions['act'];
  /** The folder now asks for more than was approved. */
  onAsks: (candidate: PluginCandidate) => void;
}) {
  const name = useId();
  const badges = useId();
  const folder = useId();
  const development = entry.from.kind === 'folder' ? entry.from.development : null;
  return (
    <li
      aria-label={entry.name}
      className="relative flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 first:rounded-t-card last:rounded-b-card hover:tint"
    >
      <div className="min-w-44 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            to="/settings/installed/$pluginId"
            params={{ pluginId: entry.ref.id }}
            search={paneSearch(entry)}
            id={name}
            // Read after its name: its kind, any badge, and its folder.
            aria-describedby={`${badges} ${folder}`}
            className="font-bold wrap-anywhere outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
          >
            {entry.name}
          </Link>
          <span id={badges} className="contents">
            <KindBadge entry={entry} />
            <EntryBadge entry={entry} />
          </span>
        </div>
        <div id={folder} className="text-[13px] wrap-anywhere text-muted-foreground">
          {keepsFolder ? (
            <>
              Read from <code>{development}</code> again at each Reload
            </>
          ) : (
            <>
              You choose <code>{development}</code> again at each Reload
            </>
          )}
        </div>
      </div>
      {/* Above the row's link, which covers the row. */}
      <div className="relative flex items-center gap-2">
        <Reload
          pluginId={entry.ref.id}
          name={entry.name}
          // One Reload per folder: each is read with the plugin it reloads.
          describedBy={name}
          act={act}
          onAsks={onAsks}
        />
      </div>
      <ChevronRight
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground"
        strokeWidth={1.75}
      />
    </li>
  );
}
