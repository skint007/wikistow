import type { PluginCandidate } from '@wikistow/contracts';
import {
  isReplaceable,
  type Manifest,
  type PageAccess,
  type TrustLevel,
} from '@wikistow/plugin-sdk';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { desktop } from '../desktop';
import { useVault } from '../vault/store';
import { ChooseFolder } from './choose-folder';
import { ApprovalDevices } from './devices';
import { pickFolder } from './development';
import { Library } from './library-settings';
import { REPLACED } from './places';
import { useAppPlugins } from './app-plugins';
import { usePlugins } from './runtime';
import type { ApprovalRequest } from './store';

export const LEVELS: Record<TrustLevel, { label: string; trust: string }> = {
  theme: {
    label: 'Theme',
    trust:
      'It changes how WikiStow looks, and can hide or restyle anything in it. It runs no code.',
  },
  script: {
    label: 'Script',
    trust:
      'Its code runs in a sandbox of its own, with no network. It reaches only the pages you give it in Page access, and its work is time-limited.',
  },
  app: {
    label: 'App',
    trust:
      'Its code runs inside WikiStow with WikiStow’s own trust: it can read everything this window shows and use your account on the server. Page access limits what it asks for, but it isn’t a sandbox. Install it only if you trust whoever made it.',
  },
};

export const ACCESS: Record<PageAccess, string> = {
  none: 'no pages',
  read: 'reading the pages you choose',
  write: 'reading and changing drafts in the pages you choose',
};

export const message = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong.';

const listed = new Intl.ListFormat('en', { type: 'conjunction' });

/** The parts of the app a manifest replaces, by the names this app knows. */
const replacedParts = (manifest: Manifest) =>
  (manifest.replaces ?? []).filter(isReplaceable).map((region) => REPLACED[region].part);

/** The bare fence languages a manifest claims (`fences`), in its order. */
const fencesOf = (manifest: Manifest) => Object.keys(manifest.fences ?? {});

/** Says safe mode is on, with the way out, in Settings wherever plugins are listed. */
export function SafeModeNotice() {
  const { runtime: pluginRuntime } = useAppPlugins();
  const { safeMode } = usePlugins();
  if (!safeMode) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      Safe mode: no plugins are running.
      <Button size="sm" variant="outline" onClick={() => void pluginRuntime.setSafeMode(false)}>
        Turn plugins back on
      </Button>
    </div>
  );
}

/**
 * What the Plugins page shows: its tab, and what is searched for. Only
 * the Library tab is left: Installed is a section of Settings.
 */
export type PluginsView = { tab: 'library'; query: string };

/** Whether `text` (a plugin's name and description) holds what is searched for. */
export const matches = (query: string, text: string) =>
  text.toLowerCase().includes(query.trim().toLowerCase());

export const itemText = (manifest: Pick<Manifest, 'name' | 'description'>) =>
  `${manifest.name} ${manifest.description ?? ''}`;

/**
 * The Plugins page's install buttons: in the desktop app, install a plugin
 * folder, or load one for development; in a computer's browser, with the
 * vault open, load one for development in this tab. Each asks for approval
 * first, and once approved opens the plugin's pane in Settings → Installed,
 * where its pages are chosen: the page these buttons are on doesn't list it.
 */
export function InstallFromFolder() {
  const { store: pluginStore, runtime: pluginRuntime } = useAppPlugins();
  const vault = useVault();
  const [candidate, setCandidate] = useState<PluginCandidate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const shows = useRef(true);
  useEffect(() => {
    shows.current = true;
    return () => {
      shows.current = false;
    };
  }, []);
  const { folders, development } = pluginStore;
  if (!folders && !(development && vault.status === 'unlocked')) return null;
  /** Run a change, then list the plugins afresh. Resolves whether it went through. */
  const act = async (run: () => Promise<unknown>) => {
    setError(null);
    let done = true;
    try {
      await run();
    } catch (failure) {
      setError(message(failure));
      done = false;
    }
    await pluginRuntime.refresh();
    return done;
  };
  const pick = (kind: 'install' | 'development') =>
    act(async () => setCandidate((await folders?.pick(kind)) ?? null));
  return (
    <>
      {folders ? (
        <>
          <Button size="sm" onClick={() => void pick('install')}>
            Install plugin…
          </Button>
          <Button size="sm" variant="outline" onClick={() => void pick('development')}>
            Load development folder…
          </Button>
        </>
      ) : (
        development && (
          <ChooseFolder
            label="Load development folder…"
            name="Development folder"
            phone="Loading a development folder needs a computer."
            onFolder={async (files) => {
              await act(async () => setCandidate(await development.load({ files })));
            }}
            onPick={
              development.keepsFolder
                ? () =>
                    void act(async () => {
                      const chosen = await pickFolder();
                      if (chosen) setCandidate(await development.load(chosen));
                    })
                : undefined
            }
          />
        )
      )}
      {error && (
        <p role="alert" className="basis-full text-sm text-destructive">
          {error}
        </p>
      )}
      <Approval
        candidate={candidate}
        onDone={() => setCandidate(null)}
        onApprove={async (chosen) => {
          // To the new plugin's pane, unless the person left this page meanwhile.
          if ((await act(() => pluginStore.approve(chosen))) && shows.current)
            await navigate({
              to: '/settings/installed/$pluginId',
              params: { pluginId: chosen.manifest.id },
            });
        }}
      />
    </>
  );
}

