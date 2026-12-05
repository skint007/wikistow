import {
  groupOperations,
  isAgentId,
  type ClientContext,
  type IdentityId,
  type SpaceId,
} from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type ReactNode } from 'react';
import { Trans } from 'react-i18next';
import { submitData } from '@/components/form/submit';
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
import { ownAgentName } from '../agents/agent-name';
import { agentMessage } from '../agents/messages';
import { confirmAgentGroup } from '../commands/agent-commands';
import { runCommand } from '../commands/command';
import { createGroup, renameGroup, sendGroupChange } from '../commands/sharing-commands';
import { requirementsHere } from '../commands/ui-commands';
import { groupsQuery, refreshAccess, spaceKeysQuery, treeQuery } from '../data/queries';
import { useT } from '../i18n';
import { useClient } from '../vault/store';
import { AgentRow } from './access-panel';
import { ChangeReview, GrantConfirm, groupName, peopleIn } from './groups';
import { KeyChangePanel, useKeyReview } from './key-change';
import { shareNameById } from './names';
import { useOwnerRequirements } from './owner-standing';
import { describePerson, peopleQuery, type Person } from './people';
import { PersonFinder } from './person-finder';
import { RotationConfirm } from './rotation-confirm';
import { ErrorLine, HoldOpen, useAction, useHoldOpen } from '@/components/use-action';
import { sharingMessage } from './messages';
import { Named, Nodes, sharingT } from './text';

/** What the owner is doing to a group, in its dialog. */
export type GroupAction =
  | { kind: 'add' }
  | { kind: 'add-agent' }
  | { kind: 'remove'; identityId: IdentityId; name: string }
  | { kind: 'rename' }
  | { kind: 'delete' }
  | { kind: 'key'; person: Person };

/**
 * The dialog for a change to one group (protocol sections 7.8 and 7.9):
 * add a member, picked or found by email, sealing them every folder the
 * group has; add an agent for its person; remove one, or delete the group,
 * showing for each folder who keeps access and what each person keeps
 * before any keys change; rename it; or review a member's changed key.
 * `onDone` hears what was done, or that the group is gone.
 */
