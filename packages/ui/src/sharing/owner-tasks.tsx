import { ownerOperations, type IdentityId, type SpaceId } from '@wikistow/client';
import { useQuery } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Trans } from 'react-i18next';
import { useT } from '../i18n';
import { spaceKeysQuery } from '../data/queries';
import { useClient } from '../vault/store';
import { peopleQuery } from './people';
import { Named } from './text';

/**
 * Ownership work this app has started and must finish (protocol section
 * 7.6): an owner removal that didn't go through, which blocks every other
 * owner action here until it does, and the key renewal a new owner owes
 * after a transfer. Each opens a dialog that shows who keeps access first.
 */
export function OwnerTasks({
  spaceId,
  onRetryRemoval,
  onRenew,
}: {
  spaceId: SpaceId;
  onRetryRemoval: (ownerId: IdentityId) => void;
  onRenew: (previousOwner: IdentityId) => void;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const { data: keys } = useQuery(spaceKeysQuery(ctx, spaceId));
  const removing = keys ? ownerOperations.removalPending(ctx, keys) : [];
  const handedBy = keys ? ownerOperations.transferPending(ctx, keys) : null;
  const ids = [...removing.map((o) => o.id), ...(handedBy ? [handedBy.id] : [])];
  const { data: people } = useQuery({ ...peopleQuery(ctx, ids), enabled: ids.length > 0 });
  const name = (id: string) => people?.get(id)?.name ?? t('ownerTasks.anOwner');

  return (
    <>
      {removing.map((owner) => (
        <div
          key={owner.id}
          role="alert"
          className="grid gap-2 rounded-control bg-status-draft p-3 text-sm text-status-draft-foreground"
        >
          <p className="flex items-center gap-2 font-bold">
            <TriangleAlert className="size-4" strokeWidth={1.75} />
            <Trans
              t={t}
              i18nKey="ownerTasks.removing"
              components={{ name: <Named text={name(owner.id)} /> }}
            />
          </p>
          <p>{t('ownerTasks.removingWait')}</p>
          <div>
            <Button size="sm" onClick={() => onRetryRemoval(owner.id)}>
              {t('ownerTasks.finishRemoving')}
            </Button>
          </div>
        </div>
      ))}
      {handedBy && (
        <div
          role="alert"
          className="grid gap-2 rounded-control bg-status-draft p-3 text-sm text-status-draft-foreground"
        >
          <p className="flex items-center gap-2 font-bold">
            <TriangleAlert className="size-4" strokeWidth={1.75} />
            <Trans
              t={t}
              i18nKey="ownerTasks.handed"
              components={{ name: <Named text={name(handedBy.id)} /> }}
            />
          </p>
          <p>{t('ownerTasks.handedAbout')}</p>
          <div>
            <Button size="sm" onClick={() => onRenew(handedBy.id)}>
              {t('ownerTasks.renew')}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
