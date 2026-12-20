import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { groupOperations, IdentityId, Person } from '@wikistow/client';
import { accessOf, peopleIn } from '@wikistow/client/sharing-model';
import type { FolderId, GroupId, ShareId, SpaceId } from '@wikistow/contracts';
import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { useHeaderHeight } from '@react-navigation/elements';
import { AGENT_ID } from '@wikistow/contracts';
import { isolated, shown as shownName, type Tree } from '../pages';
import {
  accessLabel,
  groupName,
  named,
  shareName,
  shareNameById,
  sharingMessage,
} from '../sharing';
import { filled } from '../words';
import { Button, Problem } from './parts';
import { ConfirmFirst } from './OwnerConfirm';
import { OfflineNote, refusal, treeOptions, type PagesParams, type PagesTools } from './PagesTab';
import { LabelledField } from './settings-parts';
import { shareTitle } from './ShareScreen';
import {
  agentLabelOf,
  ChangeReview,
  GrantConfirm,
  Heading,
  Line,
  needsKeyReview,
  PersonFinder,
  PersonRow,
  refreshAccess,
  RotationConfirm,
  SmallButton,
  Status,
  useStyles,
  ToTop,
  useAction,
  useGroups,
  useHolding,
  useHoldOpen,
  useKeyReview,
  useLive,
  useOwnerStanding,
  usePeople,
  useSheet,
  useSpaceGate,
  OwnerRefusals,
  OwnerUnconfirmed,
  SpaceRefused,
  useSignedOutOn,
  useSpaceKeys,
  Working,
  type KeyOutcome,
} from './sharing-parts';

type ListProps = NativeStackScreenProps<PagesParams, 'Groups'> & { tools: PagesTools };
type GroupProps = NativeStackScreenProps<PagesParams, 'Group'> & { tools: PagesTools };
type Group = groupOperations.Group;
type GroupChange = groupOperations.GroupChange;

/** Where an owner of the space stands, and what a groups screen says until they may act. */
function useOwnerGate(
  tools: PagesTools,
  spaceId: SpaceId,
  /** What the screen lets go of as the space is refused (`useSpaceGate`). */
  drop: () => void,
) {
  const w = tools.words.sharing;
  const online = useLive(tools);
  const treeQuery = useQuery(treeOptions(tools, spaceId));
  useSignedOutOn(tools, treeQuery.error);
  const tree = treeQuery;
  // Refused by the server, as after another owner removed this person:
  // nothing of the space shows, nor its owner controls, until a tree asked
  // after that comes (#1354). An owner's read refused here hides what only
  // an owner sees till then (`unconfirmed`).
  const { refused, unconfirmed, guard, onRefusal } = useSpaceGate(tools, spaceId, drop);
  const shownTree = refused ? undefined : tree.data;
  const standing = useOwnerStanding(tools, spaceId, shownTree);
  // The owner's reads go by the tree (`standsOwner`); what they show waits.
  const standsOwner = standing === 'owner';
  const owner = standsOwner && !unconfirmed;
  const gate: ReactNode = refused ? (
    <SpaceRefused tools={tools} />
  ) : unconfirmed ? (
    <OwnerUnconfirmed tools={tools} spaceId={spaceId} />
  ) : standing === null && tree.data ? (
    <Line muted>{w.groupsOwnersOnly}</Line>
  ) : standing === 'unconfirmed' ? (
    // The question itself, or why owner actions wait (#1262).
    <ConfirmFirst tools={tools} spaceId={spaceId} tree={tree.data} note={w.groupsConfirmFirst} />
  ) : !owner && online ? (
    <Working label={w.loading} />
  ) : null;
  return { tree: shownTree, owner, standsOwner, gate, refused, guard, onRefusal };
}

/**
 * A space's groups, for its owners (#1261), as the web's Groups page: each
 * by name, with its people and the folders it has, opening to manage it;
 * New group makes one, its name sealed to the space's owners.
 */
