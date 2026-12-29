// "Waiting for you" on the phone (#1262), as the web's `PendingOwnerWork`
// (`packages/ui/src/sharing/pending-owner-work.tsx`): after unlocking, at
// the top of the spaces, each space this person owns whose ownership work
// isn't finished, with Give access where people wait for keys and Add again
// where a co-owner replaced their keys, and the folders left to finish after
// replacing one's own keys. It is worked out by the client's
// `pendingOwnerWork`, once per unlock, and again when the person comes back
// to the spaces after changing access, or once a follow lands. After it, once
// per unlock, the client's `agentWork` seals to the person's agents the key
// versions they lack (#1387), and the card says if that failed, or what
// waits on the Agents screen. Before that, an assistant left unfinished as
// the phone locked or the app closed is taken back, and the card says so (#1419).
import {
  useFocusEffect,
  useNavigation,
  type NavigationProp,
  type ParamListBase,
} from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { IdentityId } from '@wikistow/client';
import { followsNow, leftToFinish } from '@wikistow/client/sharing-model';
import { useCallback, useEffect } from 'react';
import { Text, View } from 'react-native';
import { agentWorkAgain, agentWorkNote, agentWorkStarts, type AgentWork } from '../agents';
import { workList } from '../owner-work';
import { named, nameOf } from '../sharing';
import { useColors } from '../theme';
import { filled } from '../words';
import type { PagesParams, PagesTools } from './PagesTab';
import { askAgain } from './OwnerConfirm';
import { SmallButton, useStyles, useLive, usePeople, useSignedOutOn } from './sharing-parts';

/** The owner work's queries: apart from `sharing`, so changing access doesn't work it all out again at once. */
const WORK = ['owner-work'];

// The follows each failure of the owner work was worked out under, as the
// web keeps them (#854): it is worked out again once they change.
const failedUnder = new WeakMap<object, string>();

/**
 * Mark the owner work out of date after access changed, without working it
 * out now: it is worked out again when the spaces show again. A read under
 * way is given up first, as its answer, from before the change, would
 * otherwise count as fresh (as the web's `invalidateAfresh`).
 */
export async function ownerWorkChanged(queries: QueryClient) {
  await queries.cancelQueries({ queryKey: WORK });
  await queries.invalidateQueries({ queryKey: WORK, refetchType: 'none' });
}

// The agent work of each unlock, by its session: run once, as the tabs'
// queries are read again on coming back to the app, going online or after
// a decline, which would otherwise seal again and replace a failure the
// card shows before the next unlock. Once more only as `agentWorkAgain` says.
const agentWorkRuns = new WeakMap<object, Promise<AgentWork>>();

async function agentWorkOnce<Ctx extends object>(
  ctx: Ctx,
  agents: {
    removeUnfinishedAgents: (ctx: Ctx) => Promise<readonly string[]>;
    agentWork: (ctx: Ctx) => Promise<Exclude<AgentWork, { failed: unknown }>>;
  },
  /** Assistants were taken back: what shows agents is read again. */
  onRemoved: () => void,
  ownerWorkSucceeded: boolean,
): Promise<AgentWork> {
  const before = agentWorkRuns.get(ctx);
  if (before && !agentWorkAgain(await before, ownerWorkSucceeded)) return before;
  // Another read may have started it while this one looked.
  const now = agentWorkRuns.get(ctx);
  if (now && now !== before) return now;
  const run = (async (): Promise<AgentWork> => {
    // First, so nothing is sealed to one left unfinished (#1419).
    const unfinished = await agents.removeUnfinishedAgents(ctx);
    if (unfinished.length > 0) onRemoved();
    try {
      return { ...(await agents.agentWork(ctx)), unfinished };
    } catch (failed) {
      return { failed, early: !ownerWorkSucceeded, unfinished };
    }
  })();
  agentWorkRuns.set(ctx, run);
  return run;
}

/**
 * What waits for this person as an owner, read by the card and by each "…"
 * that says so (#1630). Every screen that asks shares the one read, and
 * coming back to any of them reads it again once it is out of date.
 */
