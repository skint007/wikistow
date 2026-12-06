import { fingerprint, type SpaceId } from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Trans } from 'react-i18next';
import { Name } from '@/components/name';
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
import { confirmAdder } from '../commands/sharing-commands';
import { requirementsHere } from '../commands/ui-commands';
import { noAnswer } from '../data/connection';
import { ownerToConfirmQuery, refreshAccess, spacesQuery } from '../data/queries';
import { useClient } from '../vault/store';
import { nameOf } from './names';
import { sharingMessage } from './messages';
import { describePerson, peopleQuery } from './people';
import { putOffConfirming, usePutOff } from './owner-standing';
import { NewMark } from './new-mark';
import { ErrorLine, useAction } from '@/components/use-action';
import { dayTime } from '../lib/format';
import { useT } from '../i18n';
import { Named } from './text';

/**
 * A new owner's first look at a space (protocol section 6.5): "<label>
 * added you as an owner of <space>". Confirming accepts the adder, and
 * through them the other owners, and names the adder back. Until then this
 * app takes no owner action here and opens nothing the adder sealed, and
 * the space shows no owner controls. "Not now" puts the question off until
 * the next unlock, or until the person asks for it again (`askAgain`).
 */
export function OwnerConfirm({ spaceId }: { spaceId: SpaceId }) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const queryClient = useQueryClient();
  const { data: spaces } = useQuery(spacesQuery(ctx));
  const space = spaces?.find((s) => s.id === spaceId);
  const check = useQuery({
    ...ownerToConfirmQuery(ctx, spaceId),
    enabled: space?.role === 'owner',
  });
  const adder = check.data?.adder;
  const { data: people } = useQuery({
    ...peopleQuery(ctx, adder ? [adder.id] : []),
    enabled: !!adder,
  });
  const later = usePutOff(ctx, spaceId);
  const { busy, error, run } = useAction(sharingMessage);
  const close = () => putOffConfirming(ctx, spaceId);
  // The space shows no owner controls until this check works out. With no
  // answer from the server it isn't asked: offline, owner actions wait
  // anyway (ADR 0009, decision 8), and it is checked again once back.
  if (check.isError && !noAnswer(check.error)) {
    return (
      <Dialog open={!later} onOpenChange={(open) => !open && close()}>
        <DialogContent>
          <div className="grid gap-4">
            <DialogHeader>
              <DialogTitle>{t('ownerConfirm.checkFailed')}</DialogTitle>
              <DialogDescription>{t('ownerConfirm.checkFailedAbout')}</DialogDescription>
            </DialogHeader>
            <ErrorLine error={sharingMessage(check.error)} />
            <DialogFooter>
              <Button variant="ghost" onClick={close}>
                {t('common.notNow')}
              </Button>
              <Button disabled={check.isFetching} onClick={() => void check.refetch()}>
                {t('common.tryAgain')}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    );
  }
  if (!adder) return null;
  const who = people?.get(adder.id) ?? describePerson(ctx, adder.id, null);
  const spaceName = nameOf(space?.metadata);

  return (
    <Dialog open={!later} onOpenChange={(open) => !open && close()}>
      <DialogContent locked={busy}>
        <div className="grid gap-4">
          <DialogHeader>
            <DialogTitle>
              {spaceName ? (
                <Trans
                  t={t}
                  i18nKey="ownerConfirm.title"
                  components={{
                    name: <Named text={who.name} />,
                    space: <Named text={spaceName} />,
                  }}
                />
              ) : (
                <Trans
                  t={t}
                  i18nKey="ownerConfirm.titleNoSpace"
                  components={{ name: <Named text={who.name} /> }}
                />
              )}
            </DialogTitle>
            <DialogDescription>
              <Trans
                t={t}
                i18nKey="ownerConfirm.about"
                components={{ name: <Named text={who.name} /> }}
              />
            </DialogDescription>
          </DialogHeader>
          <dl className="grid gap-2 rounded-control bg-muted p-3 text-sm">
            {who.email && (
              <div>
                <dt className="font-bold">{t('common.email')}</dt>
                <dd>
                  <Name>{who.email}</Name>
                </dd>
              </div>
            )}
            <div>
              <dt className="font-bold">{t('ownerConfirm.theirKey')}</dt>
              <dd className="font-mono break-all">{fingerprint(adder)}</dd>
            </div>
            <div>
              <dt className="font-bold">{t('ownerConfirm.inContacts')}</dt>
              <dd>
                {who.pinned ? (
                  who.pinned.checked ? (
                    t('ownerConfirm.sinceChecked', { when: dayTime(who.pinned.at) })
                  ) : (
                    t('ownerConfirm.sinceUnchecked', { when: dayTime(who.pinned.at) })
                  )
                ) : (
                  <>
                    <NewMark /> {t('ownerConfirm.neverSeen')}
                  </>
                )}
              </dd>
            </div>
          </dl>
          <p className="text-sm text-muted-foreground">{t('ownerConfirm.later')}</p>
          <ErrorLine error={error} />
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={close}>
              {t('common.notNow')}
            </Button>
            <Button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await runCommand(
                    confirmAdder,
                    { spaceId, adder },
                    { satisfies: requirementsHere(), ctx },
                  );
                  await refreshAccess(queryClient, ctx);
                })
              }
            >
              {t('ownerConfirm.confirm')}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
