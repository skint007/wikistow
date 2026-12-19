// You → Agents (#1266), as the web's Agents page: each CLI this person
// enrolled, live or revoked, with what it can reach, the groups owners put
// it in, and Revoke; adding one and the setup guide are a tap away.
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  accessIn,
  accessUpTo,
  lesserAccess,
  picksOffRecord,
  recordedAccess,
  recordedShares,
  type OffRecord,
} from '@wikistow/client/agent-model';
import { accessChange, accessOf, grantOf, type Access } from '@wikistow/client/sharing-model';
import type { FolderId, ShareId, SpaceId } from '@wikistow/contracts';
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import {
  agentMessage,
  ago,
  agentAccessLabel,
  pickPath,
  RecordAhead,
  recordAheadText,
  type AgentGroup,
  type ListedAgent,
} from '../agents';
import { openedName, shown } from '../pages';
import { shareName } from '../sharing';
import { space, themed, useColors } from '../theme';
import { filled } from '../words';
import {
  isSignedOut,
  agentName,
  refreshAgents,
  useAgentAction,
  useAgentGroups,
  useAgents,
  useAgentTools,
} from './agent-parts';
import { accessSheet, PickForm, useSpaceChoices } from './AgentPickForm';
import { Button, Problem } from './parts';
import { sharedOptions, spacesOptions, treeOptions, type PagesTools } from './PagesTab';
import { dayOf } from './settings-parts';
import {
  Line,
  SmallButton,
  Status,
  useStyles as useParts,
  useLive,
  useOwnerStanding,
  useSheet,
  Working,
  type Choice,
} from './sharing-parts';
import type { YouParams } from './YouTab';

type Navigation = NativeStackNavigationProp<YouParams>;
type Sheet = (title: string, choices: Choice[]) => void;
type ShareRef = { spaceId: SpaceId; shareId: ShareId };

export function AgentsScreen() {
  const colors = useColors();
  const parts = useParts();
  const { pages: tools } = useAgentTools();
  const { words } = tools;
  const w = words.agents;
  const navigation = useNavigation<Navigation>();
  const online = useLive(tools);
  const agents = useAgents(tools);
  const groups = useAgentGroups(tools);
  // Read again each time the screen is shown again, as after a change made
  // in another tab, such as adding an agent to a group.
  const shownBefore = useRef(false);
  const { refetch: refetchAgents } = agents;
  const { refetch: refetchGroups } = groups;
  useFocusEffect(
    useCallback(() => {
      if (shownBefore.current) {
        void refetchAgents();
        void refetchGroups();
      }
      shownBefore.current = true;
    }, [refetchAgents, refetchGroups]),
  );
  const [sheetElement, sheet] = useSheet(words);
  // Live ones first, each group oldest first, as the server lists them.
  const sorted = agents.data && [
    ...agents.data.filter((a) => a.revokedAt === null),
    ...agents.data.filter((a) => a.revokedAt !== null),
  ];

  const revoke = (agent: ListedAgent) =>
    navigation.push('AgentRevoke', { agentId: agent.agentId, name: agentName(tools, agent) });

  return (
    <ScrollView
      contentContainerStyle={parts.screen}
      keyboardShouldPersistTaps="handled"
      testID="agents-screen"
      refreshControl={
        <RefreshControl
          refreshing={agents.isRefetching}
          onRefresh={() => {
            void agents.refetch();
            void groups.refetch();
          }}
          tintColor={colors.primary}
          colors={[colors.primary]}
        />
      }
    >
      <Line muted>{w.screenDescription}</Line>
      <View style={parts.buttons}>
        <Button
          testID="agents-add"
          label={w.screenAdd}
          onPress={() => navigation.push('AgentAdd')}
        />
        <Button
          testID="agents-guide"
          quiet
          label={w.screenSetupGuide}
          onPress={() => navigation.push('AgentGuide')}
        />
      </View>
      {!online && <Problem>{words.pagePublish.needsConnection}</Problem>}
      {agents.error ? (
        <Problem>{agentMessage(words, agents.error, tools.library.sharing)}</Problem>
      ) : !sorted ? (
        online && <Working label={w.screenLoading} />
      ) : sorted.length === 0 ? (
        <Line muted>{w.screenEmpty}</Line>
      ) : (
        sorted.map((agent) => (
          <AgentCard
            key={agent.agentId}
            tools={tools}
            agent={agent}
            groups={(groups.data ?? []).filter((g) => g.agentId === agent.agentId)}
            sheet={sheet}
            onRevoke={() => revoke(agent)}
            onRotate={(share) => navigation.push('AgentKeys', share)}
          />
        ))
      )}
      {sheetElement}
    </ScrollView>
  );
}

