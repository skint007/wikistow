import { ownerOperations, type IdentityId, type SpaceId } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { runCommand } from '../commands/command';
import { addCoOwner, deleteSpace, finishTransfer, removeOwner } from '../commands/sharing-commands';
import { refreshAccess, spaceAccessQuery, spaceKeysQuery, treeQuery } from '../data/queries';
import { useT } from '../i18n';
import { groupName, peopleIn } from './groups';
import { sharingMessage } from './messages';
import { useOwnerRequirements } from './owner-standing';
import { useClient } from '../vault/store';
import { useKeyReview, type KeyOutcome } from './key-change';
import { nameOf, shareNameById } from './names';
import { describePerson, peopleQuery, type Person } from './people';
import { PersonFinder, type Found } from './person-finder';
import { NewMark } from './new-mark';
import { RotationConfirm } from './rotation-confirm';
import { useTicks, withTicks } from './ticks';
import { Named, sharingT } from './text';
import { ErrorLine, useAction, HoldOpen, useHoldOpen } from '@/components/use-action';
import { UnreadableCommentFix } from '../comments/unreadable';

/** An ownership change, or deleting the space, for an owner to confirm. */
export type OwnerAction =
  | { kind: 'add' }
  | { kind: 'transfer' }
  /** Remove an owner, this person included; `retry` when an earlier try didn't go through. */
  | { kind: 'remove'; ownerId: IdentityId; retry: boolean }
  /** After a transfer, renew the keys the previous owner still knows. */
  | { kind: 'renew'; previousOwner: IdentityId }
  | { kind: 'delete' };

/**
 * Add a co-owner, hand the space over, remove an owner, renew the keys
 * after a transfer (protocol section 7.6), or delete the space. Each says
 * what it gives or takes away before it does it, and every key rotation
 * shows who keeps access first. Deleting offers leaving or a transfer
 * instead, which `onAction` switches to.
 */
