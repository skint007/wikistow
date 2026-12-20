import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { IdentityId, Person } from '@wikistow/client';
import { accessOf, peopleIn, type Access } from '@wikistow/client/sharing-model';
import type { FolderId, ShareId, SpaceId } from '@wikistow/contracts';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { isolated } from '../pages';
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
import { OfflineNote, treeOptions, type PagesParams, type PagesTools } from './PagesTab';
import { ConfirmFirst } from './OwnerConfirm';
import { ownerWorkChanged } from './PendingOwnerWork';
import { AddAgain, OwnerTasks, RenewKeys, RotateKeys } from './OwnerTasks';
import { shareTitle, StopSharing } from './ShareScreen';
import {
  agentLabelOf,
  Heading,
  Line,
  NewMark,
  Note,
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
  useHoldScreen,
  useKeyReview,
  useLive,
  useOwnerStanding,
  usePeople,
  useShares,
  useSheet,
  useSignedOutOn,
  useSpaceGate,
  OwnerRefusals,
  OwnerUnconfirmed,
  SpaceRefused,
  useSpaceKeys,
  useTicks,
  Working,
  type Found,
  type KeyOutcome,
} from './sharing-parts';

type Props = NativeStackScreenProps<PagesParams, 'Members'> & { tools: PagesTools };

/** What the owner is doing on the screen, shown in place of the lists until done. */
type Doing =
  | { kind: 'add' }
  | { kind: 'transfer' }
  /** A transfer's new owner is added: leaving is next, kept here across an owner check. */
  | { kind: 'handed'; person: Person }
  /** Remove an owner, this person included; `retry` when an earlier try didn't go through. */
  | { kind: 'remove'; ownerId: IdentityId; retry?: boolean }
  /** After a transfer, renew the keys the previous owner still knows (#1262). */
  | { kind: 'renew'; previousOwner: IdentityId }
  /** New keys for a share an agent kept the keys of (#1262). */
  | { kind: 'rotate'; shareId: ShareId }
  /** Add again a co-owner who replaced their keys (#1262). */
  | { kind: 'add-again'; ownerId: IdentityId }
  | { kind: 'stop'; shareId: ShareId; rootId: FolderId | null }
  | { kind: 'everywhere'; identityId: IdentityId };

/**
 * Members and owners of a space, for its owners (#1261), as the web's
 * Members page (`members.tsx`) and its owner dialog (`owner-dialog.tsx`):
 * the owners, with Add co-owner, Transfer, Leave and Remove; each shared
 * folder and who has it, with Manage and Stop sharing; and the people with
 * access, with Remove from every folder. Each change says what it gives or
 * takes away first, and every key rotation shows who keeps access. Groups
 * are a screen of their own. It needs the server.
 */
