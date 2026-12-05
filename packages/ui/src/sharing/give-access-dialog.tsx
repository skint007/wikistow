import { groupOperations, rotatedShareOperations, type SpaceId } from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Trans } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { runCommand } from '../commands/command';
import { rekeyMember, sendGroupChange } from '../commands/sharing-commands';
import { refreshAccess, spaceKeysQuery, treeQuery } from '../data/queries';
import { useT } from '../i18n';
import { useClient } from '../vault/store';
import { PersonRow } from './access-panel';
import { ChangeReview, GrantConfirm } from './groups';
import { needsKeyReview, useKeyReview } from './key-change';
import { ACCESS_LABELS, accessOf } from './model';
import { shareNameById } from './names';
import { useOwnerRequirements } from './owner-standing';
import { RotationConfirm } from './rotation-confirm';
import { useTicks, withTicks } from './ticks';
import { describePerson, peopleQuery, type Person } from './people';
import { Named } from './text';
import { HoldOpen, useHoldOpen } from '@/components/use-action';

/**
 * Give access (protocol section 7.9): the people waiting for keys in a
 * space the owner owns, by label, with the folders each waits for and the
 * access they would get. Someone whose key changed has it checked first.
 * Each person's keys are sealed only once the owner confirms what they get.
 */
export function GiveAccessDialog({
  spaceId,
  spaceName,
  waiting,
  open,
  onClose,
}: {
  spaceId: SpaceId;
  spaceName: string;
  /** Who waits in this space, as `loadWaiting` lists them now. */
  waiting: readonly groupOperations.Waiting[];
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const satisfies = useOwnerRequirements(spaceId);
  const queryClient = useQueryClient();
  const { data: tree } = useQuery({ ...treeQuery(ctx, spaceId), enabled: open });
  const { data: people } = useQuery({
    ...peopleQuery(
      ctx,
      waiting.map((w) => w.person.identity.id),
    ),
    enabled: open,
  });
  const { panel, review, labels } = useKeyReview(open);
  const { locked, hold } = useHoldOpen();
  const [giving, setGiving] = useState<Person | null>(null);
  // Someone who replaced their keys, given access by a rotation (section 4.6).
  const [rekeying, setRekeying] = useState<Person | null>(null);
  const { ticks, onTick, chosen, reset } = useTicks();
  const { data: keys } = useQuery({ ...spaceKeysQuery(ctx, spaceId), enabled: open });
  const [done, setDone] = useState<ReactNode>(null);
  const person = (w: groupOperations.Waiting) =>
    people?.get(w.person.identity.id) ?? describePerson(ctx, w.person.identity.id, w.person);

  const give = (who: Person) => {
    const { entry } = who;
    if (!entry) return null;
    return (
      <GrantConfirm
        title={
          <Trans
            t={t}
            i18nKey="giveAccess.giveTitle"
            components={{ name: <Named text={who.name} /> }}
          />
        }
        confirmLabel={t('giveAccess.give')}
        make={() => groupOperations.planGiveAccess(ctx, { spaceId, person: entry })}
        review={(change) => (
          <ChangeReview
            spaceId={spaceId}
            change={change}
            shareIds={change.seals.flatMap((s) => s.shares.map((h) => h.shareId))}
            personIds={[who.id]}
          />
        )}
        apply={(change) => sendGroupChange(change, { satisfies, ctx })}
        onCancel={() => setGiving(null)}
        onDone={async () => {
          setGiving(null);
          setDone(
            <Trans
              t={t}
              i18nKey="giveAccess.given"
              components={{ name: <Named text={who.name} /> }}
            />,
          );
          await refreshAccess(queryClient, ctx);
        }}
      />
    );
  };

  const rekey = (who: Person) => {
    const { entry } = who;
    if (!entry) return null;
    // Asked in plain words, in the dialog's own title and description (#771).
    return (
      <RotationConfirm
        plain
        confirmLabel={t('giveAccess.give')}
        none={t('giveAccess.waitNone')}
        make={() => rotatedShareOperations.planRekey(ctx, { spaceId, person: entry })}
        plansOf={(plans) =>
          plans.map(({ plan }) => ({ label: shareNameById(tree, plan.shareId), plan }))
        }
        apply={async (confirmed) => {
          // Others only an earlier key gave access, kept where the owner ticked them.
          const plans = await withTicks(confirmed, chosen(confirmed), (tick) =>
            rotatedShareOperations.planRekey(ctx, { spaceId, person: entry, tick }),
          );
          await runCommand(rekeyMember, { plans: [...plans] }, { satisfies, ctx });
        }}
        ticks={ticks}
        onTick={onTick}
        ownerIds={new Set(keys?.listed.map((o) => o.identity.id))}
        review={review}
        onCancel={() => setRekeying(null)}
        onDone={async () => {
          setRekeying(null);
          setDone(
            <Trans
              t={t}
              i18nKey="giveAccess.givenNewKey"
              components={{ name: <Named text={who.name} /> }}
            />,
          );
          await refreshAccess(queryClient, ctx);
        }}
      />
    );
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent dialogClassName="sm:max-w-xl" {...labels} locked={locked}>
        <HoldOpen value={hold}>
          {panel}
          <div className="grid gap-4" hidden={panel !== null}>
            {rekeying ? (
              <RekeyHeader name={rekeying.name} />
            ) : (
              <DialogHeader>
                <DialogTitle>{t('giveAccess.title')}</DialogTitle>
                <DialogDescription>
                  <Trans
                    t={t}
                    i18nKey="giveAccess.about"
                    components={{ space: <Named text={spaceName} /> }}
                  />
                </DialogDescription>
              </DialogHeader>
            )}
            {rekeying ? (
              rekey(rekeying)
            ) : giving ? (
              give(giving)
            ) : (
              <>
                {done && (
                  <p role="status" className="text-sm font-bold">
                    {done}
                  </p>
                )}
                {waiting.length === 0 && (
                  <p className="text-sm text-muted-foreground">{t('giveAccess.noneWaiting')}</p>
                )}
                <ul className="grid gap-3">
                  {waiting.map((w) => {
                    const who = person(w);
                    const keyChanged = w.keyChanged || needsKeyReview(who);
                    const replaced = rotatedShareOperations.replacedKeys(w);
                    return (
                      <PersonRow
                        key={who.id}
                        person={who}
                        detail={[
                          ...(replaced && !keyChanged
                            ? [
                                <span key="replaced" className="block font-bold">
                                  {t('giveAccess.replaced')}
                                </span>,
                              ]
                            : []),
                          ...w.shares.map((share) => (
                            <span key={share.shareId} className="block">
                              <Trans
                                t={t}
                                i18nKey={
                                  share.holds?.role === 'reader' && share.role === 'editor'
                                    ? 'giveAccess.shareReaderKeys'
                                    : 'giveAccess.share'
                                }
                                values={{ access: ACCESS_LABELS[accessOf(share)] }}
                                components={{
                                  folder: <Named text={shareNameById(tree, share.shareId)} />,
                                }}
                              />
                            </span>
                          )),
                        ]}
                      >
                        {keyChanged ? (
                          <Button
                            size="xs"
                            variant="outline"
                            className="text-destructive"
                            onClick={() =>
                              void review(who).then(() => refreshAccess(queryClient, ctx))
                            }
                          >
                            <ShieldAlert strokeWidth={1.75} /> {t('giveAccess.keyChanged')}
                          </Button>
                        ) : replaced ? (
                          <Button
                            size="sm"
                            onClick={() => {
                              setDone(null);
                              reset();
                              setRekeying(who);
                            }}
                          >
                            {t('giveAccess.rotateAndGive')}
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            onClick={() => {
                              setDone(null);
                              setGiving(who);
                            }}
                          >
                            {t('giveAccess.give')}
                          </Button>
                        )}
                      </PersonRow>
                    );
                  })}
                </ul>
              </>
            )}
          </div>
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}

/**
 * What **Rotate keys and give access** asks, in plain words: the folders'
 * new keys are what the review below them shows.
 */
export function RekeyHeader({ name }: { name: string }) {
  const { t } = useT('sharing');
  return (
    <DialogHeader>
      <DialogTitle>
        <Trans t={t} i18nKey="giveAccess.rekeyTitle" components={{ name: <Named text={name} /> }} />
      </DialogTitle>
      <DialogDescription>
        <Trans t={t} i18nKey="giveAccess.rekeyAbout" components={{ name: <Named text={name} /> }} />
      </DialogDescription>
    </DialogHeader>
  );
}