export function GroupDialog({
  spaceId,
  group,
  action,
  onClose,
  onDone,
}: {
  spaceId: SpaceId;
  group: groupOperations.Group;
  action: GroupAction | null;
  onClose: () => void;
  onDone: (message: ReactNode, deleted?: boolean) => void;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const satisfies = useOwnerRequirements(spaceId);
  const queryClient = useQueryClient();
  const { data: tree } = useQuery(treeQuery(ctx, spaceId));
  const { data: keys } = useQuery(spaceKeysQuery(ctx, spaceId));
  const open = action !== null;
  const { panel, review, labels } = useKeyReview(open);
  const { locked, hold } = useHoldOpen();
  const headingId = useId();
  const env = { satisfies, ctx };
  const name = groupName(group);
  const ownerIds = new Set(keys?.listed.map((o) => o.identity.id) ?? []);
  const { data: state } = useQuery(groupsQuery(ctx, spaceId));
  const { groupId } = group;
  // The group's folders as a plan found them, which may be newer than this page.
  const sharesIn = (change: groupOperations.GroupChange) => [
    ...new Set([
      ...group.shares.map((s) => s.shareId),
      ...(change.after.groups.find((g) => g.groupId === groupId)?.shares ?? []).map(
        (s) => s.shareId,
      ),
      ...change.rotations.map(({ plan }) => plan.shareId),
    ]),
  ];

  const finish = async (message: ReactNode, deleted = false) => {
    // A deleted group's page says so first, so it never shows the group missing.
    if (deleted) onDone(message, deleted);
    await refreshAccess(queryClient, ctx);
    if (!deleted) onDone(message, deleted);
  };

  const body = () => {
    switch (action?.kind) {
      case undefined:
        return null;
      case 'key':
        return (
          <KeyChangePanel
            headingId={headingId}
            person={action.person}
            onClose={(outcome) => {
              if (outcome === 'confirmed') {
                void finish(
                  <Trans
                    t={t}
                    i18nKey="groupDialog.keyConfirmed"
                    components={{ name: <Named text={action.person.name} /> }}
                  />,
                );
              } else onClose();
            }}
          />
        );
      case 'add':
        return <AddMember spaceId={spaceId} group={group} review={review} onDone={finish} />;
      case 'add-agent':
        return <AddAgent spaceId={spaceId} group={group} onCancel={onClose} onDone={finish} />;
      case 'rename':
        return (
          <RenameGroup
            group={group}
            onCancel={onClose}
            rename={async (next) => {
              if (!group.name) return;
              await runCommand(
                renameGroup,
                { spaceId, groupId, current: group.name, name: next },
                env,
              );
              await finish(
                <Trans
                  t={t}
                  i18nKey="groupDialog.renamed"
                  components={{ name: <Named text={next} /> }}
                />,
              );
            }}
          />
        );
      case 'remove': {
        const agent = isAgentId(action.identityId);
        // A person's agents leave with them.
        const theirAgents = agent
          ? []
          : group.agents.filter(
              (a) =>
                state?.agents.find((listed) => listed.agentId === a.agentId)?.personId ===
                action.identityId,
            );
        return (
          <RotationConfirm
            title={
              <Trans
                t={t}
                i18nKey="groupDialog.removeQuestion"
                components={{ name: <Named text={action.name} />, group: <Named text={name} /> }}
              />
            }
            intro={
              theirAgents.length > 0 && (
                <p className="text-sm text-muted-foreground">
                  {t('groupDialog.theirAgents', { count: theirAgents.length })}
                </p>
              )
            }
            confirmLabel={t('groupDialog.removeFromGroup')}
            none={agent ? t('groupDialog.removeNoneAgent') : t('groupDialog.removeNone')}
            confirmNone
            make={() =>
              groupOperations.planRemoveMember(ctx, {
                spaceId,
                groupId,
                identityId: action.identityId,
              })
            }
            plansOf={({ rotations }) =>
              rotations.map(({ plan }) => ({ label: shareNameById(tree, plan.shareId), plan }))
            }
            summary={(change) =>
              // An agent keeps nothing but what its person gives it; its rotations say enough.
              !agent && (
                <Keeps>
                  <ChangeReview
                    spaceId={spaceId}
                    change={change}
                    shareIds={sharesIn(change)}
                    personIds={[action.identityId]}
                  />
                </Keeps>
              )
            }
            apply={(change) => sendGroupChange(change, env)}
            ownerIds={ownerIds}
            review={review}
            onCancel={onClose}
            onDone={() =>
              finish(
                <Trans
                  t={t}
                  i18nKey="groupDialog.removed"
                  components={{ name: <Named text={action.name} /> }}
                />,
              )
            }
          />
        );
      }
      case 'delete':
        return (
          <RotationConfirm
            title={
              <Trans
                t={t}
                i18nKey="groupDialog.deleteQuestion"
                components={{ name: <Named text={name} /> }}
              />
            }
            intro={<p className="text-sm text-muted-foreground">{t('groupDialog.deleteIntro')}</p>}
            confirmLabel={t('groupDialog.titles.delete')}
            none={t('groupDialog.deleteNone')}
            confirmNone
            make={() => groupOperations.planDeleteGroup(ctx, { spaceId, groupId })}
            plansOf={({ rotations }) =>
              rotations.map(({ plan }) => ({ label: shareNameById(tree, plan.shareId), plan }))
            }
            summary={(change) => (
              <Keeps>
                <ChangeReview
                  spaceId={spaceId}
                  change={change}
                  shareIds={sharesIn(change)}
                  personIds={peopleIn(group).map((m) => m.identity.id)}
                />
              </Keeps>
            )}
            apply={(change) => sendGroupChange(change, env)}
            ownerIds={ownerIds}
            review={review}
            onCancel={onClose}
            onDone={() =>
              finish(
                <Trans
                  t={t}
                  i18nKey="groupDialog.deleted"
                  components={{ name: <Named text={name} /> }}
                />,
                true,
              )
            }
          />
        );
    }
  };

  const title =
    action?.kind === 'add'
      ? t('groupDialog.titles.add')
      : action?.kind === 'add-agent'
        ? t('groupDialog.titles.addAgent')
        : action?.kind === 'rename'
          ? t('groupDialog.titles.rename')
          : action?.kind === 'delete'
            ? t('groupDialog.titles.delete')
            : t('groupDialog.removeFromGroup');

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        dialogClassName="sm:max-w-xl"
        {...(action?.kind === 'key'
          ? { labelledBy: headingId, describedBy: `${headingId}-about` }
          : labels)}
        locked={locked}
      >
        <HoldOpen value={hold}>
          {action?.kind === 'key' ? (
            body()
          ) : (
            <>
              {panel}
              <div className="grid gap-4" hidden={panel !== null}>
                <DialogHeader>
                  <DialogTitle>{title}</DialogTitle>
                  <DialogDescription>
                    <Trans
                      t={t}
                      i18nKey="groupDialog.about"
                      components={{ name: <Named text={name} /> }}
                    />
                  </DialogDescription>
                </DialogHeader>
                {open && body()}
              </div>
            </>
          )}
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}

// What the person, or each of the group's people, keeps in each folder.
function Keeps({ children }: { children: ReactNode }) {
  const { t } = useT('sharing');
  return (
    <section aria-label={t('groupDialog.keepsLabel')} className="grid gap-2">
      <h3 className="text-sm font-bold text-subtle-foreground">{t('groupDialog.keeps')}</h3>
      {children}
    </section>
  );
}

/**
 * Add someone to a group: pick or find them by email, then look over the
 * folders the group has, with the access they will get and the history
 * notice, before every version is sealed to them with the membership.
 */
function AddMember({
  spaceId,
  group,
  review,
  onDone,
}: {
  spaceId: SpaceId;
  group: groupOperations.Group;
  review: Parameters<typeof PersonFinder>[0]['review'];
  onDone: (message: ReactNode) => Promise<void>;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const satisfies = useOwnerRequirements(spaceId);
  const { data: keys } = useQuery(spaceKeysQuery(ctx, spaceId));
  const [found, setFound] = useState<Person | null>(null);
  const { groupId } = group;
  if (!found?.entry) {
    return (
      <PersonFinder
        withAccess={false}
        submitLabel={t('firstShare.next')}
        review={review}
        exclude={(person) =>
          keys?.listed.some((o) => o.identity.id === person.id) ? (
            <Trans
              t={t}
              i18nKey="groupDialog.ownerNotInGroups"
              components={{ name: <Named text={person.name} /> }}
            />
          ) : group.members.some((m) => m.identity.id === person.id) ? (
            <Trans
              t={t}
              i18nKey="groupDialog.inAlready"
              components={{ name: <Named text={person.name} /> }}
            />
          ) : null
        }
        onFound={({ person }) => setFound(person)}
      />
    );
  }
  const person = found.entry;
  return (
    <GrantConfirm
      title={
        <Trans
          t={t}
          i18nKey="groupDialog.addQuestion"
          components={{
            name: <Named text={found.name} />,
            group: <Named text={groupName(group)} />,
          }}
        />
      }
      confirmLabel={t('groupDialog.addToGroup')}
      make={() => groupOperations.planAddMember(ctx, { spaceId, groupId, person })}
      review={(change) => {
        // The folders the group has now, as the plan seals them.
        const shareIds = (change.after.groups.find((g) => g.groupId === groupId)?.shares ?? []).map(
          (s) => s.shareId,
        );
        return shareIds.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('groupDialog.noFolders')}</p>
        ) : (
          <section aria-label={t('groupDialog.whatTheyGet')} className="grid gap-2">
            <h3 className="text-sm font-bold text-subtle-foreground">
              {t('groupDialog.whatTheyGet')}
            </h3>
            <ChangeReview
              spaceId={spaceId}
              change={change}
              shareIds={shareIds}
              personIds={[person.identity.id]}
            />
          </section>
        );
      }}
      apply={(change) => sendGroupChange(change, { satisfies, ctx })}
      onCancel={() => setFound(null)}
      onDone={() =>
        onDone(
          <Trans
            t={t}
            i18nKey="groupDialog.added"
            components={{ name: <Named text={found.name} /> }}
          />,
        )
      }
    />
  );
}