export function useOwnerWork(tools: PagesTools) {
  const { words, ctx, library } = tools;
  // A vault opened offline waits for the server, rather than finding every space unchecked.
  const online = useLive(tools);
  const work = useQuery({
    queryKey: [...WORK, 'spaces'],
    queryFn: async () => {
      // Read first: a follow landing meanwhile, the work's own lookups'
      // included, makes it out of date.
      const followed = followsNow(library.owner.followsOf(ctx));
      try {
        const spaces = await library.loadSpaces(ctx);
        const found = await library.owner.pendingOwnerWork(ctx, spaces);
        return {
          spaces: found.spaces.map((space) => ({
            ...space,
            name: nameOf(spaces.find((s) => s.id === space.spaceId)?.metadata),
          })),
          unchecked: found.unchecked,
          followed,
        };
      } catch (error) {
        if (typeof error === 'object' && error !== null) failedUnder.set(error, followed);
        throw error;
      }
    },
    enabled: online,
    staleTime: Infinity,
    retry: false,
  });
  useSignedOutOn(tools, work.error);
  const queries = useQueryClient();
  // Shares still at keys the person's old key opens, after they replaced theirs.
  const keyVersion = ctx.identity.public.keyVersion;
  const finishing = useQuery({
    queryKey: [...WORK, 'finishing', keyVersion],
    queryFn: () => library.owner.planFinishing(ctx),
    enabled: online && work.data !== undefined && keyVersion > 1,
    staleTime: Infinity,
    retry: false,
  });
  // Back on the spaces after access changed: both worked out again, as a
  // confirmed owner or a restored folder can change what is left to finish.
  const stale = work.isStale || (keyVersion > 1 && finishing.isStale);
  useFocusEffect(
    useCallback(() => {
      // One already under way, as after a follow, is left to end.
      if (online && stale)
        void queries.refetchQueries({ queryKey: WORK, stale: true }, { cancelRefetch: false });
    }, [online, stale, queries]),
  );
  // At every unlock (section 9.4), once: the tabs' queries go on Lock. After
  // the owner work, whether it succeeded or not (`agentWorkStarts`). A
  // failure is kept for the card, and tried again at the next unlock, or
  // sooner as `agentWorkAgain` says.
  const agents = useQuery({
    queryKey: ['agent-work'],
    queryFn: () =>
      agentWorkOnce(
        ctx,
        library.agents,
        () => {
          void queries.invalidateQueries({ queryKey: ['agents'] });
          void queries.invalidateQueries({ queryKey: ['sharing'] });
        },
        work.isSuccess,
      ),
    enabled: agentWorkStarts(online, work),
    staleTime: Infinity,
  });
  const again = agentWorkStarts(online, work) && agentWorkAgain(agents.data, work.isSuccess);
  const { refetch: runAgain } = agents;
  useEffect(() => {
    if (again) void runAgain({ cancelRefetch: false });
  }, [again, runAgain]);
  useSignedOutOn(tools, agents.data && 'failed' in agents.data ? agents.data.failed : undefined);
  const agentNote = agentWorkNote(words, agents.data, library.sharing);
  const unfinished = agents.data?.unfinished ?? [];
  const toFinish = leftToFinish(finishing.data) ?? 0;
  const spaces = work.data?.spaces ?? [];
  const unchecked = work.data?.unchecked ?? 0;
  return {
    read: work,
    finishing,
    agentNote,
    unfinished,
    toFinish,
    spaces,
    unchecked,
    /** Whether there is anything to say. */
    waits:
      spaces.length > 0 ||
      unchecked > 0 ||
      toFinish > 0 ||
      finishing.isError ||
      unfinished.length > 0 ||
      agentNote !== null,
  };
}

/**
 * Works the owner work out again once a follow lands. For the list of
 * spaces alone, which is always there: from each screen that shows the
 * work, one follow would start it once for each.
 */
export function useOwnerWorkFollows(
  tools: PagesTools,
  { data, error }: ReturnType<typeof useOwnerWork>['read'],
) {
  const { ctx, library } = tools;
  const online = useLive(tools);
  // What lookups follow lands in the session's record as it goes: read again
  // every few seconds, as the web reads it, to hear of a change.
  const follows = useQuery({
    queryKey: [...WORK, 'follows'],
    queryFn: () => followsNow(library.owner.followsOf(ctx)),
    refetchInterval: 3_000,
    enabled: online,
  });
  const queries = useQueryClient();
  const workedOut =
    data?.followed ??
    (typeof error === 'object' && error !== null ? failedUnder.get(error) : undefined);
  useEffect(() => {
    if (follows.data === undefined || workedOut === undefined || follows.data === workedOut) return;
    void queries.invalidateQueries({ queryKey: [...WORK, 'spaces'] });
  }, [follows.data, workedOut, queries]);
}

