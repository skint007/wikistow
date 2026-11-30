import {
  isReplaceable,
  type Manifest,
  type PageAccess,
  type TrustLevel,
} from '@wikistow/plugin-sdk';
import type { ReactNode } from 'react';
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
import { useAppPlugins } from './app-plugins';
import { ApprovalDevices } from './devices';
import { REPLACED } from './places';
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

const listed = new Intl.ListFormat('en', { type: 'conjunction' });

/** The parts of the app a manifest replaces, by the names this app knows. */
const replacedParts = (manifest: Manifest) =>
  (manifest.replaces ?? []).filter(isReplaceable).map((region) => REPLACED[region].part);

/** The bare fence languages a manifest claims (`fences`), in its order. */
const fencesOf = (manifest: Manifest) => Object.keys(manifest.fences ?? {});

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