/**
 * The name this app gives an agent in a message: the person's own name for
 * their agent, or the server's in quotes.
 */
export const agentLabel = (
  ctx: Pick<ClientContext, 'contacts'>,
  agent: groupOperations.GroupAgent,
) =>
  ownAgentName(ctx, agent.agentId) ?? sharingT()('groupDialog.agentQuoted', { name: agent.name });

/**
 * Add an agent to a group (section 7.8): this owner's own agents, and
 * those of the group's people, shown as "agent (for person)". Nothing is
 * sealed: it gets the group's folders once its person confirms, on their
 * Agents page, as only they seal to it (section 9.4). This owner's own
 * agent is confirmed in the same step.
 */
function AddAgent({
  spaceId,
  group,
  onCancel,
  onDone,
}: {
  spaceId: SpaceId;
  group: groupOperations.Group;
  onCancel: () => void;
  onDone: (message: ReactNode) => Promise<void>;
}) {
  const { t } = useT('sharing');
  const ctx = useClient();
  const satisfies = useOwnerRequirements(spaceId);
  const { data: state } = useQuery(groupsQuery(ctx, spaceId));
  const { busy, error, run } = useAction(sharingMessage);
  const me = ctx.identity.public.id;
  const { shared } = ctx.contacts.book.payloads;
  // This person's own agents only while their record lists them live, as confirming needs.
  const onRecord = (agentId: string) =>
    shared.agents.some((a) => a.enrollment.agent.id === agentId) &&
    !shared.revokedAgents.some((r) => r.agentId === agentId);
  const members = new Set(group.members.map((m) => m.identity.id));
  const candidates = (state?.agents ?? []).filter(
    (agent) =>
      !group.agents.some((a) => a.agentId === agent.agentId) &&
      (agent.personId === me ? onRecord(agent.agentId) : members.has(agent.personId)),
  );
  const personIds = [...new Set(candidates.map((a) => a.personId))];
  const { data: people } = useQuery({
    ...peopleQuery(ctx, personIds),
    enabled: personIds.length > 0,
  });
  const person = (id: string) => people?.get(id) ?? describePerson(ctx, id, null);
  const { groupId } = group;

  const add = (agent: groupOperations.GroupAgent) =>
    run(async () => {
      const change = await groupOperations.planAddAgent(ctx, {
        spaceId,
        groupId,
        agentId: agent.agentId,
      });
      await sendGroupChange(change, { satisfies, ctx });
      const label = agentLabel(ctx, agent);
      if (agent.personId !== me) {
        const who = person(agent.personId);
        await onDone(
          <Trans
            t={t}
            i18nKey="groupDialog.agentAdded"
            components={{ agent: <Named text={label} />, name: <Named text={who.name} /> }}
          />,
        );
        return;
      }
      try {
        await runCommand(
          confirmAgentGroup,
          { agentId: agent.agentId, spaceId, groupId },
          { satisfies: requirementsHere(), ctx },
        );
      } catch (error) {
        // It is in the group either way; the page shows where it stands.
        await onDone(
          <Trans
            t={t}
            i18nKey="groupDialog.agentConfirmFailed"
            components={{
              agent: <Named text={label} />,
              message: <Nodes nodes={agentMessage(error)} />,
            }}
          />,
        );
        return;
      }
      await onDone(
        <Trans
          t={t}
          i18nKey="groupDialog.ownAgentAdded"
          components={{ agent: <Named text={label} /> }}
        />,
      );
    });

  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">{t('groupDialog.agentAbout')}</p>
      {state && candidates.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('groupDialog.noAgents')}</p>
      )}
      <ul aria-label={t('groupDialog.agents')} className="grid gap-1">
        {candidates.map((agent) => (
          <AgentRow key={agent.agentId} agent={agent} person={person(agent.personId)}>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void add(agent)}>
              {t('groupDialog.add')}
            </Button>
          </AgentRow>
        ))}
      </ul>
      <ErrorLine error={error} />
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </DialogFooter>
    </div>
  );
}