/** The card, at the top of the spaces: `useOwnerWork`'s `work`, until it is dismissed. */
export function PendingOwnerWork({
  tools,
  navigation,
  work,
  onDismiss,
}: {
  tools: PagesTools;
  navigation: NativeStackNavigationProp<PagesParams, 'Places'>;
  work: ReturnType<typeof useOwnerWork>;
  onDismiss: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { words, ctx } = tools;
  const w = words.ownerWork;
  const { finishing, agentNote, unfinished, toFinish, spaces, unchecked } = work;
  // The Agents screen is the You tab's; Back there comes to the You tab.
  const tabs = useNavigation<NavigationProp<ParamListBase>>();
  const person = usePeople(
    tools,
    spaces.flatMap((s) => s.addAgain.map((o) => o.identity.id)),
  );
  if (!work.waits) return null;
  return (
    <View
      style={[styles.note, { marginBottom: 12 }]}
      testID="owner-work"
      accessibilityLiveRegion="polite"
    >
      <View style={styles.stack}>
        <View style={styles.row}>
          <View style={styles.rowText}>
            <Text style={styles.heading} accessibilityRole="header">
              {w.waitingTitle}
            </Text>
          </View>
          <SmallButton
            testID="owner-work-dismiss"
            label="×"
            accessibilityLabel={w.dismiss}
            onPress={onDismiss}
          />
        </View>
        {finishing.isError && (
          // Not counted: Finish works it out again, as does Try again.
          <View style={styles.buttons}>
            <Text style={[styles.line, { flex: 1 }]}>{w.afterFailedCheck}</Text>
            <SmallButton
              testID="owner-work-finish-again"
              label={w.tryAgain}
              onPress={() => void finishing.refetch()}
            />
          </View>
        )}
        {toFinish > 0 && (
          <View style={styles.buttons}>
            <Text style={[styles.line, { flex: 1 }]}>
              {filled(w.toFinish, { count: String(toFinish) })}
            </Text>
            <SmallButton
              testID="owner-work-finish"
              label={w.finish}
              onPress={() => navigation.push('FinishRotation')}
            />
          </View>
        )}
        {spaces.map(({ spaceId, name, work: kinds, addAgain }) => {
          const title = name ?? w.aSpace;
          const confirming = kinds.includes('confirm-owner');
          return (
            <View key={spaceId} style={styles.stack} testID={`owner-work-${spaceId}`}>
              <Text style={styles.line}>
                <Text
                  style={[styles.bold, { color: colors.primary }]}
                  accessibilityRole="link"
                  onPress={() => {
                    if (confirming) {
                      // Asks again, even if the person put the question off.
                      askAgain(ctx, spaceId);
                      navigation.push('Space', { spaceId, folderId: null });
                    } else navigation.push('Members', { spaceId });
                  }}
                >
                  {named(title)}
                </Text>
                {workList(w, kinds)}
              </Text>
              {(addAgain.length > 0 || kinds.includes('give-access')) && (
                <View style={styles.buttons}>
                  {addAgain.map((owner) => {
                    // As this person's contacts name them (section 8.2).
                    const who = person(owner.identity.id);
                    return (
                      <SmallButton
                        key={owner.identity.id}
                        testID={`owner-work-add-again-${owner.identity.id}`}
                        label={filled(w.addAgainNamed, {
                          name: named(who.name),
                        })}
                        onPress={() =>
                          navigation.push('Members', {
                            spaceId,
                            start: { kind: 'add-again', ownerId: owner.identity.id as IdentityId },
                          })
                        }
                      />
                    );
                  })}
                  {kinds.includes('give-access') && (
                    <SmallButton
                      testID={`owner-work-give-${spaceId}`}
                      label={w.give}
                      onPress={() => navigation.push('GiveAccess', { spaceId })}
                    />
                  )}
                </View>
              )}
            </View>
          );
        })}
        {unfinished.map((name, index) => (
          <Text key={index} style={styles.line} testID="owner-work-unfinished">
            {filled(words.agentWork.unfinished, { name: named(name) })}
          </Text>
        ))}
        {agentNote !== null && (
          <Text style={styles.line} testID="owner-work-agents">
            <Text
              style={[styles.bold, { color: colors.primary }]}
              accessibilityRole="link"
              onPress={() => tabs.navigate('You', { screen: 'Agents', initial: false })}
            >
              {words.agentWork.agents}
            </Text>
            {filled(words.agentWork.note, { note: agentNote })}
          </Text>
        )}
        {unchecked > 0 && (
          <Text style={styles.muted}>
            {unchecked === 1 ? w.uncheckedOne : filled(w.unchecked, { count: String(unchecked) })}
          </Text>
        )}
      </View>
    </View>
  );
}
