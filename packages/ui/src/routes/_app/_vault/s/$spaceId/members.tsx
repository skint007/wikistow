import {
  groupOperations,
  type FolderId,
  type IdentityId,
  type ShareId,
  type SpaceId,
} from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { Crown, Share, UserPlus, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { Trans } from 'react-i18next';
import { Name, plainText } from '@/components/name';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { AgentName } from '../../../../../agents/agent-name';
import { sendGroupChange } from '../../../../../commands/sharing-commands';
import {
  groupsQuery,
  refreshAccess,
  sharesQuery,
  spaceKeysQuery,
  treeQuery,
} from '../../../../../data/queries';
import { useT } from '../../../../../i18n';
import { groupName, peopleIn } from '../../../../../sharing/groups';
import { MoreMenu, PersonRow } from '../../../../../sharing/access-panel';
import { useKeyReview } from '../../../../../sharing/key-change';
import { sharingMessage } from '../../../../../sharing/messages';
import { ACCESS_LABELS, accessOf } from '../../../../../sharing/model';
import { nameOf, shareName, shareNameById } from '../../../../../sharing/names';
import { OwnerDialog, type OwnerAction } from '../../../../../sharing/owner-dialog';
import { OwnerTasks } from '../../../../../sharing/owner-tasks';
import { describePerson, peopleQuery } from '../../../../../sharing/people';
import { NotInAnyShare, RotationConfirm } from '../../../../../sharing/rotation-confirm';
import { RotateKeysDialog } from '../../../../../sharing/rotate-keys-dialog';
import { ShareDialog } from '../../../../../sharing/share-dialog';
import { StopSharingDialog } from '../../../../../sharing/stop-sharing';
import {
  askAgain,
  useOwnerRequirements,
  useOwnerStanding,
} from '../../../../../sharing/owner-standing';
import { useClient } from '../../../../../vault/store';
import { ErrorLine, HoldOpen, useHoldOpen } from '@/components/use-action';

export const Route = createFileRoute('/_app/_vault/s/$spaceId/members')({ component: Members });

/**
 * Everyone with access to a space, for its owners: the owners, each shared
 * folder and its people, and the ownership changes (add a co-owner,
 * transfer, remove an owner) with anything still to finish.
 */
function Members() {
  const { t } = useT('routes');
  const { spaceId } = Route.useParams();
  const ctx = useClient();
  const { data: tree } = useQuery(treeQuery(ctx, spaceId));
  const standing = useOwnerStanding(spaceId);
  const owner = standing === 'owner';
  const keys = useQuery({ ...spaceKeysQuery(ctx, spaceId), enabled: owner });
  const shares = useQuery({ ...sharesQuery(ctx, spaceId), enabled: owner });
  const groups = useQuery({ ...groupsQuery(ctx, spaceId), enabled: owner });
  const owners = keys.data?.listed.map((o) => o.identity.id) ?? [];
  const memberIds = [
    ...(shares.data?.flatMap((s) => s.members.map((m) => m.identityId)) ?? []),
    // People there only through groups, who may hold no keys yet.
    ...(groups.data?.groups.flatMap((g) =>
      g.shares.length > 0 ? peopleIn(g).map((m) => m.identity.id) : [],
    ) ?? []),
  ];
  const agentPeople =
    shares.data?.flatMap((s) => [...s.agents, ...s.formerAgents].map((a) => a.personId)) ?? [];
  const { data: people } = useQuery({
    ...peopleQuery(ctx, [...owners, ...memberIds, ...agentPeople]),
    enabled: owners.length > 0,
  });
  const person = (id: string) => people?.get(id) ?? describePerson(ctx, id, null);
  // Each person's effective access in a share, through groups too, once the groups list has it.
  const accessIn = (share: NonNullable<typeof shares.data>[number]) => {
    const state = groups.data;
    if (state?.shares.some((s) => s.shareId === share.shareId)) {
      return groupOperations.shareAccess(state, share.shareId).people.map((p) => ({
        identityId: p.identityId,
        access: accessOf(p.access),
        waiting: p.waiting,
      }));
    }
    return share.members.map((m) => ({
      identityId: m.identityId,
      access: accessOf(m),
      waiting: false,
    }));
  };
  const [action, setAction] = useState<OwnerAction | null>(null);
  const [sharing, setSharing] = useState<{ rootId: FolderId | null } | null>(null);
  const [removing, setRemoving] = useState<IdentityId | null>(null);
  const [rotating, setRotating] = useState<ShareId | null>(null);
  const [stopping, setStopping] = useState<{ shareId: ShareId; rootId: FolderId | null } | null>(
    null,
  );
  const self = ctx.identity.public.id;
  const failed = keys.error ?? shares.error;

  return (
    <section className="h-full min-h-0 overflow-y-auto rounded-card bg-card shadow-card">
      <div className="mx-auto grid w-full max-w-[720px] gap-6 px-11 py-10 max-[899px]:px-[18px] max-[899px]:py-8">
        <header className="grid gap-1">
          <h1 className="text-[32px] leading-tight font-extrabold">{t('members.title')}</h1>
          <p className="text-sm text-muted-foreground">
            <Trans
              t={t}
              i18nKey="members.about"
              components={{
                name: (
                  <>
                    <Name>{nameOf(tree?.space?.metadata) ?? t('members.thisSpace')}</Name>
                  </>
                ),
              }}
            />
          </p>
          {owner && (
            <p className="text-sm">
              <Link
                to="/s/$spaceId/groups"
                params={{ spaceId }}
                className="inline-flex items-center gap-1.5 font-bold text-primary-ink hover:underline"
              >
                <UsersRound className="size-4" strokeWidth={1.75} /> {t('members.groups')}
              </Link>
              <span className="text-muted-foreground">{t('members.groupsNote')}</span>
            </p>
          )}
        </header>
        {tree && standing === null && (
          <p className="text-sm text-muted-foreground">{t('members.ownersOnly')}</p>
        )}
        {standing === 'unconfirmed' && (
          <div className="grid gap-2 rounded-control bg-muted p-3 text-sm">
            <p>{t('members.unconfirmed')}</p>
            <div>
              <Button size="sm" onClick={() => askAgain(ctx, spaceId)}>
                {t('members.confirm')}
              </Button>
            </div>
          </div>
        )}
        <ErrorLine error={failed && sharingMessage(failed)} />
        {owner && (
          <OwnerTasks
            spaceId={spaceId}
            onRetryRemoval={(ownerId) => setAction({ kind: 'remove', ownerId, retry: true })}
            onRenew={(previousOwner) => setAction({ kind: 'renew', previousOwner })}
          />
        )}
        {owner && keys.data && (
          <section aria-labelledby="owners-heading" className="grid gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="owners-heading" className="flex-1 text-xl font-extrabold">
                {t('members.owners')}
              </h2>
              <Button size="sm" variant="secondary" onClick={() => setAction({ kind: 'add' })}>
                <UserPlus strokeWidth={1.75} /> {t('members.addCoOwner')}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setAction({ kind: 'transfer' })}>
                <Crown strokeWidth={1.75} /> {t('members.transfer')}
              </Button>
            </div>
            <ul className="grid gap-1">
              {owners.map((id) => (
                <PersonRow key={id} person={person(id)}>
                  {(id !== self || owners.length > 1) && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setAction({ kind: 'remove', ownerId: id, retry: false })}
                    >
                      {id === self ? t('members.leave') : t('members.remove')}
                    </Button>
                  )}
                </PersonRow>
              ))}
            </ul>
          </section>
        )}
        {owner && shares.data && (
          <section aria-labelledby="shares-heading" className="grid gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="shares-heading" className="flex-1 text-xl font-extrabold">
                {t('members.sharedFolders')}
              </h2>
              {/* Not a space whose own name failed its checks: nothing can be shared under it. */}
              {shares.data.length === 0 && tree?.space?.metadata !== null && (
                <Button size="sm" variant="secondary" onClick={() => setSharing({ rootId: null })}>
                  <Share strokeWidth={1.75} /> {t('members.shareSpace')}
                </Button>
              )}
            </div>
            {shares.data.length === 0 && (
              <p className="text-sm text-muted-foreground">{t('members.nothingShared')}</p>
            )}
            <ul className="grid gap-3">
              {shares.data.map((share) => (
                <li key={share.shareId} className="grid gap-1 rounded-control border p-3">
                  <div className="flex items-center gap-2">
                    <span className="flex-1 truncate font-extrabold">
                      <Name>{shareName(tree, share.rootId)}</Name>
                      {share.rootId === null && (
                        <span className="font-normal text-muted-foreground">
                          {' '}
                          {t('members.wholeSpace')}
                        </span>
                      )}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setSharing({ rootId: share.rootId })}
                    >
                      {t('members.manage')}
                    </Button>
                    <MoreMenu
                      label={t('members.moreFor', {
                        name: plainText(shareName(tree, share.rootId)),
                      })}
                      disabled={false}
                    >
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() =>
                          setStopping({ shareId: share.shareId, rootId: share.rootId })
                        }
                      >
                        {share.rootId === null
                          ? t('members.stopSharingSpace')
                          : t('members.stopSharing')}
                      </DropdownMenuItem>
                    </MoreMenu>
                  </div>
                  <ul className="grid gap-0.5 text-sm">
                    {groups.data?.groups.flatMap((group) => {
                      const held = group.shares.find((s) => s.shareId === share.shareId);
                      return held
                        ? [
                            <li key={group.groupId} className="flex justify-between gap-2">
                              <span className="truncate">
                                <Name>{groupName(group)}</Name>{' '}
                                <span className="text-muted-foreground">{t('members.group')}</span>
                              </span>
                              <span className="text-muted-foreground">
                                {ACCESS_LABELS[accessOf(held)]}
                              </span>
                            </li>,
                          ]
                        : [];
                    })}
                    {accessIn(share).map(({ identityId, access, waiting }) => (
                      <li key={identityId} className="flex justify-between gap-2">
                        <span className="truncate">
                          <Name>{person(identityId).name}</Name>
                          {waiting && (
                            <span className="text-muted-foreground">
                              {' '}
                              {t('members.waitingForKeys')}
                            </span>
                          )}
                        </span>
                        <span className="text-muted-foreground">{ACCESS_LABELS[access]}</span>
                      </li>
                    ))}
                    {accessIn(share).length === 0 &&
                      share.agents.length === 0 &&
                      !groups.data?.groups.some((g) =>
                        g.shares.some((s) => s.shareId === share.shareId),
                      ) && <li className="text-muted-foreground">{t('members.onlyOwners')}</li>}
                    {share.agents.map((agent) => (
                      <li key={agent.agentId} className="flex justify-between gap-2">
                        <span className="truncate">
                          🤖{' '}
                          <AgentName
                            ctx={ctx}
                            agentId={agent.agentId}
                            serverName={agent.name}
                            person={{ name: person(agent.personId).name, served: false }}
                            brief
                          />{' '}
                          {/* As the Share dialog says it. */}
                          <span className="text-muted-foreground">
                            {person(agent.personId).self ? (
                              t('members.viaYou')
                            ) : (
                              <Trans
                                t={t}
                                i18nKey="members.via"
                                components={{
                                  name: (
                                    <>
                                      <Name>{person(agent.personId).name}</Name>
                                    </>
                                  ),
                                }}
                              />
                            )}
                          </span>
                        </span>
                        <span className="text-muted-foreground">
                          {ACCESS_LABELS[accessOf(agent)]}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {share.formerAgents.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 rounded-control bg-muted p-2 text-sm">
                      <span className="flex-1">
                        {t('members.formerAgents', { count: share.formerAgents.length })}
                      </span>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => setRotating(share.shareId)}
                      >
                        {t('members.rotateKeys')}
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        {owner && memberIds.length > 0 && (
          <section aria-labelledby="people-heading" className="grid gap-2">
            <h2 id="people-heading" className="text-xl font-extrabold">
              {t('members.people')}
            </h2>
            <ul className="grid gap-1">
              {[...new Set(memberIds)].map((id) => (
                <PersonRow key={id} person={person(id)}>
                  <Button size="sm" variant="outline" onClick={() => setRemoving(id)}>
                    {t('members.removeEverywhere')}
                  </Button>
                </PersonRow>
              ))}
            </ul>
          </section>
        )}
      </div>
      <OwnerDialog
        spaceId={spaceId}
        action={action}
        onAction={setAction}
        onClose={() => setAction(null)}
      />
      <ShareDialog
        spaceId={spaceId}
        rootId={sharing?.rootId ?? null}
        open={sharing !== null}
        onOpenChange={(open) => !open && setSharing(null)}
      />
      <StopSharingDialog spaceId={spaceId} share={stopping} onClose={() => setStopping(null)} />
      {rotating && (
        <RotateKeysDialog spaceId={spaceId} shareId={rotating} onClose={() => setRotating(null)} />
      )}
      <RemoveEverywhereDialog
        spaceId={spaceId}
        identityId={removing}
        name={removing ? person(removing).name : ''}
        ownerIds={new Set(owners)}
        onClose={() => setRemoving(null)}
      />
    </section>
  );
}

/**
 * "Remove from every folder in this space": one request, with a rotation of
 * each share they hold keys in, that also takes them out of its groups.
 */
function RemoveEverywhereDialog({
  spaceId,
  identityId,
  name,
  ownerIds,
  onClose,
}: {
  spaceId: SpaceId;
  identityId: IdentityId | null;
  name: string;
  ownerIds: ReadonlySet<string>;
  onClose: () => void;
}) {
  const { t } = useT('routes');
  const ctx = useClient();
  const satisfies = useOwnerRequirements(spaceId);
  const queryClient = useQueryClient();
  const { data: tree } = useQuery(treeQuery(ctx, spaceId));
  const { panel, review, labels } = useKeyReview(identityId !== null);
  const { locked, hold } = useHoldOpen();
  return (
    <Dialog open={identityId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent dialogClassName="sm:max-w-xl" {...labels} locked={locked}>
        <HoldOpen value={hold}>
          {panel}
          <div className="grid gap-4" hidden={panel !== null}>
            <DialogHeader>
              <DialogTitle>
                <Trans
                  t={t}
                  i18nKey="members.removeTitle"
                  components={{
                    name: (
                      <>
                        <Name>{name}</Name>
                      </>
                    ),
                  }}
                />
              </DialogTitle>
              <DialogDescription>{t('members.removeDescription')}</DialogDescription>
            </DialogHeader>
            {identityId && (
              <RotationConfirm
                title={t('members.whoKeeps')}
                confirmLabel={t('members.removeConfirm')}
                none={<NotInAnyShare name={name} />}
                // Someone only in groups, holding no keys, still leaves them.
                confirmNone
                make={() => groupOperations.planRemovalEverywhere(ctx, { spaceId, identityId })}
                plansOf={({ rotations }) =>
                  rotations.map(({ plan }) => ({ label: shareNameById(tree, plan.shareId), plan }))
                }
                apply={(change) => sendGroupChange(change, { satisfies, ctx })}
                ownerIds={ownerIds}
                review={review}
                onCancel={onClose}
                onDone={async () => {
                  await refreshAccess(queryClient, ctx);
                  onClose();
                }}
              />
            )}
          </div>
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}
