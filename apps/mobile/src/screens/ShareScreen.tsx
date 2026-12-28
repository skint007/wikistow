import { Ionicons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@wikistow/client/api';
import type {
  endingOperations,
  groupOperations,
  IdentityId,
  Person,
  sharingOperations,
} from '@wikistow/client';
import {
  accessChange,
  accessOf,
  grantOf,
  liveShares,
  peopleIn,
  shareCovering,
  shareTarget,
  type Access,
} from '@wikistow/client/sharing-model';
import type { FolderId, GroupId, ShareId, SpaceId } from '@wikistow/contracts';
import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { useHeaderHeight } from '@react-navigation/elements';
import { isolated, shown as shownName, type Tree } from '../pages';
import {
  accessLabel,
  endingMessage,
  endingSummary,
  groupName,
  named,
  previewRows,
  shareName,
  shareNameById,
  sharingMessage,
  sourcesText,
  unreadableIn,
} from '../sharing';
import { useColors } from '../theme';
import { filled, type Words } from '../words';
import { showFollow } from './FollowNotice';
import { GiveTo } from './GiveAccess';
import { ConfirmFirst } from './OwnerConfirm';
import { Button, Problem } from './parts';
import { OfflineNote, treeOptions, type PagesParams, type PagesTools } from './PagesTab';
import { checkedNow } from '../trust-checked';
import { useTrustNow } from './trust-now';
import {
  AccessChoice,
  ChangeReview,
  GrantConfirm,
  groupChoice,
  Heading,
  Line,
  needsKeyReview,
  Note,
  notListed,
  NewMark,
  PersonFinder,
  PersonRow,
  refreshAccess,
  RotationConfirm,
  SmallButton,
  Status,
  useStyles,
  ToTop,
  describer,
  useAction,
  useGroups,
  useHolding,
  useHoldOpen,
  useKeyReview,
  useLive,
  useOwnerStanding,
  usePeople,
  useShares,
  useSharingQuery,
  useSheet,
  useSignedOutOn,
  useSpaceKeys,
  Working,
  type Choice,
  type Found,
  type KeyOutcome,
} from './sharing-parts';

type Props = NativeStackScreenProps<PagesParams, 'Share'> & { tools: PagesTools };
type ListedShare = Awaited<ReturnType<typeof sharingOperations.listShares>>[number];
type GroupChange = groupOperations.GroupChange;
type PersonAccess = groupOperations.PersonAccess;
type Sheet = (title: string, choices: Choice[]) => void;

/** What the screen's own parts take: the tab's tools and the space's tree, as loaded. */
type Here = {
  tools: PagesTools;
  spaceId: SpaceId;
  tree: Tree | undefined;
  review: (person: Person) => Promise<KeyOutcome>;
  sheet: Sheet;
  /** Hears while work runs that the screen is held open for. */
  onBusy: (busy: boolean) => void;
};

/**
 * Share… for a folder, or the whole space for a null root (#1260), as the
 * web's Share dialog (`share-dialog.tsx`): share it the first time, or see
 * and change who has access. Opened from the page's bar and the tree's own
 * screen, by owners only, whose standing the check confirmed. A folder
 * inside a share, or holding one, points to that share instead: shares
 * don't nest, so that one stops being shared first. It needs the server.
 */
export function ShareScreen({ route, navigation, tools }: Props) {
  const styles = useStyles();
  const { words } = tools;
  const w = words.sharing;
  const { spaceId, rootId } = route.params;
  const tree = useQuery(treeOptions(tools, spaceId));
  useSignedOutOn(tools, tree.error);
  const online = useLive(tools);
  const standing = useOwnerStanding(tools, spaceId, tree.data);
  const owner = standing === 'owner';
  const shares = useShares(tools, spaceId, owner);
  const keys = useSpaceKeys(tools, spaceId, owner);
  // The folder shown: a folder inside a share switches to that share.
  const [shown, setShown] = useState<FolderId | null>(rootId);
  // What stopping sharing did. Opened from the folder above, the screen goes
  // back to it, which can be shared now; opened on the share, it says only that.
  const [ended, setEnded] = useState<{ message: string; alone: boolean; shareId: ShareId } | null>(
    null,
  );
  // Held open while a share, rotation, ending, grant or key decision is sent.
  const onBusy = useHoldOpen();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const toTop = useCallback(() => scroll.current?.scrollTo({ y: 0, animated: false }), []);
  const { panel, review } = useKeyReview(tools, spaceId, onBusy, toTop);
  const [sheetElement, sheet] = useSheet(words);
  const name = shareName(w, tree.data, shown);
  useEffect(() => {
    navigation.setOptions({ title: shareTitle(words, name) });
  }, [navigation, words, name]);

  const failed = tree.error ?? shares.error ?? keys.error;
  const owners = keys.data?.listed.map((o) => o.identity.id) ?? [];
  const live = shares.data && tree.data ? liveShares(shares.data, tree.data.folders) : undefined;
  const target =
    tree.data && live ? shareTarget({ shares: live, folders: tree.data.folders }, shown) : null;
  const here: Here = { tools, spaceId, tree: tree.data, review, sheet, onBusy };

  const body = () => {
    if (standing === null && tree.data) return <Line muted>{w.ownersOnly}</Line>;
    // The question itself, or a check that failed said as it failed (#1262).
    if (standing === 'unconfirmed') {
      return (
        <ConfirmFirst tools={tools} spaceId={spaceId} tree={tree.data} note={w.confirmFirst} />
      );
    }
    // Still being checked, as with no answer from the server: nothing to change yet.
    if (!owner) return online ? <Working label={w.loading} /> : null;
    if (failed && owner) {
      return <Problem>{sharingMessage(w, failed, tools.library.sharing)}</Problem>;
    }
    if (!target || !keys.data) return online ? <Working label={w.loading} /> : null;
    switch (target.kind) {
      case 'new':
        return <FirstShare {...here} rootId={shown} ownerIds={new Set(owners)} />;
      case 'shared':
        return (
          <AccessPanel
            {...here}
            share={target.share}
            owners={owners}
            onEnded={(message) => {
              setEnded({ message, alone: shown === rootId, shareId: target.share.shareId });
              setShown(rootId);
            }}
          />
        );
      case 'inside':
      case 'holds': {
        const other = named(shareName(w, tree.data, target.share.rootId));
        const held =
          target.kind === 'holds' && tree.data && live
            ? live.filter(
                (share) =>
                  shown === null ||
                  shareTarget({ shares: [share], folders: tree.data.folders }, shown).kind ===
                    'holds',
              ).length
            : 0;
        const values = { name: named(name), other, count: String(held) };
        const why =
          target.kind === 'inside'
            ? filled(target.share.rootId === null ? w.insideSpace : w.insideFolder, values)
            : filled(held > 1 ? w.holdsMany : w.holdsOne, values);
        const noNest =
          target.kind === 'inside'
            ? w.noNestInside
            : held > 1
              ? shown === null
                ? w.noNestSpaceMany
                : w.noNestFolderMany
              : shown === null
                ? w.noNestSpaceOne
                : w.noNestFolderOne;
        return (
          <View style={styles.stack}>
            <Line>{`${why} ${noNest}`}</Line>
            <View style={styles.buttons}>
              <Button
                testID="share-open-its"
                quiet
                label={w.openIts}
                onPress={() => setShown(target.share.rootId as FolderId | null)}
              />
            </View>
          </View>
        );
      }
    }
  };

  const headerHeight = useHeaderHeight();
  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={headerHeight}
    >
      {sheetElement}
      <ToTop value={toTop}>
        <ScrollView
          ref={scroll}
          testID="share"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.screen}
          keyboardShouldPersistTaps="handled"
        >
          <OfflineNote />
          {panel}
          {/* Kept under the key-change warning, so what was being done survives it. */}
          <View style={[styles.stack, panel !== null && { display: 'none' }]}>
            {/* The whole name, wrapping, which a header may cut short, as the web's title shows it. */}
            <Heading>{shareTitle(words, name)}</Heading>
            <Line muted>{shown === null ? w.aboutSpace : w.aboutFolder}</Line>
            {ended && (ended.alone || target?.kind !== 'shared') && (
              <Status testID="share-ended">{ended.message}</Status>
            )}
            {/* Until the list drops the ended share, the folder still looks held by it. */}
            {!ended?.alone &&
              !(ended && live?.some((share) => share.shareId === ended.shareId)) &&
              body()}
          </View>
        </ScrollView>
      </ToTop>
    </KeyboardAvoidingView>
  );
}