export function OwnerDialog({
  spaceId,
  action,
  onAction,
  onClose,
}: {
  spaceId: SpaceId;
  action: OwnerAction | null;
  onAction: (action: OwnerAction) => void;
  onClose: () => void;
}) {
  const { t } = useT('sharing');
  const { panel, review, labels } = useKeyReview(action !== null);
  const { locked, hold } = useHoldOpen();
  const self = useClient().identity.public.id;
  const leaving = action?.kind === 'remove' && action.ownerId === self;
  const title = !action
    ? ''
    : action.kind === 'add'
      ? t('ownerDialog.titles.add')
      : action.kind === 'transfer'
        ? t('ownerDialog.titles.transfer')
        : action.kind === 'renew'
          ? t('ownerDialog.titles.renew')
          : action.kind === 'delete'
            ? t('ownerDialog.titles.delete')
            : leaving
              ? t('ownerDialog.titles.leave')
              : action.retry
                ? t('ownerDialog.titles.finishRemoving')
                : t('ownerDialog.titles.remove');
  return (
    <Dialog open={action !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent dialogClassName="sm:max-w-xl" {...labels} locked={locked}>
        <HoldOpen value={hold}>
          {panel}
          <div className="grid gap-4" hidden={panel !== null}>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>
                {leaving
                  ? t('ownerDialog.about.leave')
                  : action?.kind === 'remove'
                    ? t('ownerDialog.about.remove')
                    : action?.kind === 'renew'
                      ? t('ownerDialog.about.renew')
                      : action?.kind === 'delete'
                        ? t('ownerDialog.about.delete')
                        : t('ownerDialog.about.add')}
              </DialogDescription>
            </DialogHeader>
            {action?.kind === 'remove' ? (
              <RemoveOwner
                spaceId={spaceId}
                ownerId={action.ownerId}
                review={review}
                onClose={onClose}
              />
            ) : action?.kind === 'delete' ? (
              <DeleteSpace spaceId={spaceId} onAction={onAction} onClose={onClose} />
            ) : action?.kind === 'renew' ? (
              <RenewKeys
                spaceId={spaceId}
                previousOwner={action.previousOwner}
                review={review}
                onClose={onClose}
              />
            ) : action ? (
              <AddOwner
                spaceId={spaceId}
                transfer={action.kind === 'transfer'}
                review={review}
                onClose={onClose}
              />
            ) : null}
          </div>
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Add a co-owner, or hand the space over: add them, then leave. Leaving is a
 * removal like any other, so the owner sees who keeps each share before it
 * is sent; if the owner stops there, the new owner stays added.
 */
function AddOwner({
  spaceId,
  transfer,
  review,
  onClose,
}: {
  spaceId: SpaceId;
  transfer: boolean;
  review: (person: Person) => Promise<KeyOutcome>;
  onClose: () => void;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const satisfies = useOwnerRequirements(spaceId);
  const queryClient = useQueryClient();
  const { data: keys } = useQuery(spaceKeysQuery(ctx, spaceId));
  const [found, setFound] = useState<Found | null>(null);
  const [added, setAdded] = useState(false);
  const [records, setRecords] = useState<number | null>(null);
  const { busy, error, failure, run } = useAction(sharingMessage);

  if (!found) {
    return (
      <PersonFinder
        withAccess={false}
        submitLabel={t('firstShare.next')}
        review={review}
        exclude={(person) =>
          keys?.listed.some((o) => o.identity.id === person.id) ? (
            <Trans
              t={t}
              i18nKey="ownerDialog.add.already"
              components={{ name: <Named text={person.name} /> }}
            />
          ) : null
        }
        onFound={setFound}
      />
    );
  }
  const { person } = found;
  if (added) {
    return (
      <RemoveOwner
        spaceId={spaceId}
        ownerId={ctx.identity.public.id}
        intro={
          <p className="text-sm">
            <Trans
              t={t}
              i18nKey="ownerDialog.add.ownerNow"
              components={{ name: <Named text={person.name} /> }}
            />
          </p>
        }
        cancelLabel={t('ownerDialog.add.stay')}
        review={review}
        onClose={onClose}
      />
    );
  }
  const go = () =>
    run(async () => {
      setRecords(0);
      try {
        await runCommand(
          addCoOwner,
          { spaceId, person: person.entry },
          {
            satisfies,
            ctx,
            onProgress: ({ records: done }) => setRecords(done),
          },
        );
      } finally {
        setRecords(null);
      }
      await refreshAccess(queryClient, ctx);
      if (transfer) setAdded(true);
      else onClose();
    });
  return (
    <div className="grid gap-4">
      <p className="text-sm">
        <Trans
          t={t}
          i18nKey={
            transfer
              ? person.email
                ? 'ownerDialog.add.handEmail'
                : 'ownerDialog.add.hand'
              : person.email
                ? 'ownerDialog.add.makeEmail'
                : 'ownerDialog.add.make'
          }
          components={{
            strong: <strong />,
            muted: <span className="text-muted-foreground" />,
            name: <Named text={person.name} />,
            email: <Named text={person.email ?? ''} />,
          }}
        />{' '}
        {person.status === 'new' && <NewMark />}
      </p>
      <ul className="grid list-disc gap-1 rounded-control bg-muted p-3 pl-7 text-sm">
        <li>
          <Trans
            t={t}
            i18nKey="ownerDialog.add.everyKey"
            components={{ name: <Named text={person.name} /> }}
          />
        </li>
        <li>{t('ownerDialog.add.canShare')}</li>
        <li>{t('ownerDialog.add.confirmFirst')}</li>
        {transfer && (
          <li>
            <Trans
              t={t}
              i18nKey="ownerDialog.add.thenLeave"
              components={{ name: <Named text={person.name} /> }}
            />
          </li>
        )}
      </ul>
      {records !== null && (
        <p role="status" className="text-sm font-bold">
          {t('ownerDialog.add.sealing', { count: records })}
        </p>
      )}
      <ErrorLine error={error} />
      <UnreadableCommentFix failure={failure} spaceId={spaceId} />
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={() => setFound(null)}>
          {t('firstShare.back')}
        </Button>
        <Button disabled={busy} onClick={() => void go()}>
          {transfer ? t('ownerDialog.add.addThenLeave') : t('ownerDialog.add.makeOwner')}
        </Button>
      </DialogFooter>
    </div>
  );
}

function RemoveOwner({
  spaceId,
  ownerId,
  intro,
  cancelLabel,
  review,
  onClose,
}: {
  spaceId: SpaceId;
  ownerId: IdentityId;
  intro?: ReactNode;
  cancelLabel?: string;
  review: (person: Person) => Promise<KeyOutcome>;
  onClose: () => void;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const satisfies = useOwnerRequirements(spaceId);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: tree } = useQuery(treeQuery(ctx, spaceId));
  const { data: keys } = useQuery(spaceKeysQuery(ctx, spaceId));
  const { data: people } = useQuery(peopleQuery(ctx, [ownerId]));
  const leaving = ownerId === ctx.identity.public.id;
  const who = people?.get(ownerId) ?? describePerson(ctx, ownerId, null);
  // Members only a rotated owner's earlier key gave access, kept where ticked (section 4.6).
  const { ticks, onTick, chosen } = useTicks();
  return (
    <RotationConfirm
      title={
        leaving ? (
          // Inside the Transfer dialog it is the step's question; on its own the dialog asks it.
          intro ? (
            t('ownerDialog.remove.leaveQuestion')
          ) : (
            t('common.whoKeeps')
          )
        ) : (
          <Trans
            t={t}
            i18nKey="ownerDialog.remove.question"
            components={{ name: <Named text={who.name} /> }}
          />
        )
      }
      intro={
        intro ?? (
          <p className="text-sm">
            {leaving ? (
              t('ownerDialog.remove.leaveIntro')
            ) : (
              <Trans
                t={t}
                i18nKey="ownerDialog.remove.intro"
                components={{ name: <Named text={who.name} /> }}
              />
            )}
          </p>
        )
      }
      confirmLabel={leaving ? t('ownerDialog.remove.leave') : t('ownerDialog.remove.remove')}
      {...(cancelLabel ? { cancelLabel } : {})}
      none={t('ownerDialog.remove.none')}
      confirmNone
      make={() => ownerOperations.planOwnerRemoval(ctx, { spaceId, ownerId })}
      plansOf={(removal) =>
        removal.rotations.map(({ plan }) => ({ label: shareNameById(tree, plan.shareId), plan }))
      }
      apply={async (confirmed) => {
        const tick = chosen(confirmed.rotations);
        // Worked out again first, so a share that changed since stops here,
        // before the removal's contacts write.
        const rotations = await withTicks(
          confirmed.rotations,
          tick,
          async (again) => {
            const removal = await ownerOperations.planOwnerRemoval(ctx, {
              spaceId,
              ownerId,
              tick: again,
            });
            return removal.rotations;
          },
          { always: true },
        );
        const removal = { ...confirmed, rotations: [...rotations], tick };
        await runCommand(removeOwner, { removal }, { satisfies, ctx });
      }}
      ticks={ticks}
      onTick={onTick}
      ownerIds={new Set(keys?.listed.map((o) => o.identity.id).filter((id) => id !== ownerId))}
      review={review}
      onCancel={onClose}
      onDone={async () => {
        await refreshAccess(queryClient, ctx);
        onClose();
        if (leaving) await navigate({ to: '/' });
      }}
    />
  );
}

/**
 * Finish a transfer (section 7.6): renew every share the previous owner
 * still knows the keys of, once the new owner has seen who keeps each.
 */
function RenewKeys({
  spaceId,
  previousOwner,
  review,
  onClose,
}: {
  spaceId: SpaceId;
  previousOwner: IdentityId;
  review: (person: Person) => Promise<KeyOutcome>;
  onClose: () => void;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const satisfies = useOwnerRequirements(spaceId);
  const queryClient = useQueryClient();
  const { data: tree } = useQuery(treeQuery(ctx, spaceId));
  const { data: keys } = useQuery(spaceKeysQuery(ctx, spaceId));
  return (
    <RotationConfirm
      title={t('common.whoKeeps')}
      confirmLabel={t('ownerTasks.renew')}
      none={t('ownerDialog.renewNone')}
      confirmNone
      make={() => ownerOperations.planTransferRenewal(ctx, { spaceId, previousOwner })}
      plansOf={(renewal) =>
        renewal.rotations.map(({ plan }) => ({ label: shareNameById(tree, plan.shareId), plan }))
      }
      apply={(renewal) => runCommand(finishTransfer, { renewal }, { satisfies, ctx })}
      ownerIds={new Set(keys?.listed.map((o) => o.identity.id))}
      review={review}
      onCancel={onClose}
      onDone={async () => {
        await refreshAccess(queryClient, ctx);
        onClose();
      }}
    />
  );
}

// A delete's own refusals; the rest read as any owner action's do.
const deleteMessage = (error: unknown) =>
  error instanceof ApiError && error.code === 'rate-limited'
    ? sharingT()('ownerDialog.delete.busy')
    : error instanceof ApiError && error.code === 'not-found'
      ? sharingT()('ownerDialog.delete.gone')
      : sharingMessage(error);

/**
 * Delete the space for everyone, once the owner has typed its name, or
 * "delete" when its name can't be read. When anyone else has access, it
 * names them first, and offers leaving or a transfer instead, so they keep
 * their pages.
 */
function DeleteSpace({
  spaceId,
  onAction,
  onClose,
}: {
  spaceId: SpaceId;
  onAction: (action: OwnerAction) => void;
  onClose: () => void;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const satisfies = useOwnerRequirements(spaceId);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: tree } = useQuery(treeQuery(ctx, spaceId));
  const access = useQuery(spaceAccessQuery(ctx, spaceId));
  const { keys, shares, groups } = access.data ?? {};
  const self = ctx.identity.public.id;
  const coOwners = keys?.listed.map((o) => o.identity.id).filter((id) => id !== self) ?? [];
  // Groups with folders and people; their agents are an owner's or their people's.
  const sharedGroups =
    groups?.groups.filter((g) => g.shares.length > 0 && peopleIn(g).length > 0) ?? [];
  const members = [
    ...new Set([
      ...(shares?.flatMap((s) => s.members.map((m) => m.identityId)) ?? []),
      ...sharedGroups.flatMap((g) => peopleIn(g).map((m) => m.identity.id)),
    ]),
  ].filter((id) => id !== self && !coOwners.includes(id));
  // Other people's agents; those people are listed already.
  const agents = shares?.some((s) => s.agents.some((a) => a.personId !== self)) ?? false;
  const { data: people } = useQuery({
    ...peopleQuery(ctx, [...coOwners, ...members]),
    enabled: coOwners.length + members.length > 0,
  });
  const nameOfPerson = (id: string) => (people?.get(id) ?? describePerson(ctx, id, null)).name;
  const name = nameOf(tree?.space?.metadata);
  const [typed, setTyped] = useState('');
  const { busy, error, run } = useAction(deleteMessage);
  const shared = coOwners.length + members.length + sharedGroups.length > 0;
  // What to type when the space's name can't be read.
  const word = t('ownerDialog.delete.word');

  const go = () =>
    run(async () => {
      if (!keys) return;
      try {
        await runCommand(
          deleteSpace,
          { spaceId, permissionVersion: keys.permissionVersion },
          { satisfies, ctx },
        );
      } catch (caught) {
        // Who has access changed: show it as it is now, for another try.
        if (caught instanceof ApiError && caught.code === 'permission-version') {
          void access.refetch();
        }
        throw caught;
      }
      onClose();
      await navigate({ to: '/' });
      await refreshAccess(queryClient, ctx);
    });
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void go();
      }}
    >
      {shared && (
        <>
          <div className="grid gap-1.5">
            <p className="text-sm font-bold">{t('ownerDialog.delete.whoLoses')}</p>
            <ul className="grid list-disc gap-1 rounded-control bg-muted p-3 pl-7 text-sm">
              {coOwners.map((id) => (
                <li key={id}>
                  <Name>{nameOfPerson(id)}</Name>{' '}
                  <span className="text-muted-foreground">{t('ownerDialog.delete.owner')}</span>
                </li>
              ))}
              {sharedGroups.map((group) => (
                <li key={group.groupId}>
                  <Name>{groupName(group)}</Name>{' '}
                  <span className="text-muted-foreground">{t('ownerDialog.delete.group')}</span>
                </li>
              ))}
              {members.map((id) => (
                <li key={id}>
                  <Name>{nameOfPerson(id)}</Name>
                </li>
              ))}
              {agents && <li>{t('ownerDialog.delete.agents')}</li>}
            </ul>
          </div>
          <div className="grid gap-2 rounded-control border p-3 text-sm">
            <p>
              {coOwners.length > 0
                ? t('ownerDialog.delete.leaveOrTransfer')
                : t('ownerDialog.delete.transferInstead')}
            </p>
            <div className="flex flex-wrap gap-2">
              {coOwners.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => onAction({ kind: 'remove', ownerId: self, retry: false })}
                >
                  {t('ownerDialog.delete.leaveButton')}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => onAction({ kind: 'transfer' })}
              >
                {t('ownerDialog.delete.transferButton')}
              </Button>
            </div>
          </div>
        </>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor="delete-space-name">
          <span>
            {name === null ? (
              <Trans
                t={t}
                i18nKey="ownerDialog.delete.typeWord"
                values={{ word }}
                components={{ strong: <strong /> }}
              />
            ) : (
              <Trans
                t={t}
                i18nKey="ownerDialog.delete.typeName"
                components={{ strong: <strong />, name: <Named text={name} /> }}
              />
            )}
          </span>
        </Label>
        <Input
          id="delete-space-name"
          autoComplete="off"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </div>
      <ErrorLine error={error ?? (access.error ? sharingMessage(access.error) : null)} />
      <DialogFooter>
        <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button
          type="submit"
          variant="destructive"
          disabled={
            busy ||
            access.isFetching ||
            access.isError ||
            !keys ||
            typed.trim() !== (name ?? word).trim()
          }
        >
          {t('ownerDialog.delete.confirm')}
        </Button>
      </DialogFooter>
    </form>
  );
}
