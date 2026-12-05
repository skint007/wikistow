import { isReplaceable, type Manifest } from '@wikistow/plugin-sdk';
import type { TFunction } from 'i18next';
import type { ReactNode } from 'react';
import { Trans } from 'react-i18next';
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
import type { ApprovalRequest } from './store';
import { textLocale, useT } from '../i18n';

const listed = (items: string[]) =>
  new Intl.ListFormat(textLocale(), { type: 'conjunction' }).format(items);

/** The parts of the app a manifest replaces, by the names this app knows. */
const replacedParts = (t: TFunction<'plugins'>, manifest: Manifest) =>
  (manifest.replaces ?? []).filter(isReplaceable).map((region) => t(`replaceable.${region}.part`));

/** What confirming an approval does, as its button says it. */
export type ApprovalVerb = 'install' | 'update' | 'load' | 'upload' | 'publish';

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
  verb?: ApprovalVerb;
  children?: ReactNode;
}) {
  const { t } = useT('plugins');
  const { store: pluginStore } = useAppPlugins();
  // A browser without the File System Access picker asks for the folder again.
  const keepsFolder = pluginStore.development?.keepsFolder ?? true;
  const verb: ApprovalVerb =
    action ?? (candidate?.replaces ? 'update' : candidate?.development ? 'load' : 'install');
  const parts = candidate ? replacedParts(t, candidate.manifest) : [];
  return (
    <Dialog open={candidate !== null} onOpenChange={(open) => !open && onDone()}>
      {candidate && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t(`approval.title.${verb}`, {
                name: candidate.manifest.name,
                version: candidate.manifest.version,
              })}
            </DialogTitle>
            <DialogDescription>
              {candidate.manifest.description ?? candidate.manifest.id}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 text-sm">
            <p>
              <Badge variant="secondary">{t(`levels.${candidate.level}.label`)}</Badge>{' '}
              {t(`levels.${candidate.level}.trust`)}
            </p>
            <p>{t('approval.asks', { access: t(`access.${candidate.manifest.access}`) })}</p>
            <ApprovalDevices platforms={candidate.manifest.platforms} />
            {parts.length > 0 && <p>{t('approval.replaces', { parts: listed(parts) })}</p>}
            {fencesOf(candidate.manifest).length > 0 && (
              <p>{t('approval.fences', { languages: listed(fencesOf(candidate.manifest)) })}</p>
            )}
            {candidate.replaces && <Replaces candidate={candidate} />}
            {candidate.development && (
              <p>
                {t(keepsFolder ? 'approval.developmentRead' : 'approval.developmentChoose', {
                  folder: candidate.development,
                })}
                {!desktop && ` ${t('approval.developmentTab')}`}
              </p>
            )}
            {candidate.hash && (
              <p className="text-muted-foreground">
                <Trans
                  t={t}
                  i18nKey="approval.hash"
                  components={{ 1: <code className="break-all">{candidate.hash}</code> }}
                />
              </p>
            )}
            {children}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={onDone}>
              {t('approval.cancel')}
            </Button>
            <Button onClick={() => void onApprove(candidate).then(onDone)}>
              {t(`approval.verb.${verb}`)}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}

/** The version an update replaces, and whether its trust level or page access change. */
function Replaces({ candidate }: { candidate: ApprovalRequest }) {
  const { t } = useT('plugins');
  const { replaces } = candidate;
  if (!replaces) return null;
  const levelChanges = replaces.level !== candidate.level;
  const accessChanges = replaces.access !== candidate.manifest.access;
  return (
    <p>
      {t('approval.replacesVersion', { version: replaces.version })}{' '}
      {levelChanges && (
        <strong>
          {t('approval.levelChanges', {
            from: t(`levels.${replaces.level}.label`),
            to: t(`levels.${candidate.level}.label`),
          })}{' '}
        </strong>
      )}
      {accessChanges && (
        <strong>
          {t('approval.accessChanges', {
            from: t(`access.${replaces.access}`),
            to: t(`access.${candidate.manifest.access}`),
          })}
        </strong>
      )}
      {!levelChanges && !accessChanges && t('approval.same')}
    </p>
  );
}