export function GroupsScreen({ route, navigation, tools }: ListProps) {
  const styles = useStyles();
  const { words, library } = tools;
  const w = words.sharing;
  const { spaceId } = route.params;
  const [done, setDoneNow] = useState<string | null>(null);
  // New group's form goes with the lists as the space is refused (#1354).
  const { tree, owner, standsOwner, gate, refused, guard, onRefusal } = useOwnerGate(
    tools,
    spaceId,
    () => setDoneNow(null),
  );
  // Nothing New group started before the latest refusal says (`guard`).
  const setDone = guard(setDoneNow);
  const groups = useGroups(tools, spaceId, standsOwner);
  const person = usePeople(
    tools,
    groups.data?.groups.flatMap((g) => peopleIn(g).map((m) => m.identity.id)) ?? [],
  );
  const headerHeight = useHeaderHeight();
  useEffect(() => {
    navigation.setOptions({ title: w.groupsTitle });
  }, [navigation, w]);

  return (
    <OwnerRefusals value={onRefusal}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={headerHeight}
      >
        <ScrollView
          testID="groups"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.screen}
          keyboardShouldPersistTaps="handled"
        >
          {/* Not over a space refused: what the phone kept of it isn't shown. */}
          {!refused && <OfflineNote />}
          {!refused && (
            <Line muted>{filled(w.groupsAbout, { name: named(shareName(w, tree, null)) })}</Line>
          )}
          {gate}
          {owner && groups.error && (
            <>
              <Problem>{sharingMessage(w, groups.error, library.sharing)}</Problem>
              <View style={styles.buttons}>
                <Button
                  testID="groups-again"
                  label={words.ownerWork.tryAgain}
                  busy={groups.isFetching}
                  onPress={() => void groups.refetch()}
                />
              </View>
            </>
          )}
          {owner && groups.data && (
            <View style={styles.stack}>
              <Heading>
                {filled(w.groupsCount, { count: String(groups.data.groups.length) })}
              </Heading>
              <NewGroup
                tools={tools}
                spaceId={spaceId}
                onOpen={() => setDone(null)}
                onMade={setDone}
              />
              {done && <Status testID="groups-done">{done}</Status>}
              {groups.data.groups.length === 0 && <Line muted>{w.groupsEmpty}</Line>}
              {groups.data.groups.map((group) => {
                const members = peopleIn(group);
                return (
                  <View key={group.groupId} style={styles.note} testID={`group-${group.groupId}`}>
                    <SmallButton
                      testID={`group-open-${group.groupId}`}
                      label={shownName(groupName(w, group))}
                      onPress={() => {
                        // Said for the group made, not for whatever comes back here.
                        setDone(null);
                        navigation.push('Group', { spaceId, groupId: group.groupId });
                      }}
                    />
                    <Line muted>
                      {`${filled(w.peopleCount, { count: String(members.length) })} · ${filled(
                        w.foldersCount,
                        { count: String(group.shares.length) },
                      )}`}
                    </Line>
                    <Line>
                      {members.length === 0
                        ? w.noOneYet
                        : members
                            .map((m) => named(person(m.identity.id).name))
                            .join(w.listSeparator)}
                    </Line>
                    {group.shares.map((held) => (
                      <View key={held.shareId} style={styles.buttons}>
                        <Text style={[styles.muted, { flex: 1 }]} numberOfLines={1}>
                          {named(shareNameById(w, tree, held.shareId))}
                        </Text>
                        <Text style={styles.muted}>{accessLabel(w, accessOf(held))}</Text>
                      </View>
                    ))}
                  </View>
                );
              })}
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </OwnerRefusals>
  );
}

/**
 * **New group**, and its form, on the groups' list: a part of its own, so
 * a space refused while one is made takes it, its hold on the screen and
 * its error with it (#1354).
 */
function NewGroup({
  tools,
  spaceId,
  onOpen,
  onMade,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  onOpen: () => void;
  onMade: (message: string) => void;
}) {
  const styles = useStyles();
  const { words, ctx, library } = tools;
  const w = words.sharing;
  const hold = useHoldOpen();
  const queries = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const { busy, error, setError, run } = useAction(tools);
  useHolding(hold, busy);
  const create = () =>
    run(async () => {
      const typed = name.trim();
      if (!typed) return;
      await library.sharing.createGroup(ctx, { spaceId, name: typed });
      await queries.invalidateQueries({ queryKey: ['sharing', 'groups', spaceId] });
      setCreating(false);
      setName('');
      onMade(filled(w.groupReady, { name: named(typed) }));
    });
  return creating ? (
    <View style={styles.note} testID="group-new">
      <Heading>{w.newGroupTitle}</Heading>
      <Line muted>{w.newGroupAbout}</Line>
      <LabelledField
        testID="group-new-name"
        label={w.groupNameLabel}
        value={name}
        onChangeText={setName}
        maxLength={200}
        autoCapitalize="sentences"
        autoFocus
        returnKeyType="done"
        onSubmitEditing={() => void create()}
      />
      {error && <Problem>{error}</Problem>}
      <View style={styles.buttons}>
        <Button
          testID="group-new-go"
          busy={busy}
          disabled={!name.trim()}
          label={w.createGroup}
          onPress={() => void create()}
        />
        <Button
          testID="group-new-cancel"
          quiet
          disabled={busy}
          label={w.cancel}
          onPress={() => {
            setCreating(false);
            setName('');
            setError(null);
          }}
        />
      </View>
    </View>
  ) : (
    <View style={styles.buttons}>
      <Button
        testID="groups-new"
        quiet
        label={w.newGroup}
        onPress={() => {
          onOpen();
          setCreating(true);
        }}
      />
    </View>
  );
}

/** What the owner is doing to the group, in place of its lists until done. */
type Doing =
  | { kind: 'add' }
  | { kind: 'add-agent' }
  | { kind: 'remove'; identityId: IdentityId; name: string }
  | { kind: 'rename' }
  | { kind: 'delete' };

/**
 * One group, for the space's owners (#1261), as the web's group page and
 * its dialogs (`group-dialogs.tsx`): its people, with Key changed and
 * Waiting for keys, Add member and Remove from group; its agents, with Add
 * agent; the folders it has, changed in each folder's Share screen; Rename
 * and Delete group. Every change shows, for each folder, who keeps access
 * and what each person keeps before any keys change.
 */
export function GroupScreen({ route, navigation, tools }: GroupProps) {
  const styles = useStyles();
  const { words, library } = tools;
  const w = words.sharing;
  const { spaceId, groupId } = route.params;
  const [doing, setDoingNow] = useState<Doing | null>(null);
  const [done, setDoneNow] = useState<string | null>(null);
  // What was under way or said goes as the space is refused (#1354).
  const { tree, owner, standsOwner, gate, refused, guard, onRefusal } = useOwnerGate(
    tools,
    spaceId,
    () => {
      setDoingNow(null);
      setDoneNow(null);
      setDeletedNow(false);
      closeSheet();
      cancelReview();
    },
  );
  const groups = useGroups(tools, spaceId, standsOwner);
  const keys = useSpaceKeys(tools, spaceId, standsOwner);
  // Only an owner's, as the lists are: nothing of a space refused shows,
  // nor of one this person no longer owns, its group's name included (#1354).
  const group = owner ? groups.data?.groups.find((g) => g.groupId === groupId) : undefined;
  const members = group ? peopleIn(group) : [];
  // Its agents, each with its person and the server's name for it.
  const agents = (group?.agents ?? []).flatMap(({ agentId, confirmed }) => {
    const listed = groups.data?.agents.find((a) => a.agentId === agentId);
    return listed ? [{ ...listed, confirmed }] : [];
  });
  const person = usePeople(tools, [
    ...members.map((m) => m.identity.id),
    ...agents.map((a) => a.personId),
  ]);
  const hold = useHoldOpen();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const toTop = useCallback(() => scroll.current?.scrollTo({ y: 0, animated: false }), []);
  const { panel, review, cancel: cancelReview } = useKeyReview(tools, spaceId, hold, toTop);
  const [sheetElement, sheet, closeSheet] = useSheet(words);
  // Nothing a step started before the latest refusal starts or says (`guard`).
  const setDoing = guard(setDoingNow);
  const setDone = guard(setDoneNow);
  // Once it's deleted, the screen says so instead of showing the group gone.
  const [deleted, setDeletedNow] = useState(false);
  const setDeleted = guard(setDeletedNow);
  const headerHeight = useHeaderHeight();
  const name = group ? groupName(w, group) : w.groupTitle;
  useEffect(() => {
    navigation.setOptions({ title: shownName(name) });
  }, [navigation, name]);
  const waiting = (id: string) =>
    !!group &&
    !!groups.data?.waiting.some(
      (entry) =>
        entry.person.identity.id === id && group.shares.some((s) => s.shareId === entry.shareId),
    );
  const ownerIds = new Set(keys.data?.listed.map((o) => o.identity.id) ?? []);
  const agentLabel = (agent: groupOperations.GroupAgent) => agentLabelOf(tools, agent);
  const act = (next: Doing) => {
    setDone(null);
    setDoing(next);
  };
  const finish = (message: string | null, gone = false) => {
    setDoing(null);
    if (gone) setDeleted(true);
    setDone(message);
  };
  const here = { tools, spaceId, tree, review, onBusy: hold };

  // A member's key changed: the warning, then what confirming leaves them with.
  const reviewKey = async (who: Person) => {
    setDone(null);
    const outcome = await review(who);
    if (outcome === 'confirmed') setDone(filled(w.groupKeyConfirmed, { name: named(who.name) }));
  };

  const body = () => {
    if (!group) return null;
    switch (doing?.kind) {
      case 'add':
        return (
          <AddMember {...here} group={group} ownerIds={ownerIds} sheet={sheet} onClose={finish} />
        );
      case 'add-agent':
        return <AddAgent {...here} group={group} state={groups.data} onClose={finish} />;
      case 'rename':
        return <RenameGroup {...here} group={group} onClose={finish} />;
      case 'remove':
        return (
          <RemoveMember
            {...here}
            group={group}
            state={groups.data}
            identityId={doing.identityId}
            name={doing.name}
            ownerIds={ownerIds}
            onClose={finish}
          />
        );
      case 'delete':
        return <DeleteGroup {...here} group={group} ownerIds={ownerIds} onClose={finish} />;
      case undefined:
        break;
    }
    return (
      <>
        <View style={styles.buttons}>
          <Button
            testID="group-rename"
            quiet
            disabled={!group.name}
            label={w.renameGroup}
            onPress={() => act({ kind: 'rename' })}
          />
          <Button
            testID="group-delete"
            quiet
            label={w.deleteGroup}
            onPress={() => act({ kind: 'delete' })}
          />
        </View>
        <Heading>{w.groupMembers}</Heading>
        <View style={styles.buttons}>
          <Button
            testID="group-add"
            quiet
            label={w.addMember}
            onPress={() => act({ kind: 'add' })}
          />
          <Button
            testID="group-add-agent"
            quiet
            label={w.addAgent}
            onPress={() => act({ kind: 'add-agent' })}
          />
        </View>
        {members.length === 0 && agents.length === 0 && <Line muted>{w.groupEmpty}</Line>}
        {members.map((member) => {
          // As the directory lists them now, as the web's group page names them.
          const who = person(member.identity.id);
          return (
            <PersonRow
              key={who.id}
              words={words}
              person={who}
              testID={`group-member-${who.id}`}
              detail={waiting(who.id) ? w.waitingMark : undefined}
            >
              {needsKeyReview(who) ? (
                <SmallButton
                  testID={`group-key-${who.id}`}
                  warn
                  label={w.keyChanged}
                  onPress={() => void reviewKey(who)}
                />
              ) : (
                waiting(who.id) && (
                  // Everywhere in the space they wait, as Give access gives it all at once (#1262).
                  <SmallButton
                    testID={`group-give-${who.id}`}
                    label={words.ownerWork.give}
                    onPress={() => navigation.push('GiveAccess', { spaceId, personId: who.id })}
                  />
                )
              )}
              <SmallButton
                testID={`group-remove-${who.id}`}
                label={w.removeFromGroup}
                onPress={() =>
                  act({
                    kind: 'remove',
                    identityId: member.identity.id as IdentityId,
                    name: who.name,
                  })
                }
              />
            </PersonRow>
          );
        })}
        {agents.map((agent) => {
          const who = person(agent.personId);
          return (
            <View key={agent.agentId} style={styles.row} testID={`group-agent-${agent.agentId}`}>
              <View style={styles.rowText}>
                <Text style={styles.name} numberOfLines={1}>
                  {isolated(agentLabel(agent))}
                </Text>
                <Text style={styles.small}>
                  {who.self ? w.viaYou : filled(w.viaPerson, { name: named(who.name) })}
                </Text>
                {!agent.confirmed && (
                  <Text style={styles.small}>
                    {who.self ? w.untilYou : filled(w.untilThem, { name: named(who.name) })}
                  </Text>
                )}
              </View>
              <SmallButton
                testID={`group-remove-${agent.agentId}`}
                label={w.removeFromGroup}
                onPress={() =>
                  act({ kind: 'remove', identityId: agent.agentId, name: agentLabel(agent) })
                }
              />
            </View>
          );
        })}
        <Heading>{w.groupFolders}</Heading>
        <Line muted>{group.shares.length === 0 ? w.groupNoFolders : w.groupChangeAccess}</Line>
        {group.shares.map((held) => {
          const rootId = (groups.data?.shares.find((s) => s.shareId === held.shareId)?.rootId ??
            null) as FolderId | null;
          const label = shareNameById(w, tree, held.shareId);
          return (
            <View key={held.shareId} style={styles.row}>
              <View style={styles.rowText}>
                <Text style={styles.name} numberOfLines={2}>
                  {`${named(label)}${rootId === null ? ` ${w.wholeSpace}` : ''}`}
                </Text>
                <Text style={styles.small}>{accessLabel(w, accessOf(held))}</Text>
              </View>
              <SmallButton
                testID={`group-manage-${held.shareId}`}
                label={w.manage}
                onPress={() =>
                  navigation.push('Share', { spaceId, rootId, title: shareTitle(words, label) })
                }
              />
            </View>
          );
        })}
      </>
    );
  };

  return (
    <OwnerRefusals value={onRefusal}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={headerHeight}
      >
        {sheetElement}
        <ToTop value={toTop}>
          <ScrollView
            ref={scroll}
            testID="group"
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={styles.screen}
            keyboardShouldPersistTaps="handled"
          >
            {!refused && <OfflineNote />}
            {refused ? gate : panel}
            {!refused && (
              <View style={[styles.stack, panel !== null && { display: 'none' }]}>
                <Line muted>{w.groupAbout}</Line>
                {gate}
                {owner && groups.error && (
                  <>
                    <Problem>{sharingMessage(w, groups.error, library.sharing)}</Problem>
                    <View style={styles.buttons}>
                      <Button
                        testID="group-again"
                        label={words.ownerWork.tryAgain}
                        busy={groups.isFetching}
                        onPress={() => void groups.refetch()}
                      />
                    </View>
                  </>
                )}
                {owner && groups.data && !group && !deleted && <Line muted>{w.groupGone}</Line>}
                {done && <Status testID="group-done">{done}</Status>}
                {deleted && (
                  <View style={styles.buttons}>
                    <Button
                      testID="group-back"
                      quiet
                      label={w.backToGroups}
                      onPress={() => navigation.goBack()}
                    />
                  </View>
                )}
                {owner && group && !deleted && body()}
              </View>
            )}
          </ScrollView>
        </ToTop>
      </KeyboardAvoidingView>
    </OwnerRefusals>
  );
}

/** What a group's parts take. */
type Here = {
  tools: PagesTools;
  spaceId: SpaceId;
  tree: Tree | undefined;
  review: (person: Person) => Promise<KeyOutcome>;
  onBusy: (busy: boolean) => void;
};

// The group's folders as a plan found them, which may be newer than the screen.
const sharesIn = (group: Group, change: GroupChange): ShareId[] => [
  ...new Set([
    ...group.shares.map((s) => s.shareId),
    ...(change.after.groups.find((g) => g.groupId === group.groupId)?.shares ?? []).map(
      (s) => s.shareId,
    ),
    ...change.rotations.map(({ plan }) => plan.shareId),
  ]),
];

/**
 * Add someone to a group, as the web's `AddMember`: pick or find them by
 * email, then look over the folders the group has, with the access they
 * will get and the history notice, before every version is sealed to them.
 */
function AddMember({
  group,
  ownerIds,
  sheet,
  onClose,
  ...here
}: Here & {
  group: Group;
  ownerIds: ReadonlySet<string>;
  sheet: ReturnType<typeof useSheet>[1];
  onClose: (message: string | null) => void;
}) {
  const styles = useStyles();
  const { tools, spaceId, tree, review, onBusy } = here;
  const { words, ctx, library } = tools;
  const w = words.sharing;
  const queries = useQueryClient();
  const [found, setFound] = useState<(Person & { entry: NonNullable<Person['entry']> }) | null>(
    null,
  );
  const { groupId } = group;
  if (!found) {
    return (
      <View style={styles.stack} testID="group-add-member">
        <Heading>{w.addMember}</Heading>
        <PersonFinder
          tools={tools}
          sheet={sheet}
          withAccess={false}
          submitLabel={w.next}
          review={review}
          exclude={(person) =>
            ownerIds.has(person.id)
              ? filled(w.ownerNotInGroups, { name: named(person.name) })
              : group.members.some((m) => m.identity.id === person.id)
                ? filled(w.inGroupAlready, { name: named(person.name) })
                : null
          }
          onFound={({ person }) => setFound(person)}
        />
        <View style={styles.buttons}>
          <Button testID="group-add-cancel" quiet label={w.cancel} onPress={() => onClose(null)} />
        </View>
      </View>
    );
  }
  const person = found.entry;
  return (
    <GrantConfirm
      tools={tools}
      title={filled(w.addToGroupQuestion, {
        name: named(found.name),
        group: named(groupName(w, group)),
      })}
      confirmLabel={w.addToGroup}
      make={() => library.sharing.planAddMember(ctx, { spaceId, groupId, person })}
      review={(change) => {
        // The folders the group has now, as the plan seals them.
        const shareIds = (change.after.groups.find((g) => g.groupId === groupId)?.shares ?? []).map(
          (s) => s.shareId,
        );
        return shareIds.length === 0 ? (
          <Line muted>{w.groupAddNoFolders}</Line>
        ) : (
          <View style={styles.stack}>
            <Heading>{w.whatTheyGet}</Heading>
            <ChangeReview
              tools={tools}
              tree={tree}
              change={change}
              shareIds={shareIds}
              personIds={[person.identity.id]}
            />
          </View>
        );
      }}
      apply={(change) => library.sharing.applyGroupChange(ctx, change)}
      onCancel={() => setFound(null)}
      onDone={async () => {
        await refreshAccess(queries, tools, spaceId);
        onClose(filled(w.addedToGroup, { name: named(found.name) }));
      }}
      onBusy={onBusy}
    />
  );
}

/**
 * Add an agent to a group (section 7.8), as the web's `AddAgent`: this
 * owner's own agents, and those of the group's people. Nothing is sealed:
 * it gets the group's folders once its person confirms, as only they seal
 * to it (section 9.4). This owner's own agent is confirmed in the same step.
 */
function AddAgent({
  group,
  state,
  onClose,
  ...here
}: Here & {
  group: Group;
  state: groupOperations.SpaceGroups | undefined;
  onClose: (message: string | null) => void;
}) {
  const styles = useStyles();
  const { tools, spaceId, onBusy } = here;
  const { words, ctx, library } = tools;
  const w = words.sharing;
  const queries = useQueryClient();
  const { busy, error, run } = useAction(tools);
  useHolding(onBusy, busy);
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
  const person = usePeople(
    tools,
    candidates.map((a) => a.personId),
  );
  const label = (agent: groupOperations.GroupAgent) => agentLabelOf(tools, agent);
  const add = (agent: groupOperations.GroupAgent) =>
    run(async () => {
      const change = await library.sharing.planAddAgent(ctx, {
        spaceId,
        groupId: group.groupId,
        agentId: agent.agentId,
      });
      await library.sharing.applyGroupChange(ctx, change);
      const values = { agent: isolated(label(agent)), name: named(person(agent.personId).name) };
      let message: string;
      if (agent.personId !== me) message = filled(w.agentAdded, values);
      else {
        try {
          await library.sharing.confirmAgentGroup(ctx, {
            agentId: agent.agentId,
            spaceId,
            groupId: group.groupId,
          });
          message = filled(w.ownAgentAdded, values);
        } catch (caught) {
          // Refused, the space may be gone: the gate closes the step (#1354).
          if (refusal(caught)) throw caught;
          // It is in the group either way; the group shows where it stands.
          message = filled(w.agentConfirmFailed, values);
        }
      }
      await refreshAccess(queries, tools, spaceId);
      onClose(message);
    });
  return (
    <View style={styles.stack} testID="group-add-agent-step">
      <Heading>{w.addAgent}</Heading>
      <Line muted>{w.agentAbout}</Line>
      {state && candidates.length === 0 && <Line muted>{w.noAgents}</Line>}
      {candidates.map((agent) => {
        const who = person(agent.personId);
        return (
          <View key={agent.agentId} style={styles.row}>
            <View style={styles.rowText}>
              <Text style={styles.name} numberOfLines={1}>
                {isolated(label(agent))}
              </Text>
              <Text style={styles.small}>
                {who.self ? w.viaYou : filled(w.viaPerson, { name: named(who.name) })}
              </Text>
            </View>
            <SmallButton
              testID={`agent-add-${agent.agentId}`}
              label={w.add}
              disabled={busy}
              onPress={() => void add(agent)}
            />
          </View>
        );
      })}
      {error && <Problem>{error}</Problem>}
      <View style={styles.buttons}>
        <Button
          testID="agent-cancel"
          quiet
          disabled={busy}
          label={w.cancel}
          onPress={() => onClose(null)}
        />
      </View>
    </View>
  );
}

/** A new name for a group, sealed to the owners as its next version, as the web's `RenameGroup`. */
function RenameGroup({
  group,
  onClose,
  ...here
}: Here & { group: Group; onClose: (message: string | null) => void }) {
  const styles = useStyles();
  const { tools, spaceId, onBusy } = here;
  const { words, ctx, library } = tools;
  const w = words.sharing;
  const queries = useQueryClient();
  const [name, setName] = useState(group.name ? groupName(w, group) : '');
  const { busy, error, run } = useAction(tools);
  useHolding(onBusy, busy);
  const rename = () =>
    run(async () => {
      const next = name.trim();
      if (!next || !group.name) return;
      await library.sharing.renameGroup(ctx, {
        spaceId,
        groupId: group.groupId,
        current: group.name,
        name: next,
      });
      await refreshAccess(queries, tools, spaceId);
      onClose(filled(w.groupRenamed, { name: named(next) }));
    });
  return (
    <View style={styles.stack} testID="group-rename-step">
      <Heading>{w.renameGroupTitle}</Heading>
      <LabelledField
        testID="group-rename-name"
        label={w.groupNameLabel}
        value={name}
        onChangeText={setName}
        maxLength={200}
        autoCapitalize="sentences"
        autoFocus
        returnKeyType="done"
        onSubmitEditing={() => void rename()}
      />
      {error && <Problem>{error}</Problem>}
      <View style={styles.buttons}>
        <Button
          testID="group-rename-go"
          busy={busy}
          disabled={!name.trim()}
          label={w.renameButton}
          onPress={() => void rename()}
        />
        <Button
          testID="group-rename-cancel"
          quiet
          disabled={busy}
          label={w.cancel}
          onPress={() => onClose(null)}
        />
      </View>
    </View>
  );
}

/**
 * Take someone, or an agent, out of a group, as the web's: for each folder
 * the group has, who keeps access and what they keep, before any keys
 * change. A person's agents leave with them.
 */
function RemoveMember({
  group,
  state,
  identityId,
  name,
  ownerIds,
  onClose,
  ...here
}: Here & {
  group: Group;
  state: groupOperations.SpaceGroups | undefined;
  identityId: IdentityId;
  name: string;
  ownerIds: ReadonlySet<string>;
  onClose: (message: string | null) => void;
}) {
  const styles = useStyles();
  const { tools, spaceId, tree, review, onBusy } = here;
  const { words, ctx, library } = tools;
  const w = words.sharing;
  const queries = useQueryClient();
  const agent = AGENT_ID.test(identityId);
  // A person's agents leave with them.
  const theirAgents = agent
    ? []
    : group.agents.filter(
        (a) =>
          state?.agents.find((listed) => listed.agentId === a.agentId)?.personId === identityId,
      );
  return (
    <RotationConfirm
      tools={tools}
      title={filled(w.removeFromGroupQuestion, {
        name: named(name),
        group: named(groupName(w, group)),
      })}
      {...(theirAgents.length > 0
        ? {
            intro:
              theirAgents.length === 1
                ? w.theirAgentOne
                : filled(w.theirAgentsMany, { count: String(theirAgents.length) }),
          }
        : {})}
      confirmLabel={w.removeFromGroup}
      none={agent ? w.removeNoneAgent : w.removeMemberNone}
      confirmNone
      make={() =>
        library.sharing.planRemoveMember(ctx, { spaceId, groupId: group.groupId, identityId })
      }
      plansOf={({ rotations }) =>
        rotations.map(({ plan }) => ({ label: shareNameById(w, tree, plan.shareId), plan }))
      }
      summary={(change) =>
        // An agent keeps nothing but what its person gives it; its rotations say enough.
        !agent && (
          <View style={styles.stack}>
            <Heading>{w.eachFolderAfter}</Heading>
            <ChangeReview
              tools={tools}
              tree={tree}
              change={change}
              shareIds={sharesIn(group, change)}
              personIds={[identityId]}
            />
          </View>
        )
      }
      apply={(change) => library.sharing.applyGroupChange(ctx, change)}
      ownerIds={ownerIds}
      review={review}
      onCancel={() => onClose(null)}
      onDone={async () => {
        await refreshAccess(queries, tools, spaceId);
        onClose(filled(w.removedFromGroup, { name: named(name) }));
      }}
      onBusy={onBusy}
    />
  );
}

/** Delete a group, out of every folder it has, as the web's, showing what each of its people keeps. */
function DeleteGroup({
  group,
  ownerIds,
  onClose,
  ...here
}: Here & {
  group: Group;
  ownerIds: ReadonlySet<string>;
  onClose: (message: string | null, gone?: boolean) => void;
}) {
  const styles = useStyles();
  const { tools, spaceId, tree, review, onBusy } = here;
  const { words, ctx, library } = tools;
  const w = words.sharing;
  const queries = useQueryClient();
  const name = named(groupName(w, group));
  return (
    <RotationConfirm
      tools={tools}
      title={filled(w.deleteGroupQuestion, { name })}
      intro={w.deleteGroupIntro}
      confirmLabel={w.deleteGroup}
      none={w.deleteGroupNone}
      confirmNone
      make={() => library.sharing.planDeleteGroup(ctx, { spaceId, groupId: group.groupId })}
      plansOf={({ rotations }) =>
        rotations.map(({ plan }) => ({ label: shareNameById(w, tree, plan.shareId), plan }))
      }
      summary={(change) => (
        <View style={styles.stack}>
          <Heading>{w.eachFolderAfter}</Heading>
          <ChangeReview
            tools={tools}
            tree={tree}
            change={change}
            shareIds={sharesIn(group, change)}
            personIds={peopleIn(group).map((m) => m.identity.id)}
          />
        </View>
      )}
      apply={(change) => library.sharing.applyGroupChange(ctx, change)}
      ownerIds={ownerIds}
      review={review}
      onCancel={() => onClose(null)}
      onDone={async () => {
        // The screen says it is deleted first, so it never shows the group missing.
        onClose(filled(w.groupDeleted, { name }), true);
        await refreshAccess(queries, tools, spaceId);
      }}
      onBusy={onBusy}
    />
  );
}

/** A group's name for a screen title, from the groups list as loaded. */
export const groupTitle = (words: PagesTools['words'], group: Group | undefined) =>
  group ? shownName(groupName(words.sharing, group)) : words.sharing.groupTitle;

export type { GroupId };
