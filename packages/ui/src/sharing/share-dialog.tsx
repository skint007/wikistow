import type { FolderId, ShareId, SpaceId } from '@wikistow/client';
import { liveShares } from '@wikistow/client/sharing-model';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Trans } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { sharesQuery, spaceKeysQuery, treeQuery } from '../data/queries';
import { useT } from '../i18n';
import { useClient } from '../vault/store';
import { AccessPanel } from './access-panel';
import { FirstShare } from './first-share';
import { useKeyReview } from './key-change';
import { sharingMessage } from './messages';
import { shareTarget } from './model';
import { shareName } from './names';
import { Named } from './text';
import { HoldOpen, useHoldOpen } from '@/components/use-action';

/**
 * The Share dialog for a folder, or the whole space for a null root: share
 * it the first time, or see and change who has access. Opened from the
 * page's Share button, the folder menu and the space menu, by owners only.
 * A folder inside a share, or holding one, points to that share instead:
 * shares don't nest, so that one stops being shared first.
 */
export function ShareDialog({
  spaceId,
  rootId,
  open,
  onOpenChange,
}: {
  spaceId: SpaceId;
  rootId: FolderId | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  // The folder shown: a folder inside a share switches to that share.
  const [shown, setShown] = useState(rootId);
  // What stopping sharing did. Opened from the folder above, the dialog goes
  // back to it, which can be shared now; opened on the share, it says only that.
  const [ended, setEnded] = useState<{
    message: ReactNode;
    alone: boolean;
    shareId: ShareId;
  } | null>(null);
  useEffect(() => {
    if (open) setShown(rootId);
  }, [open, rootId]);
  // Only on opening: a page's folder changes when the share above it ends,
  // and the outcome stays.
  useEffect(() => {
    if (open) setEnded(null);
  }, [open]);
  const tree = useQuery({ ...treeQuery(ctx, spaceId), enabled: open });
  const shares = useQuery({ ...sharesQuery(ctx, spaceId), enabled: open });
  const keys = useQuery({ ...spaceKeysQuery(ctx, spaceId), enabled: open });
  const { panel, review, labels } = useKeyReview(open);
  const { locked, hold } = useHoldOpen();

  const failed = tree.error ?? shares.error ?? keys.error;
  const owners = keys.data?.listed.map((owner) => owner.identity.id) ?? [];
  // A share rooted in the trash is in nobody's way, as the server has it.
  const live = shares.data && tree.data ? liveShares(shares.data, tree.data.folders) : undefined;
  const target =
    tree.data && live ? shareTarget({ shares: live, folders: tree.data.folders }, shown) : null;
  const name = shareName(tree.data, shown);

  const body = () => {
    if (failed) {
      return (
        <p role="alert" className="text-sm text-destructive">
          {sharingMessage(failed)}
        </p>
      );
    }
    if (!target || !keys.data)
      return <p className="text-sm text-muted-foreground">{t('shareDialog.loading')}</p>;
    switch (target.kind) {
      case 'new':
        return (
          <FirstShare spaceId={spaceId} rootId={shown} ownerIds={new Set(owners)} review={review} />
        );
      case 'shared':
        return (
          <AccessPanel
            spaceId={spaceId}
            share={target.share}
            owners={owners}
            review={review}
            onEnded={(message) => {
              setEnded({ message, alone: shown === rootId, shareId: target.share.shareId });
              setShown(rootId);
            }}
          />
        );
      case 'inside':
      case 'holds': {
        const other = shareName(tree.data, target.share.rootId);
        // How many shares sit inside the space or folder that can't be shared.
        const held =
          target.kind === 'holds' && tree.data && live
            ? live.filter(
                (share) =>
                  shown === null ||
                  shareTarget({ shares: [share], folders: tree.data.folders }, shown).kind ===
                    'holds',
              ).length
            : 0;
        return (
          <div className="grid gap-3">
            <p className="text-sm">
              <Trans
                t={t}
                i18nKey={
                  target.kind === 'inside'
                    ? target.share.rootId === null
                      ? 'shareDialog.insideSpace'
                      : 'shareDialog.insideFolder'
                    : held > 1
                      ? 'shareDialog.holdsMany'
                      : 'shareDialog.holdsOne'
                }
                {...(held > 1 ? { count: held } : {})}
                components={{ name: <Named text={name} />, other: <Named text={other} /> }}
              />{' '}
              {target.kind === 'inside'
                ? t('shareDialog.noNestInside')
                : held > 1
                  ? shown === null
                    ? t('shareDialog.noNestSpaceMany')
                    : t('shareDialog.noNestFolderMany')
                  : shown === null
                    ? t('shareDialog.noNestSpaceOne')
                    : t('shareDialog.noNestFolderOne')}
            </p>
            <div>
              <Button variant="secondary" onClick={() => setShown(target.share.rootId)}>
                {t('shareDialog.openIts')}
              </Button>
            </div>
          </div>
        );
      }
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dialogClassName="sm:max-w-xl" {...labels} locked={locked}>
        <HoldOpen value={hold}>
          {panel}
          {/* Kept mounted under the key-change warning, so what was being done survives it. */}
          <div className="grid gap-4" hidden={panel !== null}>
            <DialogHeader>
              <DialogTitle>
                <Trans
                  t={t}
                  i18nKey="shareDialog.title"
                  components={{ name: <Named text={name} /> }}
                />
              </DialogTitle>
              <DialogDescription>
                {shown === null ? t('shareDialog.aboutSpace') : t('shareDialog.aboutFolder')}
              </DialogDescription>
            </DialogHeader>
            {open && ended && (ended.alone || target?.kind !== 'shared') && (
              <p role="status" className="text-sm font-bold">
                {ended.message}
              </p>
            )}
            {/* Until the list drops the ended share, the folder still looks held by it. */}
            {open &&
              !ended?.alone &&
              !(ended && live?.some((share) => share.shareId === ended.shareId)) &&
              body()}
          </div>
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}
