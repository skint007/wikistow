// The parts the phone's sharing screens are drawn with (#1260, #1261), as
// the web's sharing dialogs have them (`packages/ui/src/sharing`): the
// person finder, the key-change warning, a key rotation's or a grant's
// confirmation, and the access choice. Each works its change out with the
// client's own operations, and sends nothing until the owner confirms.
import { Ionicons } from '@expo/vector-icons';
import { usePreventRemove } from '@react-navigation/native';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  DirectoryEntry,
  groupOperations,
  Lookup,
  Person,
  RotationOffer,
  RotationPlan,
  ShareId,
  SpaceId,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import {
  ACCESSES,
  accessOf,
  isStale,
  needsKeyReview as needsReview,
  raisable,
  tickedRole,
  standingFrom,
  type Access,
  type OwnerStanding,
} from '@wikistow/client/sharing-model';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type ComponentRef,
  type Ref,
} from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  findNodeHandle,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { shown, type Tree } from '../pages';
import {
  accessLabel,
  changeLine,
  finder,
  groupName,
  named,
  personNames,
  refusalOf,
  sharingMessage,
  shareNameById,
  submitted,
  type GroupChoice,
} from '../sharing';
import { space, themed, useColors } from '../theme';
import { filled, type Words } from '../words';
import { Button, Problem } from './parts';
import { live, refusal, treeOptions, type PagesTools } from './PagesTab';
import {
  noteOwnerRefused,
  onOwnerRefused,
  ownerRefusedAt,
  ownerWaits,
  onSpaceRefusals,
  onTreeServed,
  spaceDrops,
  spaceRefused,
  spaceRefusalCount,
  treeServedCount,
} from '../space-refusals';
import { LabelledField } from './settings-parts';
import { ownerWorkChanged } from './PendingOwnerWork';

type SharingWords = Words['sharing'];

/** Whether the phone is online and its session confirmed, as it changes. */
export function useLive(tools: PagesTools): boolean {
  const { connection } = tools;
  const online = useSyncExternalStore(connection.subscribe, () => connection.get().online);
  return online && !tools.ctx.unconfirmed;
}

/**
 * A space's tree, as the Pages tab loads it (`treeOptions`): the name of
 * each share and folder, and whether the space's own name opened.
 */
export const treeKey = (spaceId: SpaceId) => ['tree', spaceId];

/**
 * What the screen of a space's owner does with an error a step met (#1354):
 * a refusal, from the server, of a read or change the step made closes the
 * step as the gate does, rather than saying it as an ordinary error. Given
 * by `useSpaceGate`'s screens; elsewhere, none.
 */
export const OwnerRefusals = createContext<((error: unknown) => boolean) | null>(null);

/**
 * A sharing read: asked afresh each time a screen shows it, as the web's
 * dialogs read who has access when they open, and the server having ended
 * the session signs the phone out, as the Pages tab's lists do.
 */
export function useSharingQuery<T>(
  tools: PagesTools,
  options: {
    queryKey: unknown[];
    queryFn: () => Promise<T>;
    enabled?: boolean;
    staleTime?: number;
    gcTime?: number;
  },
) {
  const query = useQuery({ staleTime: 0, ...options });
  useSignedOutOn(tools, query.error);
  // On an owner's screen of the space, a refusal of what it reads, a step's
  // preview included, closes the step there as the gate does (#1354).
  const refusedHere = use(OwnerRefusals);
  const { error } = query;
  useEffect(() => {
    if (error) refusedHere?.(error);
  }, [error, refusedHere]);
  return query;
}

/** Sign the phone out when `error` is the server saying the session ended. */
export function useSignedOutOn(tools: PagesTools, error: unknown) {
  const out = error instanceof ApiError && error.code === 'unauthenticated';
  const { signedOut } = tools;
  useEffect(() => {
    if (out) signedOut();
  }, [out, signedOut]);
}

/**
 * `read`, an owner's read of the space. Refused, the space's screens are
 * told (#1354, `noteOwnerRefused`): they hide what only an owner sees until
 * a newer tree says what this person is in the space. It marks nothing.
 */
async function ownerRead<T>(
  tools: PagesTools,
  spaceId: SpaceId,
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (refusal(error)) noteOwnerRefused(tools.ctx, spaceId);
    throw error;
  }
}

/** The space's keys as this app sees them, for its owners: who they are, and who added this one. */
export function useSpaceKeys(
  tools: PagesTools,
  spaceId: SpaceId,
  enabled: boolean,
  /** Only look at what another part of the screen reads; `refetch` still reads it. */
  { observeOnly = false }: { observeOnly?: boolean } = {},
) {
  const online = useLive(tools);
  const { ctx, library } = tools;
  return useSharingQuery(tools, {
    queryKey: ['sharing', 'keys', spaceId],
    queryFn: () =>
      ownerRead(tools, spaceId, () => library.sharing.spaceKeys(ctx, spaceId, { refresh: true })),
    enabled: enabled && online && !observeOnly,
  });
}

/**
 * Where this person stands as an owner of the space, as the web's
 * `useOwnerStanding`: from the tree's role, then the check for an owner
 * who added them that they haven't confirmed (`standingFrom`). Owner
 * controls show for `owner` only.
 */
export function useOwnerStanding(
  tools: PagesTools,
  spaceId: SpaceId,
  tree: Tree | undefined,
): OwnerStanding {
  const owner = tree?.space?.role === 'owner';
  const keys = useSpaceKeys(tools, spaceId, owner);
  if (!owner) return null;
  const { status, error, data } = keys;
  return standingFrom({
    status,
    error,
    data: data ? tools.library.sharing.adderToConfirm(tools.ctx, data) : undefined,
  });
}

/**
 * Whether the server refused the space to this person since its last
 * answer (#1354, `space-refusals.ts`), as after another owner removed them:
 * an owner's screens of it show nothing of it then, but say so.
 */
export function useSpaceRefused(tools: PagesTools, spaceId: SpaceId): boolean {
  useSyncExternalStore(onSpaceRefusals, spaceRefusalCount);
  return spaceRefused(tools.ctx, spaceId);
}

/**
 * What an owner's screen of a space does as the server refuses it to this
 * person (#1354). Two things hide what it showed:
 * - `refused`: the space's tree was refused (`space-refusals.ts`), as after
 *   another owner removed this person or the space was deleted. The screen
 *   says the space is gone. Only a tree the server gives to a read asked
 *   after that lifts it.
 * - `unconfirmed`: an owner's read of the space was refused here, its keys,
 *   shares or groups, or one inside a step (`OwnerRefusals`). What only an
 *   owner sees hides until a tree the server gives to a read asked after
 *   that, which says what this person is in the space. The tree is asked
 *   again for it, only once no read of it is under way, which it never
 *   cancels. It touches nothing of the space's mark.
 * As either comes, `drop` lets go of everything under way or said there,
 * its steps, notices and sheets. Nothing navigates: Back leaves.
 * `guard` wraps a setter of what the screen does or says: it takes effect
 * only while neither stands, and only for work started since the latest
 * drop, so a step finishing after one, access back or not, starts or says
 * nothing. `onRefusal` is what the screen gives its steps (`OwnerRefusals`).
 */