/** Who the first share is with: a person, or one of the space's groups. */
type Chosen =
  | { kind: 'person'; found: Found }
  | { kind: 'group'; group: groupOperations.Group; access: Access };

/**
 * The first share of a folder or space (protocol sections 6.7 and 7.3), as
 * the web's `FirstShare`: find a person or pick a group, look over
 * everything that will be shared with them, then share.
 */
function FirstShare({
  rootId,
  ownerIds,
  ...here
}: Here & { rootId: FolderId | null; ownerIds: ReadonlySet<string> }) {
  const { tools, spaceId, review, sheet } = here;
  const w = tools.words.sharing;
  const groups = useGroups(tools, spaceId, true);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  if (!chosen) {
    return (
      <PersonFinder
        tools={tools}
        sheet={sheet}
        submitLabel={w.next}
        review={review}
        groups={
          groups.data?.groups
            .filter((g) => g.name)
            .map((g) => groupChoice(w, g, peopleIn(g).length)) ?? []
        }
        onGroup={(groupId, access) => {
          const group = groups.data?.groups.find((g) => g.groupId === groupId);
          if (group) setChosen({ kind: 'group', group, access });
        }}
        exclude={(person) =>
          ownerIds.has(person.id) ? filled(w.ownsAlready, { name: named(person.name) }) : null
        }
        onFound={(found) => setChosen({ kind: 'person', found })}
      />
    );
  }
  return <ConfirmShare {...here} rootId={rootId} chosen={chosen} onBack={() => setChosen(null)} />;
}

/** A group's people as the preview lists them, each marked if they would wait for keys. */
function GroupPeople({ tools, spaceId, group }: Here & { group: groupOperations.Group }) {
  const styles = useStyles();
  const { words } = tools;
  // Loaded again as it shows, since sharing seals to the group's people as they are then:
  // afresh with `useSharingQuery`, and only online.
  const groups = useGroups(tools, spaceId, true);
  const describe = describer(tools);
  // Each as the refreshed group lists them, at the key it lists them with.
  const members = peopleIn(groups.data?.groups.find((g) => g.groupId === group.groupId) ?? group);
  if (members.length === 0) return <Line muted>{words.sharing.emptyGroup}</Line>;
  return (
    <View>
      {members.map((member) => {
        const who = describe(member.identity.id, member);
        const waits = needsKeyReview(who);
        return (
          <PersonRow
            key={who.id}
            words={words}
            person={who}
            detail={
              waits ? <Text style={styles.destructive}>{words.sharing.waitsKey}</Text> : undefined
            }
          />
        );
      })}
    </View>
  );
}