/**
 * One of this person's agents: its name from their own record, whether it
 * is live, when it last wrote, and what it can reach, with the controls to
 * change that or revoke it.
 */
function AgentCard({
  tools,
  agent,
  groups,
  sheet,
  onRevoke,
  onRotate,
}: {
  tools: PagesTools;
  agent: ListedAgent;
  groups: readonly AgentGroup[];
  sheet: Sheet;
  onRevoke: () => void;
  onRotate: (share: ShareRef) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const parts = useParts();
  const { words, ctx, library } = tools;
  const w = words.agents;
  const queries = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<ReactNode>(null);
  const { busy, error, setError, run } = useAgentAction(tools);
  const name = agentName(tools, agent);
  const live = agent.revokedAt === null;
  const { agentId } = agent;
  const offRecord = new Map(
    picksOffRecord([agent], ctx.contacts.book.payloads.shared.agents).map((p) => [p.shareId, p]),
  );
  const recorded = () => recordedShares(ctx.contacts.book.payloads.shared.agents, agentId);
  // Each change writes the record first, then calls the server; a failure
  // in between leaves the record ahead, which the card says.
  const act = (spaceId: SpaceId, action: () => Promise<void>, message: ReactNode, repair = true) =>
    run(async () => {
      setNotice(null);
      const before = recorded();
      try {
        await action();
      } catch (caught) {
        // A session the server ended signs the phone out, whatever the record did.
        if (recorded() === before || isSignedOut(caught)) throw caught;
        throw new RecordAhead(recordAheadText(w, repair), caught);
      }
      await refreshAgents(queries, tools, [spaceId]);
      setNotice(message);
    });
  const day = (iso: string) => dayOf(iso);

  return (
    <View style={[parts.note, styles.card]} testID={`agent-${agent.name}`}>
      <View style={styles.head}>
        <Ionicons name="hardware-chip-outline" size={24} color={colors.primary} />
        <View style={styles.headText}>
          <Text style={styles.name} numberOfLines={2}>
            {name}
          </Text>
          <Text style={parts.small}>
            {agent.lastEditAt
              ? filled(w.cardEnrolledEdited, {
                  day: day(agent.enrolledAt),
                  when: ago(w, agent.lastEditAt, new Date(), day),
                })
              : filled(w.cardEnrolled, { day: day(agent.enrolledAt) })}
          </Text>
        </View>
        <Text style={[styles.pill, live ? styles.live : styles.revoked]}>
          {live ? w.cardLive : filled(w.cardRevoked, { day: day(agent.revokedAt ?? '') })}
        </Text>
      </View>
      {live && (
        <SmallButton
          testID={`agent-revoke-${agent.name}`}
          label={w.cardRevoke}
          warn
          onPress={onRevoke}
        />
      )}
      {live && (
        <View style={parts.stack}>
          <Text style={[parts.line, parts.bold]}>{filled(w.cardReach, { name })}</Text>
          {agent.grants.length === 0
            ? !groups.some((group) => group.confirmed) && <Line muted>{w.cardNothing}</Line>
            : agent.grants.map((grant) => (
                <GrantRow
                  key={grant.shareId}
                  tools={tools}
                  grant={grant}
                  offRecord={offRecord.get(grant.shareId)}
                  disabled={busy}
                  sheet={sheet}
                  onChange={(to, from, label, folderId, setBack) =>
                    void act(
                      grant.spaceId,
                      () =>
                        library.agents.pickForAgent(ctx, agentId, {
                          spaceId: grant.spaceId,
                          shareId: grant.shareId,
                          folderId,
                          ...grantOf(to),
                          newShare: false,
                        }),
                      setBack ? (
                        filled(w.cardSetBackDone, { label, access: agentAccessLabel(w, to) })
                      ) : accessChange(from, to).kind === 'demote' ? (
                        <Demoted
                          tools={tools}
                          spaceId={grant.spaceId}
                          label={label}
                          onRotate={() =>
                            onRotate({ spaceId: grant.spaceId, shareId: grant.shareId })
                          }
                        />
                      ) : (
                        filled(w.cardChanged, { label })
                      ),
                    )
                  }
                  onRemove={(label, unrecorded) =>
                    void act(
                      grant.spaceId,
                      () =>
                        library.agents.removeAgentPick(ctx, agentId, {
                          spaceId: grant.spaceId,
                          shareId: grant.shareId,
                        }),
                      filled(unrecorded ? w.cardRemovedUnrecorded : w.cardRemoved, { label }),
                    )
                  }
                />
              ))}
          {notice ? (
            typeof notice === 'string' ? (
              <Status testID={`agent-notice-${agent.name}`}>{notice}</Status>
            ) : (
              notice
            )
          ) : null}
          {error && <Problem>{error}</Problem>}
          {adding ? (
            <View style={parts.stack}>
              <PickForm
                tools={tools}
                sheet={sheet}
                submitLabel={w.cardGive}
                disabled={busy}
                onPick={(pick) => {
                  // The form closes once the folder is given; a refusal keeps what was picked.
                  let given = false;
                  void act(
                    pick.spaceId,
                    async () => {
                      await library.agents.pickForAgent(ctx, agentId, pick);
                      given = true;
                    },
                    filled(w.cardAdded, { label: shown(pickPath(w, pick)) }),
                    false,
                  ).then(() => {
                    if (given) setAdding(false);
                  });
                }}
              />
              <SmallButton
                testID={`agent-pick-cancel-${agent.name}`}
                label={words.edit.cancel}
                disabled={busy}
                onPress={() => setAdding(false)}
              />
            </View>
          ) : (
            <SmallButton
              testID={`agent-add-folder-${agent.name}`}
              label={w.cardAddFolder}
              onPress={() => {
                setError(null);
                setAdding(true);
              }}
            />
          )}
        </View>
      )}
      {live && <AgentGroups tools={tools} agentId={agentId} groups={groups} />}
    </View>
  );
}

/**
 * After a change to reader: the agent keeps the draft keys it had. An owner
 * of the space can rotate them right here; anyone else is told to ask the
 * owners, as on the web.
 */
function Demoted({
  tools,
  spaceId,
  label,
  onRotate,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  label: string;
  onRotate: () => void;
}) {
  const parts = useParts();
  const w = tools.words.agents;
  const tree = useQuery(treeOptions(tools, spaceId));
  const owner = useOwnerStanding(tools, spaceId, tree.data) === 'owner';
  return (
    <View style={parts.stack}>
      <Status>{filled(owner ? w.cardDemotedOwner : w.cardDemoted, { label })}</Status>
      {owner && (
        <SmallButton testID="agent-demoted-rotate" label={w.cardRotate} onPress={onRotate} />
      )}
    </View>
  );
}

/**
 * One pick: where, with what access (never above this person's), and a way
 * to take it away. A pick the person's own record doesn't back says so, and
 * offers only to bring the server in line with the record, as on the web.
 */
function GrantRow({
  tools,
  grant,
  offRecord,
  disabled,
  sheet,
  onChange,
  onRemove,
}: {
  tools: PagesTools;
  grant: ListedAgent['grants'][number];
  offRecord: OffRecord | undefined;
  disabled: boolean;
  sheet: Sheet;
  onChange: (
    to: Access,
    from: Access,
    label: string,
    folderId: FolderId | null,
    setBack: boolean,
  ) => void;
  onRemove: (label: string, unrecorded: boolean) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const parts = useParts();
  const { words } = tools;
  const w = words.agents;
  const tree = useQuery(treeOptions(tools, grant.spaceId)).data;
  // Named as the pick form names it, so two spaces of the same name are told apart.
  const spaceName =
    useSpaceChoices(tools).options.find((option) => option.spaceId === grant.spaceId)?.name ?? null;
  const share = tree?.shares.find((s) => s.shareId === grant.shareId);
  const label = shown(
    grant.folderId === null
      ? shareName(words.sharing, tree, share?.rootId ?? null)
      : (openedName(tree?.folders.find((f) => f.id === grant.folderId)?.metadata ?? null) ??
          w.cardUnreadable),
  );
  // What the server lists, which the record may not back.
  const listed = accessOf(grant);
  const max = share ? accessIn(share) : listed;
  const allowed = accessUpTo(max);
  const unrecorded = offRecord?.kind === 'unrecorded';
  const setBack =
    offRecord?.kind === 'role-differs' ? recordedAccess(offRecord.recorded, max) : null;
  const value = setBack ?? listed;
  // The record names a share, not a folder in it: keeping the listed folder
  // narrows only what the server allows.
  const folderId = share ? (grant.folderId ?? (share.rootId as FolderId | null)) : null;
  return (
    <View style={styles.grant} testID={`agent-grant-${grant.shareId}`}>
      <Text style={parts.line}>
        <Text style={parts.bold}>{label}</Text>
        {spaceName !== null && spaceName !== label ? (
          <Text style={parts.muted}> {filled(w.cardInSpace, { space: spaceName })}</Text>
        ) : null}
      </Text>
      <View style={parts.buttons}>
        {unrecorded ? (
          <Text style={parts.muted}>
            {filled(w.cardServerSays, { access: agentAccessLabel(w, listed) })}
          </Text>
        ) : (
          <>
            <Pressable
              testID={`agent-grant-access-${grant.shareId}`}
              accessibilityRole="button"
              accessibilityLabel={`${filled(w.cardAccessTo, { label })}: ${agentAccessLabel(w, value)}`}
              accessibilityState={{ disabled: disabled || !share }}
              disabled={disabled || !share}
              onPress={() =>
                accessSheet(
                  tools,
                  sheet,
                  filled(w.cardAccessTo, { label }),
                  value,
                  allowed.includes(value) ? allowed : [...allowed, value],
                  (to) => share && to !== value && onChange(to, listed, label, folderId, false),
                  `agent-grant-${grant.shareId}`,
                )
              }
              style={({ pressed }) => [
                parts.access,
                (pressed || disabled || !share) && parts.dimmed,
              ]}
            >
              <Text style={parts.accessLabel}>{agentAccessLabel(w, value)}</Text>
              <Ionicons name="chevron-down" size={14} color={colors.primary} />
            </Pressable>
            <SmallButton
              testID={`agent-grant-remove-${grant.shareId}`}
              label={words.sharing.remove}
              accessibilityLabel={filled(w.cardTakeAway, { label })}
              warn
              disabled={disabled}
              onPress={() => onRemove(label, false)}
            />
          </>
        )}
      </View>
      {offRecord && (
        <View style={parts.stack}>
          <Text style={parts.small}>
            {unrecorded
              ? w.cardUnrecorded
              : filled(w.cardRoleDiffers, {
                  listed: agentAccessLabel(w, listed),
                  recorded: agentAccessLabel(w, setBack ?? listed),
                })}
          </Text>
          {unrecorded ? (
            <SmallButton
              testID={`agent-grant-unrecorded-${grant.shareId}`}
              label={w.cardRemoveAccess}
              disabled={disabled}
              onPress={() => onRemove(label, true)}
            />
          ) : (
            setBack &&
            share && (
              <SmallButton
                testID={`agent-grant-set-back-${grant.shareId}`}
                label={filled(w.cardSetBack, { access: agentAccessLabel(w, setBack) })}
                disabled={disabled}
                onPress={() => onChange(setBack, listed, label, folderId, true)}
              />
            )
          )}
        </View>
      )}
    </View>
  );
}

/** A space's name, if this person owns it or holds it whole; null otherwise. */
function useSpaceName(tools: PagesTools, spaceId: SpaceId): string | null {
  const queries = useQueryClient();
  const spaces = useQuery(spacesOptions(tools, queries)).data;
  const listed = spaces?.find((s) => s.id === spaceId);
  if (!listed) return null;
  return shown(openedName(listed.metadata) ?? tools.words.agents.pickUnreadableSpace);
}

/**
 * The space a group is in, as this person can name it: by its name if
 * they own it or hold it whole, else by who shared its folders with them.
 */
function useGroupPlace(tools: PagesTools, spaceId: SpaceId): string {
  const w = tools.words.agents;
  const own = useSpaceName(tools, spaceId);
  const shared = useQuery(sharedOptions(tools)).data;
  if (own !== null) return own;
  const by = shared?.find((item) => item.share.spaceId === spaceId)?.sharedBy?.label;
  return by ? filled(w.groupsSpaceBy, { person: shown(by) }) : w.groupsSomeSpace;
}

/**
 * The groups owners put one of this person's agents in, as the web's
 * `AgentGroups`: each with its space and folders; one not confirmed offers
 * Confirm or Decline, a confirmed one Take out of group.
 */
function AgentGroups({
  tools,
  agentId,
  groups,
}: {
  tools: PagesTools;
  agentId: string;
  groups: readonly AgentGroup[];
}) {
  const parts = useParts();
  const { words, ctx, library } = tools;
  const w = words.agents;
  const queries = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error, run } = useAgentAction(tools);
  const recorded = (group: AgentGroup) =>
    ctx.contacts.book.payloads.shared.agents.some(
      (agent) =>
        agent.enrollment.agent.id === agentId &&
        agent.groups?.some((g) => g.spaceId === group.spaceId && g.groupId === group.groupId),
    );
  const act = (spaceId: SpaceId, action: () => Promise<void>, message: string) =>
    run(async () => {
      setNotice(null);
      await action();
      await refreshAgents(queries, tools, [spaceId]);
      setNotice(message);
    });
  if (groups.length === 0 && !notice) return null;
  return (
    <View style={parts.stack} testID={`agent-groups-${agentId}`}>
      <Text style={[parts.line, parts.bold]}>{w.groupsTitle}</Text>
      {groups.map((group) => {
        const confirmed = group.confirmed && recorded(group);
        const where = {
          agentId: agentId as Parameters<typeof library.agents.confirmAgentGroup>[1]['agentId'],
          spaceId: group.spaceId,
          groupId: group.groupId,
        };
        return (
          <GroupEntry
            key={group.groupId}
            tools={tools}
            group={group}
            confirmed={confirmed}
            disabled={busy}
            onConfirm={() =>
              void act(
                group.spaceId,
                () => library.agents.confirmAgentGroup(ctx, where),
                w.groupsConfirmed,
              )
            }
            onLeave={() =>
              void act(
                group.spaceId,
                () => library.agents.leaveAgentGroup(ctx, where),
                confirmed ? w.groupsLeftConfirmed : w.groupsLeft,
              )
            }
          />
        );
      })}
      {notice && <Status>{notice}</Status>}
      {error && <Problem>{error}</Problem>}
    </View>
  );
}

function GroupEntry({
  tools,
  group,
  confirmed,
  disabled,
  onConfirm,
  onLeave,
}: {
  tools: PagesTools;
  group: AgentGroup;
  confirmed: boolean;
  disabled: boolean;
  onConfirm: () => void;
  onLeave: () => void;
}) {
  const styles = useStyles();
  const parts = useParts();
  const { words } = tools;
  const w = words.agents;
  const tree = useQuery(treeOptions(tools, group.spaceId)).data;
  const where = useGroupPlace(tools, group.spaceId);
  const folders = useMemo(
    () =>
      group.shares.map((held) => {
        const share = tree?.shares.find((s) => s.shareId === held.shareId);
        // As confirmed (or to be): the group's access, a reader's without drafts.
        const given: Access = !confirmed || group.drafts ? accessOf(held) : 'reader';
        return {
          shareId: held.shareId,
          label: share ? shown(shareName(words.sharing, tree, share.rootId)) : w.groupsUnopenable,
          access: share ? lesserAccess(given, accessIn(share)) : given,
        };
      }),
    [group, tree, confirmed, words, w],
  );
  return (
    <View style={styles.grant} testID={`agent-group-${group.groupId}`}>
      <Text style={parts.line}>
        {filled(confirmed ? w.groupsThrough : w.groupsAdded, { where })}
      </Text>
      {folders.length === 0 ? (
        <Line muted>{w.groupsEmpty}</Line>
      ) : (
        folders.map((folder) => (
          <Text key={folder.shareId} style={parts.line}>
            <Text style={parts.bold}>{folder.label}</Text>
            <Text style={parts.muted}>{` · ${agentAccessLabel(w, folder.access)}`}</Text>
          </Text>
        ))
      )}
      <View style={parts.buttons}>
        {!confirmed && (
          <SmallButton
            testID={`agent-group-confirm-${group.groupId}`}
            label={w.groupsConfirm}
            disabled={disabled}
            onPress={onConfirm}
          />
        )}
        <SmallButton
          testID={`agent-group-leave-${group.groupId}`}
          label={confirmed ? w.groupsTakeOut : w.groupsDecline}
          warn
          disabled={disabled}
          onPress={onLeave}
        />
      </View>
    </View>
  );
}

const useStyles = themed((colors) => ({
  card: { gap: space.small },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  headText: { flex: 1, gap: 2 },
  name: { fontSize: 17, fontWeight: '800', color: colors.foreground },
  pill: {
    fontSize: 12,
    fontWeight: '700',
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
    overflow: 'hidden',
  },
  live: { color: '#1f6f3a', backgroundColor: '#dcf3e3' },
  revoked: { color: colors.muted, backgroundColor: colors.background },
  grant: {
    gap: 6,
    padding: space.small,
    borderRadius: 8,
    backgroundColor: colors.background,
  },
}));