export function useSpaceGate(tools: PagesTools, spaceId: SpaceId, drop: () => void) {
  const { ctx } = tools;
  const refused = useSpaceRefused(tools, spaceId);
  const tree = useQuery(treeOptions(tools, spaceId));
  useSyncExternalStore(onTreeServed, treeServedCount);
  // Drawn again as an owner's read of the space is refused, here or before
  // this screen opened, which it waits on too.
  const [, setOwnerRefusals] = useState(0);
  const unconfirmed = ownerWaits(ctx, spaceId);
  const waitingSince = unconfirmed ? ownerRefusedAt(ctx, spaceId) : 0;
  // This screen's own drops, counted as each comes, before React draws.
  const ownDrops = useRef(0);
  const dropsNow = () => spaceDrops(ctx, spaceId) + ownDrops.current;
  const drops = dropsNow();
  const dropNow = useRef(drop);
  dropNow.current = drop;
  useEffect(() => {
    if (refused) dropNow.current();
  }, [refused]);
  useEffect(
    () =>
      onOwnerRefused((session, space) => {
        if (session !== ctx || space !== spaceId) return;
        ownDrops.current += 1;
        setOwnerRefusals((count) => count + 1);
        dropNow.current();
      }),
    [ctx, spaceId],
  );
  // The tree asked again once for each refusal, when no read of it runs,
  // never cancelling one another screen of the space started meanwhile.
  const askedFor = useRef(0);
  const idle = tree.fetchStatus === 'idle';
  const { refetch } = tree;
  useEffect(() => {
    if (!waitingSince || !idle || askedFor.current === waitingSince) return;
    askedFor.current = waitingSince;
    void refetch({ cancelRefetch: false });
  }, [waitingSince, idle, refetch]);
  const onRefusal = useCallback(
    (error: unknown) => {
      if (!refusal(error)) return false;
      noteOwnerRefused(ctx, spaceId);
      return true;
    },
    [ctx, spaceId],
  );
  // As things stand now, not as last drawn: a refusal heard since the step
  // began counts at once, even before React draws it.
  const guard =
    <A extends unknown[]>(set: (...args: A) => void) =>
    (...args: A) => {
      if (spaceRefused(ctx, spaceId) || ownerWaits(ctx, spaceId) || dropsNow() !== drops) return;
      set(...args);
    };
  return { refused, unconfirmed, guard, onRefusal };
}

/**
 * What an owner's screen of a space shows in place of what only an owner
 * sees while that waits for a newer tree (`useSpaceGate`'s `unconfirmed`):
 * that it is loading, or why the tree didn't come, with Try again.
 */
export function OwnerUnconfirmed({ tools, spaceId }: { tools: PagesTools; spaceId: SpaceId }) {
  const styles = useStyles();
  const { words, library } = tools;
  const w = words.sharing;
  const tree = useQuery(treeOptions(tools, spaceId));
  if (tree.isFetching || !tree.error) return <Working label={w.loading} />;
  return (
    <>
      <Problem>{sharingMessage(w, tree.error, library.sharing)}</Problem>
      <View style={styles.buttons}>
        <Button
          testID="owner-unconfirmed-again"
          label={words.ownerWork.tryAgain}
          onPress={() => void tree.refetch({ cancelRefetch: false })}
        />
      </View>
    </>
  );
}

/** What an owner's screen of a space shows once the server refused the space (#1354). */
export function SpaceRefused({ tools }: { tools: PagesTools }) {
  return (
    <View testID="space-refused">
      <Problem>{tools.words.sharing.spaceRefused}</Problem>
    </View>
  );
}

/** A space's shares and their members, for its owners. */
export function useShares(tools: PagesTools, spaceId: SpaceId, enabled: boolean) {
  const online = useLive(tools);
  return useSharingQuery(tools, {
    queryKey: ['sharing', 'shares', spaceId],
    queryFn: () =>
      ownerRead(tools, spaceId, () => tools.library.sharing.listShares(tools.ctx, spaceId)),
    enabled: enabled && online,
  });
}

/** A space's groups, shares and direct grants, for its owners: for showing only. */
export function useGroups(tools: PagesTools, spaceId: SpaceId, enabled: boolean) {
  const online = useLive(tools);
  return useSharingQuery(tools, {
    queryKey: ['sharing', 'groups', spaceId],
    queryFn: () =>
      ownerRead(tools, spaceId, () => tools.library.sharing.loadGroups(tools.ctx, spaceId)),
    enabled: enabled && online,
  });
}

/** How `describePerson` names someone, in the phone's words. */
export function describer(tools: PagesTools) {
  const names = personNames(tools.words.sharing);
  return (id: string, entry: DirectoryEntry | Lookup | null) =>
    tools.library.sharing.describePerson(
      tools.ctx,
      id,
      entry,
      entry && 'foundBy' in entry ? entry.foundBy : null,
      names,
    );
}

/** The people with these identity IDs, by ID, as `describePerson` names them. */
export function usePeople(tools: PagesTools, ids: readonly string[]) {
  const unique = [...new Set(ids)].sort();
  const online = useLive(tools);
  const describe = describer(tools);
  const query = useSharingQuery(tools, {
    queryKey: ['sharing', 'people', ...unique],
    queryFn: async () => {
      const entries = await tools.library.sharing.lookupPeople(tools.ctx, unique);
      return new Map<string, DirectoryEntry>(entries.map((e) => [e.identity.id, e]));
    },
    enabled: online && unique.length > 0,
  });
  // Named afresh each time, as pins change when a key is confirmed.
  return (id: string): Person => describe(id, query.data?.get(id) ?? null);
}

/**
 * Everything that shows who has access loads again after a change, as the
 * web's `refreshAccess`, and what the phone keeps follows: a page whose
 * access went is let go of, one shared is kept.
 */
export async function refreshAccess(
  queries: QueryClient,
  tools: PagesTools,
  /** The space whose access changed, kept anew; null for a change of whom the phone trusts. */
  spaceId: SpaceId | null,
) {
  tools.ctx.revisions.clear();
  if (spaceId) tools.keepSpace(spaceId);
  // A read of the tree's owner check under way began before the change: given
  // up, so its answer doesn't count as fresh (`useOwnerActs`).
  await queries.cancelQueries({ queryKey: ['adder-to-confirm'] });
  await Promise.all([
    // Not the server's list of people, which a change of access leaves as it
    // is, and which the web keeps its minute, as the server limits its reads.
    queries.invalidateQueries({
      predicate: ({ queryKey }) => queryKey[0] === 'sharing' && queryKey[1] !== 'server-people',
    }),
    // The tree's own owner check (`useOwnerActs`), which confirming who added you changes.
    ...[['tree'], ['spaces'], ['shared'], ['page'], ['adder-to-confirm']].map((queryKey) =>
      queries.invalidateQueries({ queryKey }),
    ),
    // Worked out again once the spaces show again (`PendingOwnerWork`).
    ownerWorkChanged(queries),
    // What the person's agents reach (#1266), which a group or share change
    // moves: any read still running began before it, so it is given up first.
    ...[
      ['agents', 'list'],
      ['agents', 'groups'],
    ].map(async (queryKey) => {
      await queries.cancelQueries({ queryKey });
      await queries.invalidateQueries({ queryKey });
    }),
  ]);
}