/**
 * What is left of the Plugins page until This server and Build and test
 * have pages of their own (#795): the server's library (`Library`), once
 * the vault is open. The plugins installed here are Settings → Installed
 * (`InstalledSection`).
 */
export function PluginSettings({ tab, query }: PluginsView) {
  const { store: pluginStore } = useAppPlugins();
  const vault = useVault();
  return (
    <div className="grid gap-4">
      {vault.status === 'unlocked' ? (
        <Library ctx={vault.ctx} tab={tab} query={query} />
      ) : (
        <p className="text-sm text-muted-foreground">
          {pluginStore.folders
            ? 'Unlock your vault to see the plugins you installed from the library, and the library. Which ones you installed is encrypted.'
            : 'Unlock your vault to see your plugins. Which ones you installed is encrypted.'}
        </p>
      )}
    </div>
  );
}

/**
 * Ask the person to approve a plugin before it runs: its name, version,
 * trust level, the most page access it may ask for, the devices it says
 * it works on (warning when this isn't one) and the hash approved,
 * and for an update what it replaces, with any change of level or access.
 * `verb` names what confirming does, if not installing, updating or
 * loading; `children` go after the hash.
 */
export function Approval<T extends ApprovalRequest>({
  candidate,
  onDone,
  onApprove,
  verb: action,
  children,
}: {
  candidate: T | null;
  onDone: () => void;
  onApprove: (candidate: T) => Promise<void>;
  verb?: string;
  children?: ReactNode;
}) {
  const { store: pluginStore } = useAppPlugins();
  // A browser without the File System Access picker asks for the folder again.
  const keepsFolder = pluginStore.development?.keepsFolder ?? true;
  const level = candidate ? LEVELS[candidate.level] : null;
  const verb =
    action ?? (candidate?.replaces ? 'Update' : candidate?.development ? 'Load' : 'Install');
  return (
    <Dialog open={candidate !== null} onOpenChange={(open) => !open && onDone()}>
      {candidate && level && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {verb} {candidate.manifest.name} {candidate.manifest.version}?
            </DialogTitle>
            <DialogDescription>
              {candidate.manifest.description ?? candidate.manifest.id}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 text-sm">
            <p>
              <Badge variant="secondary">{level.label}</Badge> {level.trust}
            </p>
            <p>It asks for {ACCESS[candidate.manifest.access]}.</p>
            <ApprovalDevices platforms={candidate.manifest.platforms} />
            {replacedParts(candidate.manifest).length > 0 && (
              <p>
                It replaces {listed.format(replacedParts(candidate.manifest))} with its own. You can
                use the app’s own again in Settings → Installed.
              </p>
            )}
            {fencesOf(candidate.manifest).length > 0 && (
              <p>
                It draws {listed.format(fencesOf(candidate.manifest))} code blocks as its own, on
                every page you open, whoever wrote them. You can show them as code again in Settings
                → Installed.
              </p>
            )}
            {candidate.replaces && <Replaces candidate={candidate} />}
            {candidate.development && (
              <p>
                Development:{' '}
                {keepsFolder
                  ? `its code is read from ${candidate.development} again at each Reload`
                  : `you choose ${candidate.development} again at each Reload`}
                , without asking again unless it asks for more.
                {!desktop &&
                  ' It runs in this tab only, until you close or reload the tab or remove it.'}
              </p>
            )}
            {candidate.hash && (
              <p className="text-muted-foreground">
                Its files’ SHA-256, which this approval is for:{' '}
                <code className="break-all">{candidate.hash}</code>
              </p>
            )}
            {children}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={onDone}>
              Cancel
            </Button>
            <Button onClick={() => void onApprove(candidate).then(onDone)}>{verb}</Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}

/** The version an update replaces, and whether its trust level or page access change. */
function Replaces({ candidate }: { candidate: ApprovalRequest }) {
  const { replaces } = candidate;
  if (!replaces) return null;
  const levelChanges = replaces.level !== candidate.level;
  const accessChanges = replaces.access !== candidate.manifest.access;
  return (
    <p>
      It replaces version {replaces.version}.{' '}
      {levelChanges && (
        <strong>
          Its trust level changes from {LEVELS[replaces.level].label} to{' '}
          {LEVELS[candidate.level].label}.{' '}
        </strong>
      )}
      {accessChanges && (
        <strong>
          It asked for {ACCESS[replaces.access]}, and now asks for{' '}
          {ACCESS[candidate.manifest.access]}.
        </strong>
      )}
      {!levelChanges && !accessChanges && 'Its trust level and page access stay the same.'}
    </p>
  );
}
