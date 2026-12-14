import { CryptoError, fingerprint, type DirectoryEntry, type SpaceId } from '@wikistow/client';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Trans } from 'react-i18next';
import { plainText } from '@/components/name';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { runCommand } from '../commands/command';
import { addCoOwner } from '../commands/sharing-commands';
import { refreshAccess } from '../data/queries';
import { useT } from '../i18n';
import { useClient } from '../vault/store';
import { sharingMessage } from './messages';
import { useOwnerRequirements, useOwnerStanding } from './owner-standing';
import { Named } from './text';
import { ErrorLine, HoldOpen, useAction, useHoldOpen } from '@/components/use-action';

/**
 * Add a co-owner again after they replaced their keys (protocol sections
 * 4.6 and 7.6): every key of the space sealed to their new key, and an
 * owner statement naming it, so the space's members accept them again.
 * Until then nobody but them opens what they seal, and this app seals
 * nothing in the space.
 */
export function AddAgainDialog({
  spaceId,
  spaceName,
  owner,
  name,
  onRemove,
  onClose,
  onDone,
}: {
  spaceId: SpaceId;
  spaceName: string;
  /** The owner at the new key the app followed, as the directory lists them. */
  owner: DirectoryEntry;
  name: string;
  /** Remove them as an owner instead, in the owner dialog. */
  onRemove: () => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const queryClient = useQueryClient();
  const satisfies = useOwnerRequirements(spaceId);
  // Whether this person may act as an owner here is checked as the dialog
  // opens: adding waits for the answer, which a click sooner would find
  // missing and fail (#1144). Null is the space list not read yet, as the
  // dialog opens only for a space this person owns.
  const standing = useOwnerStanding(spaceId);
  const checking = standing === 'checking' || standing === null;
  // A folder still at keys only their old key made can't be passed on to
  // their new key: their own app moves it when they finish (section 4.6).
  const { busy, error, run } = useAction((caught) =>
    caught instanceof CryptoError && caught.code === 'key-version'
      ? t('addAgain.oldKeyFolder', { name: plainText(name) })
      : sharingMessage(caught),
  );
  const { locked, hold } = useHoldOpen();
  const [progress, setProgress] = useState<string | null>(null);
  const add = () =>
    run(async () => {
      await runCommand(
        addCoOwner,
        { spaceId, person: { ...owner, foundBy: null } },
        {
          satisfies,
          ctx,
          onProgress: ({ records, total }) =>
            setProgress(t('addAgain.sealing', { records, total })),
        },
      );
      await refreshAccess(queryClient, ctx);
      onDone();
    });
  return (
    <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent dialogClassName="sm:max-w-lg" locked={locked || busy}>
        <HoldOpen value={hold}>
          <DialogHeader>
            <DialogTitle>
              <Trans t={t} i18nKey="addAgain.title" components={{ name: <Named text={name} /> }} />
            </DialogTitle>
            <DialogDescription>
              <Trans
                t={t}
                i18nKey="addAgain.about"
                components={{ name: <Named text={name} />, space: <Named text={spaceName} /> }}
              />
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm">{t('addAgain.check')}</p>
          <p className="font-mono text-sm break-all" data-testid="add-again-fingerprint">
            {fingerprint(owner.identity)}
          </p>
          <p className="text-sm">{t('addAgain.warning')}</p>
          {progress && busy && (
            <p role="status" className="text-sm font-bold">
              {progress}
            </p>
          )}
          <ErrorLine error={error} />
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {t('common.notNow')}
            </Button>
            <Button variant="outline" disabled={busy} onClick={onRemove}>
              {t('addAgain.removeInstead')}
            </Button>
            <Button disabled={busy || checking} onClick={() => void add()}>
              {t('addAgain.add')}
            </Button>
          </DialogFooter>
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}