/**
 * Work that changes access, one at a time, as the web's `useAction`: busy
 * while it runs, then what failed, in the phone's words. It needs the
 * server; offline, it says so and sends nothing. The server having ended
 * the session signs the phone out.
 */
export function useAction(tools: PagesTools, message?: (error: unknown) => string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const say =
    message ?? ((e: unknown) => sharingMessage(tools.words.sharing, e, tools.library.sharing));
  // A refusal on an owner's screen of the space closes the step there (#1354).
  const refusedHere = use(OwnerRefusals);
  const run = async (work: () => Promise<void>) => {
    if (running.current) return;
    if (!live(tools)) {
      setError(tools.words.pagePublish.needsConnection);
      return;
    }
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'unauthenticated') {
        tools.signedOut();
        return;
      }
      if (refusedHere?.(caught)) return;
      if (mounted.current) setError(say(caught));
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

/**
 * The screen stays while work runs that the owner was told to keep open,
 * as the web's dialog holds open: going back, by the header, the system's
 * back or a swipe, waits until it is done. `hold` is what each part tells
 * (`useHolding`), counted, so a part gone while busy lets go with it.
 */
export function useHoldOpen() {
  return useHoldScreen().hold;
}

/**
 * `useHoldOpen`, with `whenFree`: what to do once nothing holds the screen
 * any more, such as leaving it after the work that held it, which a hold
 * still counted would refuse.
 */
export function useHoldScreen() {
  const [holds, setHolds] = useState(0);
  usePreventRemove(holds > 0, () => {});
  const hold = useCallback((on: boolean) => setHolds((n) => Math.max(0, n + (on ? 1 : -1))), []);
  const [after, setAfter] = useState<{ run: () => void } | null>(null);
  useEffect(() => {
    if (holds > 0 || !after) return;
    setAfter(null);
    after.run();
  }, [holds, after]);
  const whenFree = useCallback((run: () => void) => setAfter({ run }), []);
  return { hold, whenFree };
}

/** An agent as the access lists name it: this person's own name for it, or the server's in quotes, shown safely. */
export function agentLabelOf(tools: PagesTools, agent: { agentId: string; name: string }) {
  const own = tools.library.agentLabelName(
    agent.agentId,
    tools.ctx.contacts.book.payloads.shared.agents,
  );
  return own !== null
    ? shown(own)
    : filled(tools.words.sharing.agentQuoted, { name: shown(agent.name) });
}

/** Hold the screen open while `busy` (`useHoldOpen`), letting go when done or gone. */
export function useHolding(hold: ((on: boolean) => void) | undefined, busy: boolean) {
  useEffect(() => {
    if (!busy || !hold) return;
    hold(true);
    return () => hold(false);
  }, [busy, hold]);
}

/**
 * Brings the screen's top into view, where a sharing step's notices show,
 * as when access changed meanwhile and the plan was worked out again.
 */
export const ToTop = createContext<(() => void) | null>(null);

/**
 * A notice that replaced what was being looked over: brought into view,
 * with screen-reader focus, as the web's dialog shows it at its top.
 */
function Noticed({ notice }: { notice: Notice | null }) {
  const styles = useStyles();
  const toTop = use(ToTop);
  const line = useRef<ComponentRef<typeof Text>>(null);
  useEffect(() => {
    if (!notice) return;
    toTop?.();
    const node = line.current && findNodeHandle(line.current);
    if (node) AccessibilityInfo.setAccessibilityFocus(node);
    // Each notice afresh, though its words are the same as the last one's.
  }, [notice, toTop]);
  if (!notice) return null;
  return (
    <Text
      ref={line}
      style={[styles.line, styles.bold]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      {notice.text}
    </Text>
  );
}

/** A notice as shown, one object for each time it is given, so the same words count again. */
type Notice = { text: string };

/** The step's notice, set anew each time it is given (`Noticed`). */
function useNotice() {
  const [notice, setNotice] = useState<Notice | null>(null);
  const say = useCallback((text: string | null) => setNotice(text === null ? null : { text }), []);
  return [notice, say] as const;
}

/** A choice in a sheet: its label, and what it does once the sheet has gone. */
export type Choice = { id: string; label: string; destructive?: boolean; run: () => void };

/**
 * A sheet of choices from the bottom, as the page's "…" menu
 * (`PageBar`): what is chosen runs once the sheet has gone, as iOS shows
 * nothing else while a sheet is closing.
 */
export function useSheet(
  words: Words,
): [ReactNode, (title: string, choices: Choice[]) => void, () => void] {
  const styles = useStyles();
  const [open, setOpen] = useState<{ title: string; choices: Choice[] } | null>(null);
  const [visible, setVisible] = useState(false);
  const chosen = useRef<Choice | null>(null);
  const runChosen = useCallback(() => {
    const picked = chosen.current;
    chosen.current = null;
    setOpen(null);
    picked?.run();
  }, []);
  useEffect(() => {
    if (!visible && Platform.OS !== 'ios' && open) runChosen();
  }, [visible, open, runChosen]);
  const show = useCallback((title: string, choices: Choice[]) => {
    chosen.current = null;
    setOpen({ title, choices });
    setVisible(true);
  }, []);
  // Closed with nothing chosen, a choice tapped and not run yet included (#1354).
  const close = useCallback(() => {
    chosen.current = null;
    setVisible(false);
    setOpen(null);
  }, []);
  const element = (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={() => setVisible(false)}
      onDismiss={runChosen}
    >
      <Pressable style={styles.backdrop} accessible={false} onPress={() => setVisible(false)} />
      <View style={styles.sheet} accessibilityRole="menu" testID="sharing-sheet">
        <ScrollView>
          {open?.title ? <Text style={styles.sheetTitle}>{open.title}</Text> : null}
          {open?.choices.map((choice) => (
            <Pressable
              key={choice.id}
              testID={`sharing-choice-${choice.id}`}
              accessibilityRole="menuitem"
              onPress={() => {
                chosen.current = choice;
                setVisible(false);
              }}
              style={({ pressed }) => [styles.sheetRow, pressed && styles.pressedRow]}
            >
              <Text style={[styles.sheetLabel, choice.destructive && styles.destructive]}>
                {choice.label}
              </Text>
            </Pressable>
          ))}
          <Pressable
            testID="sharing-sheet-cancel"
            accessibilityRole="button"
            onPress={() => setVisible(false)}
            style={({ pressed }) => [styles.sheetRow, styles.cancel, pressed && styles.pressedRow]}
          >
            <Text style={styles.cancelLabel}>{words.edit.cancel}</Text>
          </Pressable>
        </ScrollView>
      </View>
    </Modal>
  );
  return [element, show, close];
}

/** The access choice, as the web's `AccessSelect`: its value, and a sheet to change it. */
export function AccessChoice({
  words,
  value,
  onChange,
  disabled = false,
  label,
  testID,
  sheet,
}: {
  words: Words;
  value: Access;
  onChange: (access: Access) => void;
  disabled?: boolean;
  /** What a screen reader says it is for, as "Access for Fern". */
  label: string;
  testID: string;
  sheet: (title: string, choices: Choice[]) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const w = words.sharing;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${accessLabel(w, value)}`}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() =>
        sheet(
          label,
          ACCESSES.map((access) => ({
            id: `${testID}-${access}`,
            label: access === value ? `✓ ${accessLabel(w, access)}` : accessLabel(w, access),
            run: () => onChange(access),
          })),
        )
      }
      style={({ pressed }) => [styles.access, (pressed || disabled) && styles.dimmed]}
    >
      <Text style={styles.accessLabel}>{accessLabel(w, value)}</Text>
      <Ionicons name="chevron-down" size={14} color={colors.primary} />
    </Pressable>
  );
}

/** A heading inside a sharing screen. */
export function Heading({
  children,
  ref,
}: {
  children: ReactNode;
  ref?: Ref<ComponentRef<typeof Text>>;
}) {
  const styles = useStyles();
  return (
    <Text ref={ref} style={styles.heading} accessibilityRole="header">
      {children}
    </Text>
  );
}

/** A plain line of text in a sharing screen, `muted` for the quieter ones. */
export function Line({
  children,
  muted = false,
  bold = false,
  testID,
}: {
  children: ReactNode;
  muted?: boolean;
  bold?: boolean;
  testID?: string;
}) {
  const styles = useStyles();
  return (
    <Text testID={testID} style={[styles.line, muted && styles.muted, bold && styles.bold]}>
      {children}
    </Text>
  );
}

/** Something that is done, or going on, said to a screen reader as it appears. */
export function Status({ children, testID }: { children: ReactNode; testID?: string }) {
  const styles = useStyles();
  return (
    <Text
      testID={testID}
      style={[styles.line, styles.bold]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      {children}
    </Text>
  );
}

/** A boxed note, as the web's muted panels: what someone gets, or what a change does. */
export function Note({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.note}>
      <Text style={styles.line}>{children}</Text>
    </View>
  );
}

/** "New", beside someone this app hasn't pinned yet, as the web's `NewMark`. */
export function NewMark({ words }: { words: Words }) {
  const styles = useStyles();
  return <Text style={styles.newMark}>{words.sharing.newMark}</Text>;
}

/**
 * One person in an access list: their label and email, `detail` under
 * them, then their controls, as the web's `PersonRow`.
 */
export function PersonRow({
  words,
  person,
  detail,
  children,
  testID,
}: {
  words: Words;
  person: Person;
  detail?: ReactNode;
  children?: ReactNode;
  testID?: string;
}) {
  const styles = useStyles();
  return (
    <View style={styles.row} testID={testID}>
      <View style={styles.rowText}>
        <View style={styles.nameLine}>
          <Text style={styles.name} numberOfLines={1}>
            {named(person.name)}
          </Text>
          {person.status === 'new' && <NewMark words={words} />}
        </View>
        {person.email ? (
          <Text style={styles.muted} numberOfLines={1}>
            {named(person.email)}
          </Text>
        ) : null}
        {detail ? <Text style={styles.small}>{detail}</Text> : null}
      </View>
      {children ? <View style={styles.controls}>{children}</View> : null}
    </View>
  );
}

/** A small button in a row, as the web's outline `xs` buttons. */
export function SmallButton({
  label,
  onPress,
  disabled = false,
  warn = false,
  testID,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  warn?: boolean;
  testID?: string;
  accessibilityLabel?: string;
}) {
  const styles = useStyles();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      {...(accessibilityLabel && { accessibilityLabel })}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => [styles.small_, (pressed || disabled) && styles.dimmed]}
    >
      <Text style={[styles.smallLabel, warn && styles.destructive]}>{label}</Text>
    </Pressable>
  );
}

/** What the owner decided about a changed key: only `confirmed` lets anything be sealed to it. */
export type KeyOutcome = 'confirmed' | 'declined' | 'cancelled';

/** Whether sharing with `person` waits on the key-change warning (section 8.4). */
export const needsKeyReview = needsReview;

/**
 * The key-change warning (protocol section 8.4), shown in place of the
 * screen's content, as the web's `useKeyReview`: `review(person)` shows it,
 * and resolves with what the owner decided. Nothing seals to them until
 * the owner confirms their new key; declining keeps it out for good, and
 * "Not now" decides nothing. Leaving the screen decides nothing either.
 */
export function useKeyReview(
  tools: PagesTools,
  /** Where it is asked, for `refreshAccess`; null where shares of several spaces show. */
  spaceId: SpaceId | null,
  hold?: (on: boolean) => void,
  /** Brings the screen's top into view, where the warning shows. */
  toTop?: () => void,
) {
  const [pending, setPending] = useState<{
    person: Person;
    resolve: (outcome: KeyOutcome) => void;
  } | null>(null);
  const open = useRef<((outcome: KeyOutcome) => void) | null>(null);
  useEffect(
    () => () => {
      open.current?.('cancelled');
      open.current = null;
    },
    [],
  );
  const review = useCallback(
    (person: Person) =>
      new Promise<KeyOutcome>((resolve) => {
        open.current?.('cancelled');
        open.current = resolve;
        setPending({ person, resolve });
      }),
    [],
  );
  // Only the review this panel was opened for: one cancelled since, as
  // when the space was refused (#1354), closes nothing a newer one opened.
  const close = (outcome: KeyOutcome) => {
    if (!pending || open.current !== pending.resolve) return;
    pending.resolve(outcome);
    open.current = null;
    setPending(null);
  };
  const panel = pending && (
    <KeyChangePanel
      tools={tools}
      spaceId={spaceId}
      person={pending.person}
      onClose={close}
      hold={hold}
      toTop={toTop}
    />
  );
  /** Closes the review open, if any, as cancelled. */
  const cancel = useCallback(() => {
    open.current?.('cancelled');
    open.current = null;
    setPending(null);
  }, []);
  return { panel, review, cancel };
}

function KeyChangePanel({
  tools,
  spaceId,
  person,
  onClose,
  hold,
  toTop,
}: {
  tools: PagesTools;
  spaceId: SpaceId | null;
  person: Person;
  onClose: (outcome: KeyOutcome) => void;
  hold: ((on: boolean) => void) | undefined;
  toTop: (() => void) | undefined;
}) {
  const styles = useStyles();
  const { words, library, ctx } = tools;
  const w = words.sharing;
  const queries = useQueryClient();
  const { busy, error, run } = useAction(tools);
  useHolding(hold, busy);
  // It takes the place of what was shown, so it is shown from its top, and
  // read out from its heading, as the web's takes focus.
  const heading = useRef<ComponentRef<typeof Text>>(null);
  useEffect(() => {
    toTop?.();
    const node = heading.current && findNodeHandle(heading.current);
    if (node) AccessibilityInfo.setAccessibilityFocus(node);
  }, []);
  const { entry } = person;
  const declined = person.status === 'declined';
  const decide = (outcome: 'confirmed' | 'declined') =>
    run(async () => {
      if (!entry) return;
      if (outcome === 'confirmed') await library.sharing.confirmKey(ctx, entry);
      else await library.sharing.declineKey(ctx, entry.identity);
      await refreshAccess(queries, tools, spaceId);
      onClose(outcome);
    });
  return (
    <View style={styles.stack} testID="key-change">
      <Heading ref={heading}>
        {filled(declined ? w.keyDeclinedTitle : w.keyChangedTitle, { name: named(person.name) })}
      </Heading>
      <Line muted>
        {`${declined ? w.keyDeclinedAbout : w.keyChangedAbout} ${filled(w.keyWhy, {
          name: named(person.name),
        })}`}
      </Line>
      <View style={styles.note}>
        {person.email ? (
          <>
            <Text style={styles.bold}>{w.email}</Text>
            <Text style={styles.line}>{named(person.email)}</Text>
          </>
        ) : null}
        {person.pinnedKey && !declined ? (
          <>
            <Text style={styles.bold}>{w.keyYouHad}</Text>
            <Text style={styles.mono} selectable>
              {library.sharing.fingerprint(person.pinnedKey)}
            </Text>
          </>
        ) : null}
        {entry ? (
          <>
            <Text style={styles.bold}>{w.newKey}</Text>
            <Text style={styles.mono} selectable testID="new-fingerprint">
              {library.sharing.fingerprint(entry.identity)}
            </Text>
          </>
        ) : null}
      </View>
      <Line muted>{w.untilConfirm}</Line>
      {error && <Problem>{error}</Problem>}
      <View style={styles.buttons}>
        <Button
          testID="key-confirm"
          label={w.confirmKey}
          busy={busy}
          onPress={() => void decide('confirmed')}
        />
        {!declined && (
          <Button
            testID="key-decline"
            quiet
            disabled={busy}
            label={w.declineKey}
            onPress={() => void decide('declined')}
          />
        )}
        <Button
          testID="key-not-now"
          quiet
          disabled={busy}
          label={w.notNow}
          onPress={() => onClose('cancelled')}
        />
      </View>
    </View>
  );
}

// Everyone on the server who could be shared with. A minute old is fresh
// enough: someone missing can still be found by their whole email.
function useServerPeople(tools: PagesTools) {
  const online = useLive(tools);
  return useSharingQuery(tools, {
    queryKey: ['sharing', 'server-people'],
    queryFn: () => tools.library.sharing.listPeople(tools.ctx),
    staleTime: 60_000,
    enabled: online,
  });
}

/** A person picked from the list or found by exact email, whose key may be sealed to. */
export type Found = { person: Person & { entry: Lookup }; access: Access };

/**
 * Pick someone from the people on the server, or find them by the exact
 * email of their account (protocol section 7.3), as the web's
 * `PersonFinder`: the field filters the list by name or email. Pinned
 * people show by their label, with Key changed where it applies; anyone
 * else by the directory's name and email, marked new. A key that differs
 * from the pin, or from the label of the email they were found by, is a
 * key change, which `review` must clear first. With `withAccess`, the
 * owner also picks their access; with `groups`, the space's groups whose
 * names hold what is typed are offered beside it.
 */
export function PersonFinder({
  tools,
  withAccess = true,
  exclude,
  submitLabel,
  review,
  onFound,
  groups = [],
  onGroup,
  sheet,
}: {
  tools: PagesTools;
  withAccess?: boolean;
  exclude?: (person: Person) => string | null;
  submitLabel: string;
  review: (person: Person) => Promise<KeyOutcome>;
  onFound: (found: Found) => void;
  groups?: readonly GroupChoice[];
  onGroup?: (groupId: GroupChoice['groupId'], access: Access) => void;
  sheet: (title: string, choices: Choice[]) => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { words, library } = tools;
  const w = words.sharing;
  const listing = useServerPeople(tools);
  const describe = describer(tools);
  // A refusal on an owner's screen of the space closes the step there (#1354).
  const refusedHere = use(OwnerRefusals);
  const [access, setAccess] = useState<Access>('reader');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One pick at a time, even for a second press before `busy` draws.
  const looking = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const excluded = (person: Person) => exclude?.(person) ?? null;
  const found = finder(
    w,
    listing.data,
    query,
    (lookup) => describe(lookup.identity.id, lookup),
    excluded,
    onGroup ? groups : [],
  );

  // `lookup`, once its person may be picked and any key change is confirmed.
  async function choose(lookup: Lookup) {
    const seen = () => describe(lookup.identity.id, lookup);
    let person = seen();
    const refusal = refusalOf(w, person, excluded);
    if (refusal) {
      setError(refusal);
      return;
    }
    if (needsKeyReview(person)) {
      if ((await review(person)) !== 'confirmed') {
        setError(filled(w.finderNotShared, { name: named(person.name) }));
        return;
      }
      person = seen();
    }
    const { entry } = person;
    if (entry) onFound({ person: { ...person, entry }, access });
  }

  async function pick(find: () => Promise<Lookup | null>) {
    if (looking.current) return;
    if (!live(tools)) {
      setError(words.pagePublish.needsConnection);
      return;
    }
    looking.current = true;
    setBusy(true);
    setError(null);
    try {
      const lookup = await find();
      // Left meanwhile, as by Cancel: nothing is picked, and no key review opens.
      if (lookup && mounted.current) await choose(lookup);
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'unauthenticated') {
        tools.signedOut();
        return;
      }
      if (refusedHere?.(caught)) return;
      setError(sharingMessage(w, caught, library.sharing));
    } finally {
      looking.current = false;
      setBusy(false);
    }
  }

  const submit = () => {
    const outcome = submitted(w, query, found, listing.data, library.sharing.normalizeEmail);
    switch (outcome.kind) {
      case 'none':
        return;
      case 'group':
        onGroup?.(outcome.group.groupId, access);
        return;
      case 'say':
        setError(outcome.message);
        return;
      case 'pick':
        void pick(async () => outcome.lookup);
        return;
      case 'lookup':
        void pick(async () => {
          const lookup = await library.sharing.findPerson(tools.ctx, outcome.email);
          if (!lookup) setError(w.finderNoEmail);
          return lookup;
        });
    }
  };

  return (
    <View style={styles.stack}>
      <LabelledField
        testID="finder-query"
        label={onGroup && groups.length > 0 ? w.finderLabelGroups : w.finderLabel}
        placeholder={w.finderPlaceholder}
        value={query}
        onChangeText={setQuery}
        keyboardType="email-address"
        returnKeyType="next"
        onSubmitEditing={submit}
      />
      <View style={styles.buttons}>
        {withAccess && (
          <AccessChoice
            testID="finder-access"
            words={words}
            value={access}
            onChange={setAccess}
            label={w.access}
            sheet={sheet}
          />
        )}
        <Button
          testID="finder-next"
          label={busy ? w.looking : submitLabel}
          busy={busy}
          onPress={submit}
        />
      </View>
      {error && <Problem>{error}</Problem>}
      {found.groups.length > 0 && (
        <View style={styles.chips} accessibilityLabel={w.groups}>
          {found.groups.map((group) => (
            <Pressable
              key={group.groupId}
              testID={`finder-group-${group.groupId}`}
              accessibilityRole="button"
              disabled={busy}
              onPress={() => onGroup?.(group.groupId, access)}
              style={({ pressed }) => [styles.chip, (pressed || busy) && styles.dimmed]}
            >
              <Ionicons name="people-outline" size={16} color={colors.primary} />
              <Text style={styles.chipLabel}>{named(group.name)}</Text>
              <Text style={styles.muted}>
                {filled(w.peopleCount, { count: String(group.people) })}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {listing.isError ? (
        <Line muted>{w.finderListFailed}</Line>
      ) : (
        <View accessibilityLabel={w.peopleList}>
          {found.people.map((person) => {
            const entry = person.entry;
            const off = busy || person.refusal !== null;
            return (
              <Pressable
                key={person.id}
                testID={`finder-person-${person.id}`}
                accessibilityRole="button"
                accessibilityState={{ disabled: off }}
                disabled={off}
                onPress={entry ? () => void pick(async () => entry) : undefined}
                style={({ pressed }) => [styles.pick, pressed && styles.pressedRow]}
              >
                <View style={styles.nameLine}>
                  <Text style={person.refusal ? styles.muted : styles.name} numberOfLines={1}>
                    {named(person.name)}
                  </Text>
                  {needsKeyReview(person) ? (
                    <Text style={[styles.small, styles.destructive]}>{w.keyChanged}</Text>
                  ) : person.status === 'new' ? (
                    <NewMark words={words} />
                  ) : null}
                </View>
                {person.email ? (
                  <Text style={styles.small} numberOfLines={1}>
                    {named(person.email)}
                  </Text>
                ) : null}
                {person.refusal ? <Text style={styles.small}>{person.refusal}</Text> : null}
              </Pressable>
            );
          })}
          {found.withoutVault.map((account) => (
            <View key={account.email} style={styles.pick}>
              <Text style={styles.muted} numberOfLines={1}>
                {named(account.name)}
              </Text>
              <Text style={styles.small} numberOfLines={1}>
                {named(account.email)}
              </Text>
              <Text style={styles.small}>{w.finderNoVaultYet}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

/** One share's rotation, with the name the owner knows the share by. */
export type LabelledPlan = { label: string; plan: RotationPlan };

/**
 * Who keeps each share after a key rotation, and who doesn't, by name
 * (protocol section 7.5), for the owner to confirm, as the web's
 * `RotationReview`. The people kept come from keys this app verified,
 * never from the server's list alone.
 */
function RotationReview({
  tools,
  plans,
  ownerIds,
  busy,
  onReviewKey,
  plain,
  ticks,
  onTick,
}: {
  tools: PagesTools;
  plans: readonly LabelledPlan[];
  /** Who owns each plan's space, shown as owners: one confirmation may rotate shares of several. */
  ownerIds: ReadonlySet<string> | ((spaceId: SpaceId) => ReadonlySet<string>);
  busy: boolean;
  onReviewKey: (person: Person) => void;
  plain: boolean;
  /** The offers ticked, with `onTick`: without it, offers are only listed as waiting. */
  ticks?: Ticks | undefined;
  onTick?: OnTick | undefined;
}) {
  const styles = useStyles();
  const { words } = tools;
  const w = words.sharing;
  const person = usePeople(
    tools,
    plans.flatMap(({ plan }) => [
      ...plan.remaining.map((r) => r.identity.id),
      ...plan.leftOut.map((l) => l.identityId),
    ]),
  );
  const [first] = plans;
  const ownersOf = (spaceId: SpaceId) =>
    typeof ownerIds === 'function' ? ownerIds(spaceId) : ownerIds;
  const leftOut: Record<RotationPlan['leftOut'][number]['reason'], string> = {
    'left-out': w.leftOutLeftOut,
    'key-changed': w.leftOutKeyChanged,
    'no-envelope': w.leftOutNoEnvelope,
    'unknown-key': w.leftOutUnknownKey,
    'old-key': w.leftOutOldKey,
    'replaced-keys': w.leftOutReplacedKeys,
  };
  return (
    <View style={styles.stack}>
      {plans.map(({ label, plan }) => (
        <View key={plan.shareId} style={styles.stack} testID={`rotation-${plan.shareId}`}>
          {(plain || plans.length > 1) && <Heading>{named(label)}</Heading>}
          <Line bold muted>
            {filled(w.keeps, { n: String(plan.remaining.length) })}
          </Line>
          {plan.remaining.map(({ identity, role }) => {
            const kept = person(identity.id);
            return (
              <PersonRow key={identity.id} words={words} person={kept}>
                <Text style={styles.muted}>
                  {ownersOf(plan.spaceId).has(identity.id) ? (
                    w.owner
                  ) : role === 'reader' ? (
                    plan.demoted.includes(identity.id) ? (
                      w.becomesReader
                    ) : (
                      w.reader
                    )
                  ) : (
                    <KeptAccess
                      tools={tools}
                      spaceId={plan.spaceId}
                      shareId={plan.shareId}
                      identityId={identity.id}
                      role={role}
                    />
                  )}
                </Text>
              </PersonRow>
            );
          })}
          {plan.leftOut.map(({ identityId, reason }) => {
            const left = person(identityId);
            const offer = plan.offers.find((o) => o.identityId === identityId);
            if (offer && onTick) {
              const raises = raisable(plan, offer);
              const tickedAs = tickedRole(plan, offer, ticks?.get(plan.shareId)?.get(identityId));
              // Ticked as the offer's role where an owner this app accepts
              // vouched for them, and as a reader where only an earlier key did.
              const ticksAs = offer.vouched && raises ? 'editor' : 'reader';
              return (
                <View key={identityId} style={styles.stack}>
                  <PersonRow
                    words={words}
                    person={left}
                    detail={
                      <Text style={tickedAs ? undefined : styles.destructive}>
                        {tickedAs
                          ? tickedAs === 'editor'
                            ? w.keepsEditor
                            : w.keepsReader
                          : leftOut[reason]}
                      </Text>
                    }
                  />
                  <Tickbox
                    testID={`tick-${plan.shareId}-${identityId}`}
                    label={offer.reason === 'old-key' ? w.tickOldKey : w.tickReplacedKeys}
                    a11y={filled(
                      offer.reason === 'old-key' ? w.tickForOldKey : w.tickForReplacedKeys,
                      {
                        name: named(left.name),
                      },
                    )}
                    checked={tickedAs !== null}
                    disabled={busy}
                    onChange={(on) => onTick(plan.shareId, offer, on ? ticksAs : null)}
                  />
                  {tickedAs && raises && (
                    <View style={styles.indent}>
                      <Tickbox
                        testID={`tick-editor-${plan.shareId}-${identityId}`}
                        label={w.asEditor}
                        a11y={filled(w.asEditorFor, { name: named(left.name) })}
                        checked={tickedAs === 'editor'}
                        disabled={busy}
                        onChange={(on) => onTick(plan.shareId, offer, on ? 'editor' : 'reader')}
                      />
                    </View>
                  )}
                </View>
              );
            }
            return (
              <PersonRow
                key={identityId}
                words={words}
                person={left}
                detail={<Text style={styles.destructive}>{leftOut[reason]}</Text>}
              >
                {reason === 'key-changed' && left.entry && (
                  <SmallButton
                    testID={`review-key-${identityId}`}
                    label={w.reviewKey}
                    disabled={busy}
                    onPress={() => onReviewKey(left)}
                  />
                )}
              </PersonRow>
            );
          })}
        </View>
      ))}
      {!plain && (
        <Line muted>
          {`${
            plans.length > 1
              ? w.eachGetsNew
              : filled(w.oneGetsNew, { name: named(first?.label ?? '') })
          } ${w.losing}`}
        </Line>
      )}
    </View>
  );
}

/**
 * The access someone keeps in a rotation: publish rights don't change in
 * one, so the share's list says who has them, read in the plan's own space,
 * as one confirmation may rotate shares of several (finishing, #1262).
 */
function KeptAccess({
  tools,
  spaceId,
  shareId,
  identityId,
  role,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  shareId: ShareId;
  identityId: string;
  role: 'editor';
}) {
  const shares = useShares(tools, spaceId, true);
  const canPublish = !!shares.data
    ?.find((s) => s.shareId === shareId)
    ?.members.find((m) => m.identityId === identityId)?.canPublish;
  return <>{accessLabel(tools.words.sharing, accessOf({ role, canPublish }))}</>;
}

/**
 * Confirm a key rotation, or several (protocol section 7.5), as the web's
 * `RotationConfirm`: `make` works them out, the owner looks over who keeps
 * each share, and `apply` sends them. If someone else changed access
 * first, they are worked out again and shown again, never sent unseen.
 * Confirming a changed key from here works them out again too. With
 * nothing to rotate, `none` says why, and the owner can confirm only if
 * `confirmNone`. `summary` shows more of what was worked out.
 */
export function RotationConfirm<T>({
  tools,
  title,
  intro,
  confirmLabel,
  none,
  confirmNone = false,
  make,
  plansOf,
  summary,
  apply,
  ownerIds,
  review,
  onCancel,
  onDone,
  plain = false,
  onBusy,
  ticks,
  onTick,
  cancelLabel,
}: {
  tools: PagesTools;
  title?: string;
  intro?: string;
  confirmLabel: string;
  none: string;
  confirmNone?: boolean;
  make: () => Promise<T>;
  plansOf: (made: T) => LabelledPlan[];
  summary?: (made: T) => ReactNode;
  apply: (made: T) => Promise<void>;
  ownerIds: ReadonlySet<string> | ((spaceId: SpaceId) => ReadonlySet<string>);
  review: (person: Person) => Promise<KeyOutcome>;
  onCancel: () => void;
  onDone: () => Promise<void> | void;
  plain?: boolean;
  /** Hears while it works, for holding the screen open. */
  onBusy?: (busy: boolean) => void;
  /** Offers the owner ticked, and how a tick changes: without `onTick`, offers wait (section 4.6). */
  ticks?: Ticks;
  onTick?: OnTick;
  /** What it says while sending, instead of changing keys. */
  cancelLabel?: string;
}) {
  const styles = useStyles();
  const w = tools.words.sharing;
  const [made, setMade] = useState<{ value: T } | null>(null);
  const [notice, setNotice] = useNotice();
  const [sending, setSending] = useState(false);
  const { busy, error, run } = useAction(tools);
  useHolding(onBusy, busy);
  const remake = (next: string | null) =>
    run(async () => {
      setMade({ value: await make() });
      setNotice(next);
    });
  // Worked out once when shown; later only on request.
  useEffect(() => {
    void remake(null);
  }, []);
  const confirm = (current: T) =>
    run(async () => {
      setSending(true);
      try {
        await apply(current);
      } catch (caught) {
        if (!isStale(caught)) throw caught;
        setMade({ value: await make() });
        setNotice(w.rotationChanged);
        return;
      } finally {
        setSending(false);
      }
      await onDone();
    });
  const plans = made ? plansOf(made.value) : [];
  return (
    <View style={styles.stack} testID="rotation-confirm">
      {title ? <Heading>{title}</Heading> : null}
      {intro ? <Line>{intro}</Line> : null}
      <Noticed notice={notice} />
      {!made && !error && <Working label={w.rotationWorking} />}
      {made && summary?.(made.value)}
      {made && plans.length === 0 && <Line muted>{none}</Line>}
      {plans.length > 0 && (
        <RotationReview
          tools={tools}
          plans={plans}
          ownerIds={ownerIds}
          busy={busy}
          plain={plain}
          ticks={ticks}
          onTick={onTick}
          onReviewKey={(person) =>
            void review(person).then((outcome) => {
              if (outcome === 'confirmed') void remake(w.rotationKeyConfirmed);
            })
          }
        />
      )}
      {sending && <Status>{w.rotationChanging}</Status>}
      {error && <Problem>{error}</Problem>}
      <View style={styles.buttons}>
        <Button
          testID="rotation-go"
          label={confirmLabel}
          busy={busy && made !== null}
          disabled={busy || !made || (plans.length === 0 && !confirmNone)}
          onPress={() => made && void confirm(made.value)}
        />
        <Button
          testID="rotation-cancel"
          quiet
          disabled={busy}
          label={cancelLabel ?? w.cancel}
          onPress={onCancel}
        />
      </View>
    </View>
  );
}

/**
 * Confirm a change that gives access (protocol section 7.8), as the web's
 * `GrantConfirm`: `make` works it out when shown, and again if access
 * changed meanwhile; `review` shows what it gives, and nothing is sealed
 * until the owner confirms.
 */
export function GrantConfirm({
  tools,
  title,
  confirmLabel,
  make,
  review,
  apply,
  onCancel,
  onDone,
  onBusy,
}: {
  tools: PagesTools;
  title: string;
  confirmLabel: string;
  make: () => Promise<groupOperations.GroupChange>;
  review: (change: groupOperations.GroupChange) => ReactNode;
  apply: (change: groupOperations.GroupChange) => Promise<void>;
  onCancel: () => void;
  onDone: () => Promise<void> | void;
  onBusy?: (busy: boolean) => void;
}) {
  const styles = useStyles();
  const w = tools.words.sharing;
  const [change, setChange] = useState<groupOperations.GroupChange | null>(null);
  const [notice, setNotice] = useNotice();
  const [sending, setSending] = useState(false);
  const { busy, error, run } = useAction(tools);
  useHolding(onBusy, busy);
  useEffect(() => {
    void run(async () => setChange(await make()));
  }, []);
  const confirm = (current: groupOperations.GroupChange) =>
    run(async () => {
      setSending(true);
      try {
        await apply(current);
      } catch (caught) {
        if (!isStale(caught)) throw caught;
        setChange(await make());
        setNotice(w.grantChanged);
        return;
      } finally {
        setSending(false);
      }
      await onDone();
    });
  return (
    <View style={styles.stack} testID="grant-confirm">
      <Heading>{title}</Heading>
      <Noticed notice={notice} />
      {!change && !error && <Working label={w.grantWorking} />}
      {change && review(change)}
      {change && change.seals.length > 0 && <Note>{w.groupsHistory}</Note>}
      {sending && <Status>{w.sealing}</Status>}
      {error && <Problem>{error}</Problem>}
      <View style={styles.buttons}>
        <Button
          testID="grant-go"
          label={confirmLabel}
          busy={busy && change !== null}
          disabled={busy || !change}
          onPress={() => change && void confirm(change)}
        />
        <Button testID="grant-cancel" quiet disabled={busy} label={w.cancel} onPress={onCancel} />
      </View>
    </View>
  );
}

/**
 * What a change leaves each of `personIds` with in each of `shareIds`, by
 * folder, as the web's `ChangeReview`: their access and where it comes
 * from, whether keys are sealed to them now, whether they wait, or that
 * they have no access left.
 */
export function ChangeReview({
  tools,
  tree,
  change,
  shareIds,
  personIds,
}: {
  tools: PagesTools;
  tree: Tree | undefined;
  change: groupOperations.GroupChange;
  shareIds: readonly ShareId[];
  personIds: readonly string[];
}) {
  const styles = useStyles();
  const { words, library } = tools;
  const w = words.sharing;
  const person = usePeople(tools, personIds);
  const { after } = change;
  const listedShares = shareIds.filter((id) => after.shares.some((s) => s.shareId === id));
  if (listedShares.length === 0 || personIds.length === 0) return null;
  return (
    <View style={styles.stack} testID="change-review">
      {listedShares.map((shareId) => {
        const access = library.sharing.shareAccess(after, shareId);
        return (
          <View key={shareId} style={styles.stack}>
            <Line bold muted>
              {named(shareNameById(w, tree, shareId))}
            </Line>
            {personIds.map((id) => {
              const line = changeLine(
                w,
                change,
                shareId,
                id,
                access.people.find((p) => p.identityId === id),
              );
              return (
                <PersonRow
                  key={id}
                  words={words}
                  person={person(id)}
                  detail={
                    <Text style={line.warn ? styles.destructive : undefined}>{line.text}</Text>
                  }
                />
              );
            })}
          </View>
        );
      })}
    </View>
  );
}

/** The offers ticked in a review, by share and then person, with the role to give. */
export type Ticks = ReadonlyMap<string, ReadonlyMap<string, 'reader' | 'editor'>>;

/** How a tick changes: the offer's share, the offer, and the role, or null to untick. */
export type OnTick = (
  shareId: string,
  offer: RotationOffer,
  role: 'reader' | 'editor' | null,
) => void;

/** The ticks of one review, as the web's `useTicks`; `chosen` is what the plans still make. */
export function useTicks(tools: PagesTools) {
  const [ticks, setTicks] = useState<Ticks>(new Map());
  const onTick: OnTick = (shareId, offer, role) =>
    setTicks((current) => {
      const next = new Map(current);
      const share = new Map(next.get(shareId));
      if (role) share.set(offer.identityId, role);
      else share.delete(offer.identityId);
      next.set(shareId, share);
      return next;
    });
  const chosen = (plans: Parameters<typeof tools.library.sharing.chosenTicks>[1]) =>
    tools.library.sharing.chosenTicks(ticks, plans);
  return { ticks, onTick, chosen };
}

/** A tick for an offer in a review, as the web's checkbox. */
function Tickbox({
  label,
  a11y,
  checked,
  disabled,
  onChange,
  testID,
}: {
  label: string;
  a11y: string;
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
  testID: string;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="checkbox"
      accessibilityLabel={a11y}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={() => onChange(!checked)}
      style={({ pressed }) => [styles.tick, (pressed || disabled) && styles.dimmed]}
    >
      <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={22} color={colors.primary} />
      <Text style={styles.line}>{label}</Text>
    </Pressable>
  );
}

/** Being worked out, with what is being done. */
export function Working({ label }: { label: string }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.working} accessibilityRole="progressbar" accessibilityLabel={label}>
      <ActivityIndicator color={colors.primary} />
      <Text style={styles.muted}>{label}</Text>
    </View>
  );
}

/** A group as the finder offers it: by name, with how many people are in it. */
export const groupChoice = (
  words: SharingWords,
  group: groupOperations.Group,
  people: number,
): GroupChoice => ({ groupId: group.groupId, name: groupName(words, group), people });

/** The refusal of a change whose person the directory no longer lists. */
export const notListed = () => new ApiError(404, 'not-found', 'The directory no longer lists them');

export const useStyles = themed((colors) => ({
  screen: { padding: space.medium, gap: space.medium, paddingBottom: space.large * 2 },
  stack: { gap: space.small },
  heading: { fontSize: 18, fontWeight: '800', color: colors.foreground },
  line: { fontSize: 15, lineHeight: 21, color: colors.foreground },
  muted: { fontSize: 15, color: colors.muted },
  small: { fontSize: 13, color: colors.muted },
  bold: { fontWeight: '700' },
  mono: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 13,
    color: colors.foreground,
  },
  note: {
    gap: 4,
    padding: space.medium,
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
  },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small, alignItems: 'center' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowText: { flex: 1, gap: 2 },
  shrink: { flexShrink: 1 },
  nameLine: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  name: { fontSize: 16, fontWeight: '600', color: colors.foreground, flexShrink: 1 },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    maxWidth: '55%',
  },
  newMark: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.primary,
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: 8,
    paddingHorizontal: 5,
  },
  destructive: { color: colors.problem },
  dimmed: { opacity: 0.55 },
  access: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 36,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  accessLabel: { fontSize: 14, fontWeight: '700', color: colors.primary },
  small_: {
    minHeight: 32,
    justifyContent: 'center',
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  smallLabel: { fontSize: 13, fontWeight: '600', color: colors.primary },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 10,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  chipLabel: { fontSize: 14, fontWeight: '600', color: colors.foreground },
  pick: {
    paddingVertical: 10,
    gap: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  pressedRow: { backgroundColor: colors.card },
  tick: { flexDirection: 'row', alignItems: 'center', gap: space.small, minHeight: 40 },
  indent: { paddingLeft: space.large },
  working: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    paddingVertical: space.small,
  },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.3)' },
  sheet: {
    maxHeight: '70%',
    backgroundColor: colors.card,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: space.small,
    paddingBottom: space.large,
  },
  sheetTitle: {
    fontSize: 13,
    color: colors.muted,
    paddingHorizontal: space.edge,
    paddingVertical: space.small,
  },
  sheetRow: { minHeight: 52, justifyContent: 'center', paddingHorizontal: space.edge },
  sheetLabel: { fontSize: 17, color: colors.foreground },
  cancel: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  cancelLabel: { fontSize: 17, fontWeight: '600', color: colors.primary },
}));