function ConfirmShare({
  rootId,
  chosen,
  onBack,
  ...here
}: Here & { rootId: FolderId | null; chosen: Chosen; onBack: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { tools, spaceId, onBusy } = here;
  const { words, ctx, library } = tools;
  const w = words.sharing;
  const queries = useQueryClient();
  const { busy, error, run } = useAction(tools);
  useHolding(onBusy, busy);
  const [records, setRecords] = useState<number | null>(null);
  const online = useLive(tools);
  // Looked over afresh every time: it is what the owner confirms. Again as
  // whom the phone trusts narrows, as it names pages by their titles: none
  // read before shows, nor is confirmed, meanwhile or if it fails (#1479).
  const trustNow = useTrustNow(ctx);
  const preview = useSharingQuery(tools, {
    queryKey: ['sharing', 'share-preview', spaceId, rootId, trustNow],
    queryFn: () =>
      checkedNow(
        () => ctx.trust,
        () => library.sharing.previewShare(ctx, { spaceId, rootId }),
      ),
    staleTime: 0,
    gcTime: 0,
    enabled: online,
  });
  const access = chosen.kind === 'person' ? chosen.found.access : chosen.access;
  const whom = chosen.kind === 'person' ? chosen.found.person.name : groupName(w, chosen.group);
  const unreadable = preview.data ? unreadableIn(preview.data) : 0;
  const rows = preview.data ? previewRows(preview.data, words.pages.untitled) : [];

  const share = (shown: sharingOperations.SharePreview) =>
    run(async () => {
      setRecords(0);
      const grant = grantOf(access);
      try {
        await library.sharing.shareFolder(ctx, {
          preview: shown,
          people: chosen.kind === 'person' ? [{ person: chosen.found.person.entry, ...grant }] : [],
          groups: chosen.kind === 'group' ? [{ groupId: chosen.group.groupId, ...grant }] : [],
          onProgress: ({ records: done }) => setRecords(done),
        });
      } finally {
        setRecords(null);
      }
      await refreshAccess(queries, tools, spaceId);
    });

  const person = chosen.kind === 'person' ? chosen.found.person : null;
  return (
    <View style={styles.stack} testID="share-confirm">
      {person ? (
        <>
          <View style={styles.buttons}>
            <Line>
              {filled(person.email ? w.withPersonEmail : w.withPerson, {
                name: named(person.name),
                email: named(person.email ?? ''),
                access: accessLabel(w, access),
              })}
            </Line>
            {person.status === 'new' && <NewMark words={words} />}
          </View>
          <Note>
            {filled(access === 'reader' ? w.historyReader : w.historyEditor, {
              name: named(person.name),
            })}
          </Note>
        </>
      ) : (
        chosen.kind === 'group' && (
          <>
            <Line>
              {filled(w.withGroup, {
                name: named(groupName(w, chosen.group)),
                access: accessLabel(w, access),
              })}
            </Line>
            <Heading>{w.whoGets}</Heading>
            <GroupPeople {...here} group={chosen.group} />
            <Note>{w.groupsHistory}</Note>
          </>
        )
      )}
      <Heading>{w.what}</Heading>
      {preview.error && <Problem>{sharingMessage(w, preview.error, library.sharing)}</Problem>}
      {preview.data ? (
        <View style={styles.note} testID="share-preview">
          {rows.length === 0 && <Line muted>{w.nothingYet}</Line>}
          {rows.map((row) => (
            <View
              key={row.key}
              // Deep folders stay readable: past six levels the indent stops growing.
              style={[
                styles.buttons,
                {
                  paddingLeft: Math.min(row.depth, 6) * 16,
                  flexWrap: 'nowrap',
                  alignItems: 'flex-start',
                },
              ]}
            >
              <Ionicons
                name={row.kind === 'folder' ? 'folder-outline' : 'document-text-outline'}
                size={16}
                color={colors.muted}
              />
              <Text
                style={
                  row.name === null
                    ? [styles.line, styles.destructive, styles.bold, styles.shrink]
                    : [styles.line, styles.shrink]
                }
              >
                {row.name === null
                  ? row.kind === 'folder'
                    ? w.unreadableFolder
                    : w.unreadablePage
                  : shownName(row.name)}
              </Text>
            </View>
          ))}
        </View>
      ) : (
        !preview.error && <Working label={w.listing} />
      )}
      {unreadable > 0 && (
        <Problem>
          {unreadable === 1
            ? w.unreadableOne
            : filled(w.unreadableMany, { count: String(unreadable) })}
        </Problem>
      )}
      <Line muted>{filled(w.checkList, { name: named(whom) })}</Line>
      {records !== null && <Status>{filled(w.sharingProgress, { count: String(records) })}</Status>}
      {error && <Problem>{error}</Problem>}
      <View style={styles.buttons}>
        <Button
          testID="share-go"
          label={w.share}
          busy={busy}
          disabled={!preview.data || unreadable > 0}
          onPress={() => preview.data && void share(preview.data)}
        />
        <Button testID="share-back" quiet disabled={busy} label={w.back} onPress={onBack} />
      </View>
    </View>
  );
}

/** A change that needs the owner's confirmation before anything is sealed or rotated. */
type Pending =
  | { kind: 'stop' }
  /** Give someone waiting their keys, or a rotation for someone who replaced theirs (#1262). */
  | { kind: 'give-access'; person: Person; replaced: boolean }
  | { kind: 'add'; found: Found }
  | { kind: 'promote'; identityId: IdentityId; person: Person; access: Access }
  | {
      kind: 'rotation';
      title: string;
      confirmLabel: string;
      none: string;
      make: () => Promise<{ label: string; planned: sharingOperations.PlannedRotation }[]>;
    }
  | {
      /** A group change that takes access away: rotations, maybe none. */
      kind: 'take';
      title: string;
      confirmLabel: string;
      none: string;
      make: () => Promise<GroupChange>;
      showing: (change: GroupChange) => { shareIds: ShareId[]; personIds: string[] };
      done: (change: GroupChange) => string;
    }
  | {
      /** A group change that gives access: envelopes, or people who wait. */
      kind: 'give';
      title: string;
      confirmLabel: string;
      make: () => Promise<GroupChange>;
      showing: (change: GroupChange) => { shareIds: ShareId[]; personIds: string[] };
      done: string;
    };

/**
 * Who has access to a share, and the owner's changes to it (protocol
 * sections 7.3 to 7.5, 7.8 and 7.9), as the web's `AccessPanel`: the
 * owners, never a choice; the space's groups that have it, with their
 * access; and each person's effective access with where it comes from. A
 * person's access changes only their direct grant. Add someone gives a
 * person a direct grant, or shares with a group. Stop sharing ends the
 * share (section 6.9), and `onEnded` hears what to say then.
 */
function AccessPanel({
  share,
  owners,
  onEnded,
  ...here
}: Here & { share: ListedShare; owners: readonly string[]; onEnded: (message: string) => void }) {
  const styles = useStyles();
  const { tools, spaceId, tree, review, sheet, onBusy } = here;
  const { words, ctx, library } = tools;
  const w = words.sharing;
  const lib = library.sharing;
  const queries = useQueryClient();
  const groups = useGroups(tools, spaceId, true);
  const state = groups.data;
  const { shareId } = share;
  // Null until the groups list holds this share, as just after it is made.
  const access =
    state && state.shares.some((s) => s.shareId === shareId)
      ? lib.shareAccess(state, shareId)
      : null;
  const ownerIds = new Set(owners);
  const person = usePeople(tools, [
    ...owners,
    ...share.members.map((m) => m.identityId),
    ...(access?.people.map((p) => p.identityId) ?? []),
    ...[...share.agents, ...share.formerAgents].map((a) => a.personId),
  ]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // The group change the owner confirmed last, for saying what it did.
  const sent = useRef<GroupChange | null>(null);
  const { busy, error, setError, run } = useAction(tools);
  useHolding(onBusy, busy);
  const label = shareName(w, tree, share.rootId);
  const folder = named(label);

  const finish = async (message: string) => {
    await refreshAccess(queries, tools, spaceId);
    setPending(null);
    setDone(message);
  };

  // Show a change to confirm; nothing is sealed or rotated until the owner does.
  const ask = (next: Pending) => {
    setDone(null);
    setError(null);
    setPending(next);
  };

  // A rotation of this share alone.
  const rotateHere = (
    title: string,
    confirmLabel: string,
    args: { leaveOut?: IdentityId[]; demote?: IdentityId[] },
  ) =>
    ask({
      kind: 'rotation',
      title,
      confirmLabel,
      none: w.rotateNone,
      make: async () => [
        { label, planned: await lib.planShareRotation(ctx, { spaceId, shareId, ...args }) },
      ],
    });

  const rotatedOrNot = (change: GroupChange) =>
    change.rotations.length > 0 ? w.doneNewKeys : w.doneNoKeys;

  // Drop someone's direct grant: what they keep through groups stays.
  const removeHere = (p: PersonAccess) => {
    const { name } = person(p.identityId);
    const keeps = p.sources.some((s) => s.kind === 'group');
    ask({
      kind: 'take',
      title: filled(keeps ? w.removeDirectQuestion : w.removeQuestion, {
        name: named(name),
        folder,
      }),
      confirmLabel: w.remove,
      none: filled(w.groupsKeep, { name: named(name) }),
      make: () => lib.planRemoveDirectGrant(ctx, { spaceId, shareId, identityId: p.identityId }),
      showing: () => ({ shareIds: keeps ? [shareId] : [], personIds: [p.identityId] }),
      done: rotatedOrNot,
    });
  };

  const removeEverywhereFor = (identityId: IdentityId) => {
    const { name } = person(identityId);
    ask({
      kind: 'take',
      title: filled(w.removeEverywhereQuestion, { name: named(name) }),
      confirmLabel: w.removeEverywhere,
      none: filled(w.notInAnyShare, { name: named(name) }),
      make: () => lib.planRemovalEverywhere(ctx, { spaceId, identityId }),
      showing: () => ({ shareIds: [], personIds: [] }),
      done: () => filled(w.noAccessNow, { name: named(name) }),
    });
  };

  // A person's access changes only their direct grant (section 7.9).
  const changeDirect = (p: PersonAccess, direct: Access, to: Access) => {
    const who = person(p.identityId);
    const viaGroups = lib.highestAccess(p.sources.filter((s) => s.kind === 'group'));
    const after = lib.highestAccess([grantOf(to), viaGroups]) ?? grantOf(to);
    const holdsDrafts = p.holds?.role === 'editor';
    const grant = (message: string) =>
      run(async () => {
        if (!who.entry) throw notListed();
        await lib.addMember(ctx, { spaceId, shareId, person: who.entry, ...grantOf(to) });
        await finish(message);
      });
    const change = accessChange(direct, to);
    const values = { name: named(who.name) };
    switch (change.kind) {
      case 'none':
        return;
      case 'publish':
        return run(async () => {
          await lib.setPublishRights(ctx, {
            spaceId,
            shareId,
            identityId: p.identityId,
            canPublish: change.canPublish,
          });
          await finish(
            filled(
              after.canPublish
                ? change.canPublish
                  ? w.canPublish
                  : w.stillPublishes
                : w.cannotPublish,
              values,
            ),
          );
        });
      case 'promote':
        // Draft keys they already hold through a group reveal nothing new.
        if (holdsDrafts) return grant(filled(w.editorDirect, values));
        return ask({ kind: 'promote', identityId: p.identityId, person: who, access: to });
      case 'demote':
        // A group keeps them an editor: no keys change.
        if (after.role === 'editor' || !holdsDrafts) {
          return grant(
            after.role === 'editor'
              ? filled(w.readerDirectKeeps, { ...values, access: accessLabel(w, accessOf(after)) })
              : filled(w.readerNow, values),
          );
        }
        return rotateHere(filled(w.makeReaderQuestion, { ...values, folder }), w.makeReader, {
          demote: [p.identityId],
        });
    }
  };

  // The group's people as the plan found them, which may be newer than this list.
  const membersOf = (change: GroupChange, groupId: GroupId) => {
    const group = change.after.groups.find((g) => g.groupId === groupId);
    return group ? peopleIn(group).map((m) => m.identity.id) : [];
  };

  const shareWithGroup = (groupId: GroupId, to: Access) => {
    const group = state?.groups.find((g) => g.groupId === groupId);
    if (!group) return;
    const name = named(groupName(w, group));
    ask({
      kind: 'give',
      title: filled(w.shareWithGroupQuestion, { folder, name, access: accessLabel(w, to) }),
      confirmLabel: w.share,
      make: () => lib.planShareGroup(ctx, { spaceId, shareId, groupId, access: grantOf(to) }),
      showing: (change) => ({ shareIds: [shareId], personIds: membersOf(change, groupId) }),
      done: filled(w.hasAccessNow, { name }),
    });
  };

  const changeGroup = (groupId: GroupId, from: Access, to: Access) => {
    const group = state?.groups.find((g) => g.groupId === groupId);
    if (!group) return;
    const name = named(groupName(w, group));
    const make = () => lib.planShareGroup(ctx, { spaceId, shareId, groupId, access: grantOf(to) });
    const showing = (change: GroupChange) => ({
      shareIds: [shareId],
      personIds: membersOf(change, groupId),
    });
    const change = accessChange(from, to);
    switch (change.kind) {
      case 'none':
        return;
      case 'publish':
        // Publish rights alone change no keys: anyone short of keys keeps waiting for Give access.
        return run(async () => {
          await lib.applyGroupChange(ctx, await make());
          await finish(filled(change.canPublish ? w.canPublish : w.cannotPublish, { name }));
        });
      case 'promote':
        return ask({
          kind: 'give',
          title: filled(w.letEditQuestion, { name, folder }),
          confirmLabel: w.letEdit,
          make,
          showing,
          done: filled(w.canEditNow, { name }),
        });
      case 'demote':
        return ask({
          kind: 'take',
          title: filled(w.makeReadersQuestion, { name, folder }),
          confirmLabel: w.makeReaders,
          none: w.makeReadersNone,
          make,
          showing,
          done: rotatedOrNot,
        });
    }
  };

  const removeGroup = (groupId: GroupId) => {
    const group = state?.groups.find((g) => g.groupId === groupId);
    if (!group) return;
    const name = named(groupName(w, group));
    ask({
      kind: 'take',
      title: filled(w.removeQuestion, { name, folder }),
      confirmLabel: w.remove,
      none: w.removeGroupNone,
      make: () => lib.planRemoveShareGroup(ctx, { spaceId, shareId, groupId }),
      showing: (change) => ({ shareIds: [shareId], personIds: membersOf(change, groupId) }),
      done: rotatedOrNot,
    });
  };

  // Seal every key version to someone, by their access: someone new, or a
  // reader becoming an editor.
  const seal = (who: Person, to: Access, message: string) =>
    run(async () => {
      if (!who.entry) throw notListed();
      await lib.addMember(ctx, { spaceId, shareId, person: who.entry, ...grantOf(to) });
      await finish(message);
    });

  // People this phone followed to a new key that nobody confirmed or declined yet.
  const followed = new Set(library.owner.followsOf(ctx).map((entry) => entry.from.identity.id));

  // Someone listed above the key version of their row here replaced their keys.
  const replacedKeys = (who: Person) => {
    const row = share.members.find((m) => m.identityId === who.id);
    return !!row && !!who.entry && who.entry.identity.keyVersion > row.keyVersion;
  };

  // Give access to someone waiting: every share in the space they lack keys for.
  const giveAccess = (who: Person) => {
    if (!who.entry) return;
    ask({ kind: 'give-access', person: who, replaced: replacedKeys(who) });
  };

  const reviewKey = async (who: Person) => {
    const outcome = await review(who);
    await refreshAccess(queries, tools, spaceId);
    return outcome;
  };

  if (pending?.kind === 'give-access') {
    return (
      <GiveTo
        tools={tools}
        spaceId={spaceId}
        tree={tree}
        person={pending.person}
        replaced={pending.replaced}
        review={reviewKey}
        onBusy={onBusy}
        onCancel={() => setPending(null)}
        onDone={(message) => {
          setPending(null);
          setDone(message);
        }}
      />
    );
  }

  if (pending?.kind === 'stop') {
    return (
      <StopSharing
        {...here}
        shareId={shareId}
        rootId={share.rootId}
        onCancel={() => setPending(null)}
        onEnded={onEnded}
      />
    );
  }

  if (pending?.kind === 'rotation') {
    return (
      <RotationConfirm
        tools={tools}
        title={pending.title}
        confirmLabel={pending.confirmLabel}
        none={pending.none}
        make={pending.make}
        plansOf={(plans) =>
          plans.map(({ label: l, planned }) => ({ label: l, plan: planned.plan }))
        }
        apply={async ([only]) => {
          if (only) await lib.applyShareRotation(ctx, only.planned);
        }}
        ownerIds={ownerIds}
        review={reviewKey}
        onCancel={() => setPending(null)}
        onDone={() => finish(w.doneNewKeys)}
        onBusy={onBusy}
      />
    );
  }

  if (pending?.kind === 'take') {
    return (
      <RotationConfirm
        tools={tools}
        title={pending.title}
        confirmLabel={pending.confirmLabel}
        none={pending.none}
        confirmNone
        // Taking access away seals nothing: anyone short of keys keeps waiting for Give access.
        make={pending.make}
        plansOf={({ rotations }) =>
          rotations.map(({ plan }) => ({ label: shareNameById(w, tree, plan.shareId), plan }))
        }
        summary={(change) => (
          <ChangeReview tools={tools} tree={tree} change={change} {...pending.showing(change)} />
        )}
        apply={async (change) => {
          await lib.applyGroupChange(ctx, change);
          sent.current = change;
        }}
        ownerIds={ownerIds}
        review={reviewKey}
        onCancel={() => setPending(null)}
        onDone={() => finish(sent.current ? pending.done(sent.current) : w.done)}
        onBusy={onBusy}
      />
    );
  }

  if (pending?.kind === 'give') {
    return (
      <GrantConfirm
        tools={tools}
        title={pending.title}
        confirmLabel={pending.confirmLabel}
        make={pending.make}
        review={(change) => {
          const shownFor = pending.showing(change);
          return shownFor.personIds.length === 0 ? (
            <Line muted>{w.emptyGroup}</Line>
          ) : (
            <ChangeReview tools={tools} tree={tree} change={change} {...shownFor} />
          );
        }}
        apply={(change) => lib.applyGroupChange(ctx, change)}
        onCancel={() => setPending(null)}
        onDone={() => finish(pending.done)}
        onBusy={onBusy}
      />
    );
  }

  if (pending?.kind === 'add' || pending?.kind === 'promote') {
    const who = pending.kind === 'add' ? pending.found.person : pending.person;
    const to = pending.kind === 'add' ? pending.found.access : pending.access;
    // Someone there through a group gets no keys they don't hold already,
    // unless this makes them an editor.
    const there =
      pending.kind === 'add' ? access?.people.find((p) => p.identityId === who.id) : undefined;
    const viaGroup =
      there && (there.access.role === 'editor' || grantOf(to).role === 'reader')
        ? there
        : undefined;
    const values = { name: named(who.name), folder };
    return (
      <View style={styles.stack} testID="add-confirm">
        <Heading>
          {filled(pending.kind === 'add' ? w.addQuestion : w.letEditQuestion, values)}
        </Heading>
        {(who.email || who.status === 'new') && (
          <View style={styles.buttons}>
            {who.email ? <Line muted>{named(who.email)}</Line> : null}
            {who.status === 'new' && <NewMark words={words} />}
          </View>
        )}
        <Note>
          {viaGroup
            ? filled(w.viaGroupAlready, {
                ...values,
                access: accessLabel(w, accessOf(viaGroup.access)),
              })
            : filled(to === 'reader' ? w.historyReader : w.historyEditor, values)}
        </Note>
        {busy && <Status>{w.sealing}</Status>}
        {error && <Problem>{error}</Problem>}
        <View style={styles.buttons}>
          <Button
            testID="add-go"
            busy={busy}
            label={pending.kind === 'add' ? w.add : w.letEdit}
            onPress={() =>
              void seal(
                who,
                to,
                filled(pending.kind === 'add' ? w.hasAccessNow : w.canEditNow, values),
              )
            }
          />
          <Button
            testID="add-cancel"
            quiet
            disabled={busy}
            label={w.cancel}
            onPress={() => setPending(null)}
          />
        </View>
      </View>
    );
  }

  const listedPeople = access?.people ?? [];
  // This person's own name for their agent, or the server's in quotes, each shown safely.
  const agentName = (agent: { agentId: string; name: string }) => {
    const own = library.agentLabelName(agent.agentId, ctx.contacts.book.payloads.shared.agents);
    return own !== null ? shownName(own) : filled(w.agentQuoted, { name: shownName(agent.name) });
  };
  return (
    <View style={styles.stack} testID="access-panel">
      <Heading>{w.peopleWithAccess}</Heading>
      <View>
        {owners.map((id) => (
          <PersonRow key={id} words={words} person={person(id)} testID={`access-owner-${id}`}>
            <Text style={styles.muted}>{w.owner}</Text>
          </PersonRow>
        ))}
        {state &&
          access?.groups.map(({ group, access: held }) => {
            const members = peopleIn(group).map((m) => person(m.identity.id));
            const name = groupName(w, group);
            return (
              <View key={group.groupId} style={styles.row} testID={`access-group-${group.groupId}`}>
                <View style={styles.rowText}>
                  <Text style={styles.name} numberOfLines={1}>
                    {named(name)}
                  </Text>
                  <Text style={styles.small}>
                    {filled(w.groupPeople, { count: String(members.length) })}
                  </Text>
                  <Text style={styles.small}>
                    {members.length === 0
                      ? w.noOneYet
                      : members.map((m) => named(m.name)).join(w.listSeparator)}
                  </Text>
                </View>
                <View style={styles.controls}>
                  <AccessChoice
                    testID={`access-group-choice-${group.groupId}`}
                    words={words}
                    sheet={sheet}
                    label={filled(w.accessFor, { name: named(name) })}
                    value={accessOf(held)}
                    disabled={busy}
                    onChange={(to) => void changeGroup(group.groupId, accessOf(held), to)}
                  />
                  <SmallButton
                    testID={`access-group-more-${group.groupId}`}
                    label="…"
                    accessibilityLabel={filled(w.moreFor, { name: named(name) })}
                    disabled={busy}
                    onPress={() =>
                      sheet(shownName(name), [
                        {
                          id: 'remove-group',
                          label: w.removeFromFolder,
                          destructive: true,
                          run: () => removeGroup(group.groupId),
                        },
                      ])
                    }
                  />
                </View>
              </View>
            );
          })}
        {state &&
          listedPeople.map((p) => {
            const who = person(p.identityId);
            const direct = p.sources.find((s) => s.kind === 'direct');
            const keyChanged = needsKeyReview(who);
            return (
              <PersonRow
                key={p.identityId}
                words={words}
                person={who}
                testID={`access-person-${p.identityId}`}
                detail={`${sourcesText(w, state, p.sources)}${
                  p.waiting ? ` · ${w.waitingMark}` : ''
                }`}
              >
                {keyChanged && (
                  <SmallButton
                    testID={`access-key-${p.identityId}`}
                    warn
                    label={w.keyChanged}
                    onPress={() => void reviewKey(who)}
                  />
                )}
                {followed.has(p.identityId) && !keyChanged && (
                  // Their details again, both keys, with Not them? (#1262).
                  <SmallButton
                    testID={`access-replaced-${p.identityId}`}
                    label={words.ownerWork.replaced}
                    onPress={() => showFollow(p.identityId)}
                  />
                )}
                {p.waiting && !keyChanged && (
                  <SmallButton
                    testID={`access-give-${p.identityId}`}
                    label={replacedKeys(who) ? words.ownerWork.rotateAndGive : words.ownerWork.give}
                    // Not until the directory lists them, as their key is what's sealed to.
                    disabled={busy || !who.entry}
                    onPress={() => giveAccess(who)}
                  />
                )}
                {direct ? (
                  <AccessChoice
                    testID={`access-choice-${p.identityId}`}
                    words={words}
                    sheet={sheet}
                    label={filled(w.accessFor, { name: named(who.name) })}
                    value={accessOf(direct)}
                    // Changing it would seal their keys: Give access shows what it gives first.
                    disabled={busy || p.waiting}
                    onChange={(to) => void changeDirect(p, accessOf(direct), to)}
                  />
                ) : (
                  <Text style={styles.muted}>{accessLabel(w, accessOf(p.access))}</Text>
                )}
                <SmallButton
                  testID={`access-more-${p.identityId}`}
                  label="…"
                  accessibilityLabel={filled(w.moreFor, { name: named(who.name) })}
                  disabled={busy}
                  onPress={() =>
                    sheet(shownName(who.name), [
                      ...(direct
                        ? [
                            {
                              id: 'remove-here',
                              label: p.sources.length > 1 ? w.removeDirect : w.removeFromFolder,
                              destructive: true,
                              run: () => removeHere(p),
                            },
                          ]
                        : []),
                      {
                        id: 'remove-everywhere',
                        label: w.removeFromEvery,
                        destructive: true,
                        run: () => removeEverywhereFor(p.identityId),
                      },
                    ])
                  }
                />
              </PersonRow>
            );
          })}
      </View>
      {!state && !groups.error && <Working label={w.loading} />}
      {groups.error && <Problem>{sharingMessage(w, groups.error, lib)}</Problem>}
      {(share.agents.length > 0 || share.formerAgents.length > 0) && (
        <View style={styles.stack}>
          <Heading>{w.agents}</Heading>
          <Line muted>{w.agentsAbout}</Line>
          {share.agents.map((agent) => (
            <AgentRow
              key={agent.agentId}
              words={words}
              name={agentName(agent)}
              person={person(agent.personId)}
            >
              <Text style={styles.muted}>{accessLabel(w, accessOf(agent))}</Text>
            </AgentRow>
          ))}
          {share.formerAgents.map((agent) => (
            <AgentRow
              key={agent.agentId}
              words={words}
              name={agentName(agent)}
              person={person(agent.personId)}
            >
              <Text style={[styles.small, styles.destructive]}>{w.holdsKeys}</Text>
            </AgentRow>
          ))}
        </View>
      )}
      <View style={styles.buttons}>
        <Button
          testID="share-stop"
          quiet
          disabled={busy}
          label={share.rootId === null ? w.stopSpace : w.stop}
          onPress={() => ask({ kind: 'stop' })}
        />
      </View>
      {done && <Status testID="access-done">{done}</Status>}
      {error && <Problem>{error}</Problem>}
      <Heading>{w.addSomeone}</Heading>
      <PersonFinder
        tools={tools}
        sheet={sheet}
        submitLabel={w.add}
        review={reviewKey}
        groups={
          state?.groups
            .filter((g) => g.name)
            .map((g) => ({
              ...groupChoice(w, g, peopleIn(g).length),
              has: g.shares.some((s) => s.shareId === shareId),
            })) ?? []
        }
        onGroup={shareWithGroup}
        exclude={(found) =>
          ownerIds.has(found.id)
            ? filled(w.ownsAlready, { name: named(found.name) })
            : listedPeople.some((p) => p.identityId === found.id && p.waiting)
              ? filled(w.waitsHere, { name: named(found.name) })
              : listedPeople.some(
                    (p) => p.identityId === found.id && p.sources[0]?.kind === 'direct',
                  )
                ? filled(w.hasAlready, { name: named(found.name) })
                : null
        }
        onFound={(found) => ask({ kind: 'add', found })}
      />
    </View>
  );
}

/**
 * Stop sharing a folder or the space (protocol section 6.9), as the web's
 * `StopSharing`: who loses access, what they keep and what ends, in a
 * sentence or two, then **Stop sharing**. Nothing is sealed before the
 * owner confirms. `onEnded` hears what to say once it is done.
 */
export function StopSharing({
  shareId,
  rootId,
  onCancel,
  onEnded,
  heading = true,
  ...here
}: Here & {
  shareId: ShareId;
  rootId: string | null;
  onCancel: () => void;
  onEnded: (message: string) => void;
  heading?: boolean;
}) {
  const styles = useStyles();
  const { tools, spaceId, tree, onBusy } = here;
  const { words, ctx, library } = tools;
  const w = words.sharing;
  const lib = library.sharing;
  const queries = useQueryClient();
  const online = useLive(tools);
  const unreadable = (nodeId: string) => {
    const page = tree?.pages.find((p) => p.id === nodeId);
    if (page)
      return filled(w.stopUnreadablePage, {
        title: named(titled(page.title, words.pages.untitled)),
      });
    const folderNode = tree?.folders.find((f) => f.id === nodeId);
    return folderNode
      ? filled(w.stopUnreadableFolder, {
          name: named(
            folderNode.metadata?.opened.kind === 'current'
              ? folderNode.metadata.opened.metadata.name
              : w.unnamedFolder,
          ),
        })
      : null;
  };
  const say = (caught: unknown) => endingMessage(w, caught, lib, unreadable);
  const { busy, error, setError, run } = useAction(tools, say);
  useHolding(onBusy, busy);
  const [records, setRecords] = useState<number | null>(null);
  const groups = useGroups(tools, spaceId, true);
  // Worked out afresh each time: it is what the owner confirms.
  const preview = useSharingQuery(tools, {
    queryKey: ['sharing', 'ending-preview', spaceId, shareId],
    queryFn: () => lib.previewEnding(ctx, { spaceId, shareId }),
    staleTime: 0,
    gcTime: 0,
    enabled: online,
  });
  const person = usePeople(tools, preview.data?.people ?? []);
  const name = shareName(w, tree, rootId);
  const space = rootId === null;
  const title = (pageId: string) =>
    // Untitled, as the tree says a title of only spaces.
    titled(tree?.pages.find((p) => p.id === pageId)?.title, words.pages.untitled);

  const stop = (shown: endingOperations.EndingPreview) =>
    run(async () => {
      let fromTrash = false;
      setRecords(0);
      try {
        const ended = await lib.endShare(ctx, {
          preview: shown,
          onProgress: ({ records: done }) => setRecords(done),
        });
        fromTrash = ended.fromTrash;
      } catch (caught) {
        // Access changed meanwhile, or the share was ended: look at it
        // again, which says if it isn't shared any more.
        if (
          caught instanceof ApiError &&
          (caught.code === 'permission-version' || caught.code === 'stale-head')
        ) {
          await preview.refetch();
        }
        throw caught;
      } finally {
        setRecords(null);
      }
      // Said before the access lists load again, which take this step away.
      onEnded(
        `${space ? w.doneSpace : filled(w.doneFolder, { name: named(name) })}${
          fromTrash ? ` ${space ? w.trashSpace : w.trashFolder}` : ''
        }`,
      );
      await refreshAccess(queries, tools, spaceId);
    });

  return (
    <View style={styles.stack} testID="stop-sharing">
      {heading && (
        <Heading>
          {space ? w.stopTitleSpace : filled(w.stopTitleFolder, { name: named(name) })}
        </Heading>
      )}
      {preview.error && <Problem>{say(preview.error)}</Problem>}
      {!preview.data && !preview.error && <Working label={w.stopLooking} />}
      {preview.data &&
        endingSummary(
          w,
          preview.data,
          (id) => person(id).name,
          (groupId) => {
            const group = groups.data?.groups.find((g) => g.groupId === groupId);
            return group ? groupName(w, group) : null;
          },
          title,
        ).map((line) => <Line key={line}>{line}</Line>)}
      {records !== null && (
        <Status>{filled(w.stoppingProgress, { count: String(records) })}</Status>
      )}
      {error && <Problem>{error}</Problem>}
      <View style={styles.buttons}>
        <Button
          testID="stop-go"
          label={w.stop}
          busy={busy}
          disabled={!preview.data || preview.isFetching}
          onPress={() => preview.data && void stop(preview.data)}
        />
        <Button
          testID="stop-cancel"
          quiet
          disabled={busy}
          label={w.cancel}
          onPress={() => {
            setError(null);
            onCancel();
          }}
        />
      </View>
    </View>
  );
}

/** A page's title as written, or Untitled for none or only spaces, as the tree names it. */
const titled = (title: string | null | undefined, untitled: string) =>
  title?.trim() ? title : untitled;

/** The words a sharing screen's title is said in, for the Tree and page screens. */
export const shareTitle = (words: Words, name: string) =>
  filled(words.sharing.shareTitle, { name: named(name) });

/**
 * Where a page or folder is shared from (#1260), as the web's Share
 * buttons: the share it is in, or its own folder, the space's top for a
 * top-level one. Null where nothing can be shared: for anyone but an
 * owner whose standing the check confirmed, and at the top of a space
 * whose own name failed its checks.
 */
export function useShareRoot(
  tools: PagesTools,
  spaceId: SpaceId,
  folderId: FolderId | null,
  { covering }: { covering: boolean },
): { rootId: FolderId | null; title: string } | null {
  const tree = useQuery(treeOptions(tools, spaceId));
  const standing = useOwnerStanding(tools, spaceId, tree.data);
  if (standing !== 'owner' || !tree.data) return null;
  const rootId = covering
    ? ((shareCovering(
        { shares: liveShares(tree.data.shares, tree.data.folders), folders: tree.data.folders },
        folderId,
      )?.rootId ?? folderId) as FolderId | null)
    : folderId;
  // Nothing can be shared at the top of a space whose own name failed its checks.
  if (rootId === null && !tree.data.space?.metadata) return null;
  return {
    rootId,
    title: shareTitle(tools.words, shareName(tools.words.sharing, tree.data, rootId)),
  };
}

/**
 * Share… on a tree's own screen (#1260): this folder's, or Share space… at
 * the space's top, as the web's folder and space menus have them. It
 * needs the server: offline, a press says so.
 */
export function ShareTreeButton({
  tools,
  spaceId,
  folderId,
  onShare,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  folderId: FolderId | null;
  onShare: (rootId: FolderId | null, title: string) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const root = useShareRoot(tools, spaceId, folderId, { covering: false });
  const online = useLive(tools);
  if (!root) return null;
  const w = tools.words.sharing;
  const label = folderId === null ? w.shareSpace : w.shareFolder;
  return (
    <Pressable
      testID="tree-share"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={online ? undefined : tools.words.pagePublish.needsConnection}
      onPress={() =>
        online
          ? onShare(root.rootId, root.title)
          : Alert.alert(label, tools.words.pagePublish.needsConnection)
      }
      hitSlop={12}
      style={({ pressed }) => [(pressed || !online) && styles.dimmed]}
    >
      <Ionicons name="share-outline" size={22} color={colors.primary} />
    </Pressable>
  );
}

/**
 * An agent in an access list, read-only, as the web's `AgentRow`: its name
 * and the person it works for, whose access it never exceeds. Only that
 * person manages it.
 */
function AgentRow({
  words,
  name,
  person,
  children,
}: {
  words: Words;
  name: string;
  person: Person;
  children: ReactNode;
}) {
  const styles = useStyles();
  const w = words.sharing;
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={styles.name} numberOfLines={1}>
          {isolated(name)}
        </Text>
        <Text style={styles.small}>
          {person.self ? w.viaYou : filled(w.viaPerson, { name: named(person.name) })}
        </Text>
      </View>
      {children}
    </View>
  );
}