/** A new name for a group, sealed to the owners as its next version. */
function RenameGroup({
  group,
  onCancel,
  rename,
}: {
  group: groupOperations.Group;
  onCancel: () => void;
  rename: (name: string) => Promise<void>;
}) {
  const { t } = useT('sharing');
  const { busy, error, run } = useAction(sharingMessage);
  return (
    <form
      onSubmit={submitData(async (form) => {
        const next = form.get('name');
        if (typeof next === 'string' && next.trim()) await run(() => rename(next.trim()));
      })}
      className="grid gap-4"
    >
      <div className="grid gap-2">
        <Label htmlFor="group-name">{t('groupDialog.name')}</Label>
        <Input
          id="group-name"
          name="name"
          required
          autoFocus
          maxLength={200}
          defaultValue={group.name ? groupName(group) : ''}
        />
      </div>
      <ErrorLine error={error} />
      <DialogFooter>
        <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {t('groupDialog.rename')}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** "New group": a name, sealed to the space's owners. The group starts empty. */
export function NewGroupDialog({
  spaceId,
  open,
  onClose,
  onDone,
}: {
  spaceId: SpaceId;
  open: boolean;
  onClose: () => void;
  onDone: (name: string) => void;
}) {
  const ctx = useClient();
  const satisfies = useOwnerRequirements(spaceId);
  const queryClient = useQueryClient();
  const { locked, hold } = useHoldOpen();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent locked={locked}>
        <HoldOpen value={hold}>
          {open && (
            <NewGroupForm
              create={async (name) => {
                await runCommand(createGroup, { spaceId, name }, { satisfies, ctx });
                await queryClient.invalidateQueries({
                  queryKey: groupsQuery(ctx, spaceId).queryKey,
                });
                onDone(name);
              }}
            />
          )}
        </HoldOpen>
      </DialogContent>
    </Dialog>
  );
}

function NewGroupForm({ create }: { create: (name: string) => Promise<void> }) {
  const { t } = useT('sharing');
  const { busy, error, run } = useAction(sharingMessage);
  return (
    <form
      onSubmit={submitData(async (form) => {
        const name = form.get('name');
        if (typeof name === 'string' && name.trim()) await run(() => create(name.trim()));
      })}
      className="grid gap-4"
    >
      <DialogHeader>
        <DialogTitle>{t('groupDialog.newTitle')}</DialogTitle>
        <DialogDescription>{t('groupDialog.newAbout')}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor="new-group-name">{t('groupDialog.name')}</Label>
        <Input id="new-group-name" name="name" required autoFocus maxLength={200} />
      </div>
      <ErrorLine error={error} />
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          {t('groupDialog.create')}
        </Button>
      </DialogFooter>
    </form>
  );
}