export function MembersScreen({ route, navigation, tools }: Props) {
  const styles = useStyles();
  const { words, ctx, library } = tools;
  const w = words.sharing;
  const { spaceId, start } = route.params;
  const online = useLive(tools);
  const treeQuery = useQuery(treeOptions(tools, spaceId));
  useSignedOutOn(tools, treeQuery.error);
  const tree = treeQuery;
  // Refused by the server, as after another owner removed this person, or
  // the space was deleted: nothing of it shows, nor its owner controls,
  // until a tree asked after that comes (#1354). An owner's read refused
  // here hides what only an owner sees till then (`unconfirmed`). What was
  // under way or said goes as either comes.
  const { refused, unconfirmed, guard, onRefusal } = useSpaceGate(tools, spaceId, () => {
    setDoingNow(null);
    setDoneNow(null);
    closeSheet();
    cancelReview();
    if (start) navigation.setParams({ start: undefined });
  });
  const standing = useOwnerStanding(tools, spaceId, refused ? undefined : tree.data);
  // The owner's reads go by the tree; what they show waits for a newer one
  // after a refusal of one (`unconfirmed`).
  const standsOwner = standing === 'owner';
  const owner = standsOwner && !unconfirmed;
  const keys = useSpaceKeys(tools, spaceId, standsOwner);
  const shares = useShares(tools, spaceId, standsOwner);
  const groups = useGroups(tools, spaceId, standsOwner);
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
  const person = usePeople(tools, [...owners, ...memberIds, ...agentPeople]);
  const [doing, setDoingNow] = useState<Doing | null>(null);
  const [done, setDoneNow] = useState<string | null>(null);
  const { hold, whenFree } = useHoldScreen();
  // Left the space: back to the spaces once nothing holds this screen.
  const leave = () => {
    setDoing(null);
    whenFree(() => navigation.popToTop());
  };
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const toTop = useCallback(() => scroll.current?.scrollTo({ y: 0, animated: false }), []);
  const { panel, review, cancel: cancelReview } = useKeyReview(tools, spaceId, hold, toTop);
  const [sheetElement, sheet, closeSheet] = useSheet(words);
  // Nothing a step started before the latest refusal starts or says (`guard`).
  const setDoing = guard(setDoingNow);
  const setDone = guard(setDoneNow);
  const self = ctx.identity.public.id;
  const failed = keys.error ?? shares.error ?? groups.error;
  const spaceName = shareName(w, tree.data, null);
  useEffect(() => {
    // Back says nothing of a space refused (#1354), as iOS names the tree's space there.
    navigation.setOptions({
      title: w.membersTitle,
      headerBackButtonDisplayMode: refused ? 'minimal' : 'default',
    });
  }, [navigation, w, refused]);

  // Leaving for another screen: what was said here is for this visit only, as the web's dialog closing clears it.
  const go: typeof navigation.push = (...args) => {
    setDone(null);
    navigation.push(...args);
  };
  const act = (next: Doing) => {
    setDone(null);
    setDoing(next);
  };
  const finish = (message: string | null) => {
    setDoing(null);
    setDone(message);
  };
  const here = { tools, spaceId, tree: tree.data, review, sheet, onBusy: hold };

  // Opened for one task, as from the owner work card (#1262): started once
  // the owner check lets owner actions go ahead.
  useEffect(() => {
    if (!start || !owner || !keys.data) return;
    navigation.setParams({ start: undefined });
    setDone(null);
    setDoing(start);
  }, [start, owner, keys.data, navigation]);

  // Each person's effective access in a share, through groups too, once the groups list has it.
  type Share = NonNullable<typeof shares.data>[number];
  const accessIn = (share: Share): { identityId: string; access: Access; waiting: boolean }[] => {
    const state = groups.data;
    if (state?.shares.some((s) => s.shareId === share.shareId)) {
      return library.sharing.shareAccess(state, share.shareId).people.map((p) => ({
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
  const agentName = (agent: { agentId: string; name: string }) => agentLabelOf(tools, agent);

  const body = () => {
    if (doing?.kind === 'add' || doing?.kind === 'transfer') {
      return (
        <AddOwner
          {...here}
          transfer={doing.kind === 'transfer'}
          ownerIds={new Set(owners)}
          onClose={finish}
          onAdded={(person) => setDoing({ kind: 'handed', person })}
        />
      );
    }
    if (doing?.kind === 'handed') {
      const values = { name: named(doing.person.name) };
      return (
        <RemoveOwner
          {...here}
          ownerId={self as IdentityId}
          owners={[...new Set([...owners, doing.person.id])]}
          intro={filled(w.ownerNow, values)}
          cancelLabel={w.stayOwner}
          onClose={finish}
          onLeft={leave}
        />
      );
    }
    if (doing?.kind === 'remove') {
      return (
        <RemoveOwner
          {...here}
          ownerId={doing.ownerId}
          owners={owners}
          retry={doing.retry ?? false}
          onClose={finish}
          onLeft={leave}
        />
      );
    }
    if (doing?.kind === 'renew') {
      return (
        <RenewKeys
          {...here}
          previousOwner={doing.previousOwner}
          ownerIds={new Set(owners)}
          onClose={finish}
        />
      );
    }
    if (doing?.kind === 'rotate') {
      return (
        <RotateKeys {...here} shareId={doing.shareId} ownerIds={new Set(owners)} onClose={finish} />
      );
    }
    if (doing?.kind === 'add-again') {
      const listed = keys.data?.listed.find((o) => o.identity.id === doing.ownerId);
      if (listed) {
        const { ownerId } = doing;
        return (
          <AddAgain
            {...here}
            owner={listed}
            spaceName={spaceName}
            onRemove={() => act({ kind: 'remove', ownerId })}
            onClose={finish}
          />
        );
      }
    }
    if (doing?.kind === 'stop') {
      return (
        <StopSharing
          {...here}
          shareId={doing.shareId}
          rootId={doing.rootId}
          onCancel={() => setDoing(null)}
          onEnded={finish}
        />
      );
    }
    if (doing?.kind === 'everywhere') {
      return (
        <RemoveEverywhere
          {...here}
          identityId={doing.identityId}
          name={person(doing.identityId).name}
          ownerIds={new Set(owners)}
          onClose={finish}
        />
      );
    }
    return (
      <>
        {owner && (
          <View style={styles.buttons}>
            <Button
              testID="members-groups"
              quiet
              label={w.groupsTitle}
              onPress={() => go('Groups', { spaceId })}
            />
          </View>
        )}
        {done && <Status testID="members-done">{done}</Status>}
        {owner && keys.data && (
          <OwnerTasks
            tools={tools}
            keys={keys.data}
            onRetryRemoval={(ownerId) => act({ kind: 'remove', ownerId, retry: true })}
            onRenew={(previousOwner) => act({ kind: 'renew', previousOwner })}
          />
        )}
        {owner && keys.data && (
          <View style={styles.stack}>
            <Heading>{w.owners}</Heading>
            <View style={styles.buttons}>
              <Button
                testID="members-add-owner"
                quiet
                label={w.addCoOwner}
                onPress={() => act({ kind: 'add' })}
              />
              <Button
                testID="members-transfer"
                quiet
                label={w.transfer}
                onPress={() => act({ kind: 'transfer' })}
              />
            </View>
            {owners.map((id) => (
              <PersonRow key={id} words={words} person={person(id)} testID={`owner-${id}`}>
                {(id !== self || owners.length > 1) && (
                  <SmallButton
                    testID={`owner-remove-${id}`}
                    label={id === self ? w.leave : w.removeOwnerButton}
                    onPress={() => act({ kind: 'remove', ownerId: id as IdentityId })}
                  />
                )}
              </PersonRow>
            ))}
          </View>
        )}
        {owner && shares.data && (
          <View style={styles.stack}>
            <Heading>{w.sharedFolders}</Heading>
            {shares.data.length === 0 && (
              <>
                <Line muted>{w.nothingShared}</Line>
                {/* Not a space whose own name failed its checks: nothing can be shared under it. */}
                {tree.data?.space?.metadata && (
                  <View style={styles.buttons}>
                    <Button
                      testID="members-share-space"
                      quiet
                      label={w.shareSpace}
                      onPress={() =>
                        go('Share', {
                          spaceId,
                          rootId: null,
                          title: shareTitle(words, spaceName),
                        })
                      }
                    />
                  </View>
                )}
              </>
            )}
            {shares.data.map((share) => {
              const label = shareName(w, tree.data, share.rootId);
              const people = accessIn(share);
              const held = groups.data?.groups.flatMap((group) => {
                const access = group.shares.find((s) => s.shareId === share.shareId);
                return access ? [{ group, access }] : [];
              });
              return (
                <View
                  key={share.shareId}
                  style={styles.note}
                  testID={`members-share-${share.shareId}`}
                >
                  <View style={styles.row}>
                    <View style={styles.rowText}>
                      <Text style={styles.name} numberOfLines={2}>
                        {`${named(label)}${share.rootId === null ? ` ${w.wholeSpace}` : ''}`}
                      </Text>
                    </View>
                    <View style={styles.controls}>
                      <SmallButton
                        testID={`members-manage-${share.shareId}`}
                        label={w.manage}
                        onPress={() =>
                          go('Share', {
                            spaceId,
                            rootId: share.rootId as FolderId | null,
                            title: shareTitle(words, label),
                          })
                        }
                      />
                      <SmallButton
                        testID={`members-more-${share.shareId}`}
                        label="…"
                        accessibilityLabel={filled(w.moreFor, { name: named(label) })}
                        onPress={() =>
                          sheet(named(label), [
                            {
                              id: 'stop',
                              label: share.rootId === null ? w.stopSpace : w.stop,
                              destructive: true,
                              run: () =>
                                act({
                                  kind: 'stop',
                                  shareId: share.shareId,
                                  rootId: share.rootId as FolderId | null,
                                }),
                            },
                          ])
                        }
                      />
                    </View>
                  </View>
                  {held?.map(({ group, access }) => (
                    <View key={group.groupId} style={styles.buttons}>
                      <Text style={[styles.line, { flex: 1 }]} numberOfLines={1}>
                        {`${named(groupName(w, group))} ${w.groupMark}`}
                      </Text>
                      <Text style={styles.muted}>{accessLabel(w, accessOf(access))}</Text>
                    </View>
                  ))}
                  {people.map(({ identityId, access, waiting }) => (
                    <View key={identityId} style={styles.buttons}>
                      <Text style={[styles.line, { flex: 1 }]} numberOfLines={1}>
                        {`${named(person(identityId).name)}${waiting ? ` ${w.waitingForKeys}` : ''}`}
                      </Text>
                      <Text style={styles.muted}>{accessLabel(w, access)}</Text>
                    </View>
                  ))}
                  {people.length === 0 && share.agents.length === 0 && !held?.length && (
                    <Line muted>{w.onlyOwners}</Line>
                  )}
                  {share.agents.map((agent) => {
                    const who = person(agent.personId);
                    return (
                      <View key={agent.agentId} style={styles.buttons}>
                        <Text style={[styles.line, { flex: 1 }]} numberOfLines={2}>
                          {`🤖 ${isolated(agentName(agent))} ${
                            who.self ? w.viaYou : filled(w.viaPerson, { name: named(who.name) })
                          }`}
                        </Text>
                        <Text style={styles.muted}>{accessLabel(w, accessOf(agent))}</Text>
                      </View>
                    );
                  })}
                  {share.formerAgents.length > 0 && (
                    <View style={styles.buttons}>
                      <Text style={[styles.muted, { flex: 1 }]}>
                        {share.formerAgents.length === 1
                          ? w.formerAgentOne
                          : filled(w.formerAgentsMany, {
                              count: String(share.formerAgents.length),
                            })}
                      </Text>
                      <SmallButton
                        testID={`members-rotate-${share.shareId}`}
                        label={words.ownerWork.rotateKeys}
                        onPress={() => act({ kind: 'rotate', shareId: share.shareId })}
                      />
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        )}
        {owner && memberIds.length > 0 && (
          <View style={styles.stack}>
            <Heading>{w.people}</Heading>
            {[...new Set(memberIds)].map((id) => (
              <PersonRow key={id} words={words} person={person(id)} testID={`member-${id}`}>
                <SmallButton
                  testID={`member-everywhere-${id}`}
                  label={w.removeFromEveryShort}
                  onPress={() => act({ kind: 'everywhere', identityId: id as IdentityId })}
                />
              </PersonRow>
            ))}
          </View>
        )}
      </>
    );
  };

  return (
    <OwnerRefusals value={onRefusal}>
      {sheetElement}
      <ToTop value={toTop}>
        <ScrollView
          ref={scroll}
          testID="members"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.screen}
          keyboardShouldPersistTaps="handled"
        >
          {/* Not over a space refused: what the phone kept of it isn't shown. */}
          {!refused && <OfflineNote />}
          {refused && <SpaceRefused tools={tools} />}
          {!refused && panel}
          {/* Kept under the key-change warning, so what was being done survives it. */}
          {!refused && (
            <View style={[styles.stack, panel !== null && { display: 'none' }]}>
              <Line muted>{filled(w.membersAbout, { name: named(spaceName) })}</Line>
              {/* The space's tree, which says who owns it: loading, or why it didn't, as when opened from Waiting for you. */}
              {!tree.data && !tree.error && <Working label={w.loading} />}
              {!tree.data && tree.error && (
                <>
                  <Problem>{sharingMessage(w, tree.error, library.sharing)}</Problem>
                  <View style={styles.buttons}>
                    <Button
                      testID="members-again"
                      label={words.ownerWork.tryAgain}
                      busy={tree.isFetching}
                      onPress={() => void tree.refetch()}
                    />
                  </View>
                </>
              )}
              {unconfirmed ? (
                <OwnerUnconfirmed tools={tools} spaceId={spaceId} />
              ) : (
                <>
                  {standing === null && tree.data && <Line muted>{w.ownersOnly}</Line>}
                  {standing === 'unconfirmed' && (
                    <ConfirmFirst
                      tools={tools}
                      spaceId={spaceId}
                      tree={tree.data}
                      note={w.confirmFirst}
                    />
                  )}
                  {owner && failed && (
                    <>
                      <Problem>{sharingMessage(w, failed, library.sharing)}</Problem>
                      <View style={styles.buttons}>
                        <Button
                          testID="members-lists-again"
                          label={words.ownerWork.tryAgain}
                          busy={keys.isFetching || shares.isFetching || groups.isFetching}
                          onPress={() => {
                            for (const read of [keys, shares, groups]) {
                              if (read.error) void read.refetch();
                            }
                          }}
                        />
                      </View>
                    </>
                  )}
                  {!owner && standing !== null && standing !== 'unconfirmed' && online && (
                    <Working label={w.loading} />
                  )}
                  {owner && body()}
                </>
              )}
            </View>
          )}
        </ScrollView>
      </ToTop>
    </OwnerRefusals>
  );
}

/** What the owner's parts of the screen take. */
type Here = {
  tools: PagesTools;
  spaceId: SpaceId;
  tree: Parameters<typeof shareName>[1];
  review: (person: Person) => Promise<KeyOutcome>;
  sheet: ReturnType<typeof useSheet>[1];
  onBusy: (busy: boolean) => void;
};

/**
 * Add a co-owner, or hand the space over: add them, then leave, as the
 * web's `AddOwner`. Leaving is a removal like any other, so the owner sees
 * who keeps each share before it is sent; if they stop there, the new
 * owner stays added.
 */
function AddOwner({
  transfer,
  ownerIds,
  onClose,
  onAdded,
  ...here
}: Here & {
  transfer: boolean;
  ownerIds: ReadonlySet<string>;
  onClose: (message: string | null) => void;
  /** For a transfer: they are an owner now, and leaving is next. */
  onAdded: (person: Person) => void;
}) {
  const styles = useStyles();
  const { tools, spaceId, review, sheet, onBusy } = here;
  const { words, ctx, library } = tools;
  const w = words.sharing;
  const queries = useQueryClient();
  const [found, setFound] = useState<Found | null>(null);
  const [records, setRecords] = useState<number | null>(null);
  const { busy, error, run } = useAction(tools);
  useHolding(onBusy, busy);
  if (!found) {
    return (
      <View style={styles.stack} testID="add-owner">
        <Heading>{transfer ? w.titleTransfer : w.titleAddOwner}</Heading>
        <Line muted>{w.aboutAddOwner}</Line>
        <PersonFinder
          tools={tools}
          sheet={sheet}
          withAccess={false}
          submitLabel={w.next}
          review={review}
          exclude={(person) =>
            ownerIds.has(person.id) ? filled(w.ownerAlready, { name: named(person.name) }) : null
          }
          onFound={setFound}
        />
        <View style={styles.buttons}>
          <Button testID="add-owner-cancel" quiet label={w.cancel} onPress={() => onClose(null)} />
        </View>
      </View>
    );
  }
  const { person } = found;
  const values = { name: named(person.name), email: named(person.email ?? '') };
  const go = () =>
    run(async () => {
      setRecords(0);
      try {
        await library.sharing.addCoOwner(ctx, {
          spaceId,
          person: person.entry,
          onProgress: ({ records: done }) => setRecords(done),
        });
      } finally {
        setRecords(null);
      }
      await refreshAccess(queries, tools, spaceId);
      if (transfer) onAdded(person);
      else onClose(null);
    });
  return (
    <View style={styles.stack} testID="add-owner-confirm">
      <Heading>{transfer ? w.titleTransfer : w.titleAddOwner}</Heading>
      <View style={styles.buttons}>
        <Line>
          {filled(
            transfer ? (person.email ? w.handEmail : w.hand) : person.email ? w.makeEmail : w.make,
            values,
          )}
        </Line>
        {/* Someone this app hasn't seen, as the web's dialog marks them (section 8.3). */}
        {person.status === 'new' && <NewMark words={words} />}
      </View>
      <Note>
        {[
          filled(w.everyKey, values),
          w.canShareOwner,
          w.confirmFirstTime,
          ...(transfer ? [filled(w.thenLeave, values)] : []),
        ]
          .map((line) => `• ${line}`)
          .join('\n')}
      </Note>
      {records !== null && <Status>{filled(w.sealingProgress, { count: String(records) })}</Status>}
      {error && <Problem>{error}</Problem>}
      <View style={styles.buttons}>
        <Button
          testID="add-owner-go"
          busy={busy}
          label={transfer ? w.addThenLeave : w.makeOwner}
          onPress={() => void go()}
        />
        <Button
          testID="add-owner-back"
          quiet
          disabled={busy}
          label={w.back}
          onPress={() => setFound(null)}
        />
      </View>
    </View>
  );
}

/**
 * Remove an owner, this person included (Leave), as the web's
 * `RemoveOwner`: every shared folder gets new keys without them, shown
 * first with who keeps each. Members only a rotated owner's earlier key
 * gave access are kept where the owner ticks them (section 4.6).
 */
function RemoveOwner({
  ownerId,
  owners,
  intro,
  cancelLabel,
  retry = false,
  onClose,
  onLeft,
  ...here
}: Here & {
  ownerId: IdentityId;
  owners: readonly string[];
  /** An earlier try didn't go through: this finishes it, as the web's dialog titles it. */
  retry?: boolean;
  intro?: string;
  cancelLabel?: string;
  onClose: (message: string | null) => void;
  onLeft: () => void;
}) {
  const styles = useStyles();
  const { tools, spaceId, tree, review, onBusy } = here;
  const { words, ctx, library } = tools;
  const w = words.sharing;
  const lib = library.sharing;
  const queries = useQueryClient();
  const person = usePeople(tools, [ownerId]);
  const leaving = ownerId === ctx.identity.public.id;
  const who = person(ownerId);
  const { ticks, onTick, chosen } = useTicks(tools);
  // However it ended, as a removal that stopped halfway: the owner work is
  // worked out again, as the web's when its dialog closes.
  useEffect(() => () => void ownerWorkChanged(queries), [queries]);
  return (
    <View style={styles.stack}>
      {retry && <Heading>{words.ownerWork.finishRemovingTitle}</Heading>}
      {/* What the web's dialog says under its title, rotations or none. */}
      <Line muted>{leaving ? w.aboutLeave : w.aboutRemove}</Line>
      <RotationConfirm
        tools={tools}
        title={
          leaving
            ? intro
              ? w.leaveQuestion
              : w.whoKeeps
            : filled(w.removeOwnerQuestion, { name: named(who.name) })
        }
        intro={
          intro ?? (leaving ? w.leaveIntro : filled(w.removeOwnerIntro, { name: named(who.name) }))
        }
        confirmLabel={leaving ? w.leave : w.removeOwner}
        {...(cancelLabel ? { cancelLabel } : {})}
        none={w.removeOwnerNone}
        confirmNone
        make={() => lib.planOwnerRemoval(ctx, { spaceId, ownerId })}
        plansOf={(removal) =>
          removal.rotations.map(({ plan }) => ({
            label: shareNameById(w, tree, plan.shareId),
            plan,
          }))
        }
        apply={async (confirmed) => {
          const tick = chosen(confirmed.rotations);
          // Worked out again first, so a share that changed since stops here,
          // before the removal's contacts write.
          const rotations = await lib.withTicks(
            confirmed.rotations,
            tick,
            async (again) =>
              (await lib.planOwnerRemoval(ctx, { spaceId, ownerId, tick: again })).rotations,
            { always: true },
          );
          await lib.applyOwnerRemoval(ctx, { ...confirmed, rotations: [...rotations], tick });
        }}
        ticks={ticks}
        onTick={onTick}
        ownerIds={new Set(owners.filter((id) => id !== ownerId))}
        review={review}
        onCancel={() => onClose(null)}
        onDone={async () => {
          await refreshAccess(queries, tools, spaceId);
          if (leaving) onLeft();
          else onClose(null);
        }}
        onBusy={onBusy}
      />
    </View>
  );
}

/**
 * "Remove from every folder in this space", as the web's
 * `RemoveEverywhereDialog`: one request, with a rotation of each share
 * they hold keys in, that also takes them out of its groups.
 */
function RemoveEverywhere({
  identityId,
  name,
  ownerIds,
  onClose,
  ...here
}: Here & {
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
  return (
    <View style={styles.stack}>
      <Heading>{filled(w.removeEverywhereTitle, { name: named(name) })}</Heading>
      <Line muted>{w.removeEverywhereAbout}</Line>
      <RotationConfirm
        tools={tools}
        title={w.whoKeeps}
        confirmLabel={w.removeEverywhere}
        none={filled(w.notInAnyShare, { name: named(name) })}
        // Someone only in groups, holding no keys, still leaves them.
        confirmNone
        make={() => library.sharing.planRemovalEverywhere(ctx, { spaceId, identityId })}
        plansOf={({ rotations }) =>
          rotations.map(({ plan }) => ({ label: shareNameById(w, tree, plan.shareId), plan }))
        }
        apply={(change) => library.sharing.applyGroupChange(ctx, change)}
        ownerIds={ownerIds}
        review={review}
        onCancel={() => onClose(null)}
        onDone={async () => {
          await refreshAccess(queries, tools, spaceId);
          onClose(null);
        }}
        onBusy={onBusy}
      />
    </View>
  );
}
