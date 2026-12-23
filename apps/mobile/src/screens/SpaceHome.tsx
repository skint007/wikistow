// The Pages tab's first screen (#1501), as the mockup chosen on #1013 has
// it: one space's tree, or one folder shared with the person, under a top
// bar with the place's look and name, which opens the space switcher, an
// Offline pill while the app is offline, and one "…" with what the space's
// screen had on its bar: Share…, Members and owners, Trash, New comments,
// and the space's own actions (#1243, #1300). Folders open and close in
// place; a folder's own screen, with List and Table (#1246), opens from
// its sheet's Open folder.
import { Ionicons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { FolderId, PageId, SpaceId } from '@wikistow/contracts';
import {
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { noteActivity } from '../activity';
import { keptPlace, type Shown } from '../current-place';
import {
  isolated,
  keptAsOf,
  placeName,
  sharedRows,
  shown,
  spaceRows,
  type PlaceRow,
} from '../pages';
import { space, themed, useColors } from '../theme';
import type { Action } from '../manage';
import { titleTrust } from '../trust-checked';
import { treeRows } from '../tree-rows';
import { filled } from '../words';
import { AgentActivityCard } from './AgentActivityCard';
import { useNewComments } from './CommentsScreen';
import { useManage, type Target } from './ManageSheet';
import type { HeaderItem } from '../header-menu';
import { NATIVE_HEADER, useNativeHeader } from './native-header';
import type { ExtraItem } from './NodeSheet';
import { placeSections, runsUnseen } from './place-menu';
import { OwnerConfirm } from './OwnerConfirm';
import {
  Failed,
  Loading,
  newComments,
  PagesToolsContext,
  queueQuery,
  Refresh,
  sharedOptions,
  shownData,
  spacesOptions,
  treeOptions,
  unnamedIn,
  useAskingFirst,
  useSignedOutWith,
  whenOf,
  type PagesParams,
  type PagesTools,
} from './PagesTab';
import { PendingOwnerWork } from './PendingOwnerWork';
import { SymbolIcon } from './Picture';
import { usePublicPages } from './public-marker';
import { useShareRoot } from './ShareScreen';
import { useOwnerStanding, useLive } from './sharing-parts';
import { useSpaceMenu } from './SpaceScreens';
import { PlaceTile, SpaceSwitcher } from './SpaceSwitcher';
import { showPlace, useLastPlace } from './space-place';
import { TITLE_GROWS } from './stack-header';
import { ClearOfBars, underTabBar } from './tab-bar';
import { TreeItem } from './TreeItem';
import { TreeSheet } from './tree-sheet';

type Props = NativeStackScreenProps<PagesParams, 'Places'>;

export function SpaceHome({ navigation, route }: Props) {
  const tools = use(PagesToolsContext);
  if (!tools) throw new Error('The Pages tab is drawn outside its tools');
  const { words } = tools;
  const sheet = useStyles();
  const queries = useQueryClient();
  // Apart, so that either failing never hides what the other loaded.
  // Offline, or with no answer, from what the phone kept.
  const spaces = useQuery(spacesOptions(tools, queries));
  const shared = useQuery(sharedOptions(tools));
  const spacesFailure = useSignedOutWith(spaces, tools.signedOut);
  const sharedFailure = useSignedOutWith(shared, tools.signedOut);
  const spacesShown = shownData(spaces);
  const sharedShown = shownData(shared);
  const spaceList = useMemo(
    () => (spacesShown ? spaceRows(spacesShown, unnamedIn(words)) : null),
    [spacesShown, words],
  );
  const sharedList = useMemo(
    () => (sharedShown ? sharedRows(sharedShown, unnamedIn(words), words.pages) : []),
    [sharedShown, words],
  );
  const remembered = useLastPlace(tools);
  // The place shown this session, kept while it is listed until another is chosen.
  const [session, setSession] = useState<Shown | null>(null);
  const place = keptPlace(
    spaceList ?? undefined,
    sharedShown ? sharedList : undefined,
    remembered,
    // Known once each has loaded or failed: a list loaded again after it
    // failed is pending again, but the place shown stays rather than go and
    // come back, losing what was typed and opened there.
    answered(spaces) && answered(shared),
    session,
  );
  useEffect(() => {
    if (!place) return;
    const shown = { spaceId: place.spaceId, folderId: place.folderId };
    setSession((before) =>
      before &&
      before.remembered === remembered &&
      before.shown.spaceId === shown.spaceId &&
      before.shown.folderId === shown.folderId
        ? before
        : { remembered, shown },
    );
  }, [place, remembered]);
  // Confirming who added you at the place shown (#1262): another place
  // isn't shown meanwhile, as leaving its screen was held before.
  const [confirming, setConfirming] = useState(false);
  // Loaded again, or tried again after failing with nothing loaded.
  const listsRefreshing = spaces.isFetching || shared.isFetching;
  const [switching, setSwitching] = useState(false);
  // Each place's open folders, kept while the tab is, so switching back finds them as left.
  const [opened, setOpened] = useState<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  const [asking, ask] = useAskingFirst(tools.connection);
  // Waiting for you, dismissed, kept here: it stays so as the place shown changes.
  const [workDismissed, setWorkDismissed] = useState(false);
  // Not while who added you is being confirmed here: its tasks would open
  // another confirmation of the same, as main's screen above the card hid it.
  const ownerWork = confirming ? null : (
    <PendingOwnerWork
      tools={tools}
      navigation={navigation}
      dismissed={workDismissed}
      onDismiss={() => setWorkDismissed(true)}
    />
  );
  const lists = () => {
    void spaces.refetch();
    void shared.refetch();
  };
  // Said once, for both, while neither is being loaded again.
  const problem =
    spaces.isFetching || shared.isFetching
      ? null
      : spacesFailure && spacesFailure !== 'signedOut'
        ? spacesFailure
        : sharedFailure && sharedFailure !== 'signedOut'
          ? sharedFailure
          : null;
  const signedOut = spacesFailure === 'signedOut' || sharedFailure === 'signedOut';

  const switcher = switching ? (
    <SpaceSwitcher
      tools={tools}
      spaces={spaceList}
      shared={sharedList}
      loading={spaces.isPending || shared.isPending}
      current={place ?? null}
      pick={(row) => {
        setSwitching(false);
        // Chosen: shown now, even where it is the place used last already.
        setSession(null);
        showPlace(tools, { spaceId: row.spaceId, folderId: row.folderId });
      }}
      newSpace={() => {
        setSwitching(false);
        navigation.push('NewSpace');
      }}
      close={() => setSwitching(false)}
    />
  ) : null;

  // A place by its space and folder, not its row: a whole space shared is
  // in both lists, and finding it in the other mustn't draw it afresh.
  const placeKey = place ? `${place.spaceId}/${place.folderId ?? ''}` : null;
  const open = placeKey ? (opened.get(placeKey) ?? NONE_OPEN) : NONE_OPEN;
  const toggle = useCallback(
    (key: string, folderId: FolderId) =>
      setOpened((before) => {
        const now = new Set(before.get(key));
        if (!now.delete(folderId)) now.add(folderId);
        return new Map(before).set(key, now);
      }),
    [],
  );

  // Signed out: nothing loaded shows, and nothing opens, while the phone forgets the session.
  if (signedOut) {
    return (
      <Screen>
        <Loading />
      </Screen>
    );
  }
  // With no place to show, the "…" still has New comments, which needs none.
  const bareBar = (
    <BareTopBar tools={tools} navigation={navigation} onSwitch={() => setSwitching(true)} />
  );
  if (place === undefined) {
    return (
      <Screen>
        {bareBar}
        <Loading />
        {switcher}
      </Screen>
    );
  }
  if (place === null) {
    // Nothing to show: no space and nothing shared, or a list couldn't be read,
    // which says so with Try again rather than that there is nothing.
    const failure = spacesFailure ?? sharedFailure;
    return (
      <Screen>
        {bareBar}
        <ScrollView
          {...underTabBar}
          contentContainerStyle={sheet.middle}
          refreshControl={
            <Refresh refreshing={asking || listsRefreshing} refresh={() => void ask(lists)} />
          }
        >
          {ownerWork}
          {listsRefreshing ? (
            <Loading />
          ) : failure ? (
            <Failed failure={failure} retry={() => void ask(lists)} />
          ) : (
            <EmptyText text={words.pages.noSpaces} />
          )}
        </ScrollView>
        {switcher}
      </Screen>
    );
  }
  return (
    <Screen>
      <PlaceTree
        key={placeKey}
        tools={tools}
        navigation={navigation}
        route={route}
        place={place}
        open={open}
        toggle={(folderId) => placeKey && toggle(placeKey, folderId)}
        ownerWork={ownerWork}
        onSwitch={() => !confirming && setSwitching(true)}
        onConfirming={setConfirming}
        listsRefreshing={listsRefreshing}
        listsProblem={problem}
        reloadLists={lists}
      />
      {switcher}
    </Screen>
  );
}

const NONE_OPEN: ReadonlySet<string> = new Set();

/** Whether a list has loaded or failed at least once, whatever it does now. */
const answered = (query: { status: string; dataUpdatedAt: number; errorUpdatedAt: number }) =>
  query.status !== 'pending' || query.dataUpdatedAt > 0 || query.errorUpdatedAt > 0;

/** The screen, below the status bar: the Pages tab draws this one's top bar itself. */
function Screen({ children }: { children: React.ReactNode }) {
  const sheet = useStyles();
  return (
    // On iOS it starts below the header, which has the top bar (#1518).
    <ClearOfBars top={!NATIVE_HEADER} style={sheet.screen}>
      {children}
    </ClearOfBars>
  );
}

function EmptyText({ text }: { text: string }) {
  const sheet = useStyles();
  return <Text style={sheet.empty}>{text}</Text>;
}

/**
 * The top bar: the place's look and name with a ▾, which opens the
 * switcher; at its right the Offline pill, and the "…" given.
 */
function TopBar({
  tools,
  row,
  name,
  onSwitch,
  menu,
  navigation,
  native,
  busy = false,
}: {
  tools: PagesTools;
  navigation: Props['navigation'];
  /** The "…" as iOS's header has it. */
  native: HeaderItem;
  /** An action chosen in it still runs. */
  busy?: boolean;
  row: PlaceRow | null;
  /** The place's name as its tree has it now, or the row's, or none yet. */
  name: string | null;
  onSwitch: () => void;
  menu?: React.ReactNode;
}) {
  const sheet = useStyles();
  const colors = useColors();
  const { words } = tools;
  const label = name ?? words.pages.tab;
  const { width } = useWindowDimensions();
  const offline = useOfflineNote(tools);
  // Read as it is pressed: the header keeps the switcher as it was drawn.
  const switchNow = useRef(onSwitch);
  switchNow.current = onSwitch;
  const switcher = (
    <Pressable
      testID="space-switcher"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={words.spaceHome.switchSpace}
      onPress={() => switchNow.current()}
      hitSlop={8}
      style={({ pressed }) => [
        sheet.switch,
        // On iOS, what the header's buttons at its right leave.
        NATIVE_HEADER && { maxWidth: width - (offline ? 172 : 120) },
        pressed && sheet.dimmed,
      ]}
    >
      {row && <PlaceTile row={row} size={30} />}
      <Text
        style={sheet.barName}
        numberOfLines={1}
        {...(NATIVE_HEADER && { maxFontSizeMultiplier: TITLE_GROWS })}
      >
        {label}
      </Text>
      <Ionicons name="chevron-down" size={18} color={colors.muted} />
    </Pressable>
  );
  useNativeHeader(navigation, {
    left: [
      {
        kind: 'custom',
        key: 'switcher',
        shows: JSON.stringify([label, row, colors.palette, width, offline !== null]),
        element: switcher,
      },
    ],
    right: [
      ...(busy ? [{ kind: 'busy' as const, key: 'busy', label: words.edit.saving }] : []),
      ...(offline
        ? [
            {
              kind: 'button' as const,
              key: 'offline',
              label: words.spaceHome.offline,
              symbol: 'wifi.slash' as const,
              run: offline.tell,
            },
          ]
        : []),
      native,
    ],
  });
  if (NATIVE_HEADER) return null;
  return (
    <View style={sheet.bar}>
      {switcher}
      <View style={sheet.grow} />
      <OfflinePill tools={tools} />
      {menu}
    </View>
  );
}

/** What the Offline mark says, and saying it: null while online and confirmed. */
function useOfflineNote(tools: PagesTools): { note: string; tell: () => void } | null {
  const { ctx, words, connection, confirmed } = tools;
  const state = useSyncExternalStore(connection.subscribe, connection.get);
  if (state.online && confirmed) return null;
  const heardAt = state.online ? null : state.heardAt;
  const asOf = heardAt ?? keptAsOf(ctx);
  const note = asOf
    ? filled(words.pages.offline, { when: whenOf(asOf) })
    : words.pages.offlineNoTime;
  return {
    note,
    tell: () =>
      Alert.alert(
        words.spaceHome.offline,
        note,
        // Online and waiting to be confirmed, there is nothing to ask again.
        state.online
          ? [{ text: words.share.ok }]
          : [
              { text: words.share.ok, style: 'cancel' },
              { text: words.account.retry, onPress: () => void connection.check() },
            ],
      ),
  };
}

/**
 * "Offline" with a crossed-out wifi, only while the app is offline or its
 * session waits for the server, as the web's pill. A tap says what is
 * shown, as of when, with Try again, as the note above the tree said.
 */
function OfflinePill({ tools }: { tools: PagesTools }) {
  const sheet = useStyles();
  const colors = useColors();
  const { words } = tools;
  const offline = useOfflineNote(tools);
  if (!offline) return null;
  return (
    <Pressable
      testID="offline"
      accessibilityRole="button"
      accessibilityLabel={words.spaceHome.offline}
      accessibilityHint={offline.note}
      onPress={offline.tell}
      style={({ pressed }) => [sheet.pill, pressed && sheet.dimmed]}
    >
      <SymbolIcon
        name="wifi-off"
        size={14}
        colour={colors.muted}
        fallback={<Ionicons name="cloud-offline-outline" size={14} color={colors.muted} />}
      />
      <Text style={sheet.pillText}>{words.spaceHome.offline}</Text>
    </Pressable>
  );
}

/** The place shown: its top bar, with its "…", and its tree. */
function PlaceTree({
  tools,
  navigation,
  place,
  open,
  toggle,
  onSwitch,
  listsProblem,
  reloadLists,
  ownerWork,
  onConfirming,
  listsRefreshing,
}: Props & {
  tools: PagesTools;
  place: PlaceRow;
  open: ReadonlySet<string>;
  toggle: (folderId: FolderId) => void;
  onSwitch: () => void;
  /** Why the spaces or what's shared couldn't be loaded again, said above the tree. */
  listsProblem: 'unreachable' | 'failed' | null;
  reloadLists: () => void;
  /** Waiting for you (#1262), across the person's spaces: shown whether or not the tree is. */
  ownerWork: React.ReactNode;
  /** Told while who added you is being confirmed here. */
  onConfirming: (busy: boolean) => void;
  /** The spaces or what's shared being loaded again, which the pull's spinner waits for too. */
  listsRefreshing: boolean;
}) {
  const sheet = useStyles();
  const colors = useColors();
  const { library, words } = tools;
  const queries = useQueryClient();
  const spaceId = place.spaceId as SpaceId;
  const folderId = place.folderId;
  const [asking, ask] = useAskingFirst(tools.connection);
  const query = useQuery(treeOptions(tools, spaceId));
  const tree = shownData(query);
  // Why the tree didn't load; refused for want of a session, the phone signs out.
  const treeFailure = useSignedOutWith(query, tools.signedOut);
  const reloadAll = () => {
    void query.refetch();
    reloadLists();
  };
  const publicPages = usePublicPages(tools, spaceId);
  // The page or folder whose sheet is open, from a long press on its row,
  // or the place itself, from the "…".
  // With "start", an action chosen for it in iOS's header menu, which the
  // sheet starts at: kept together, so it is never done to another.
  const [sheetOpen, setSheetOpen] = useState<{ target: Target; start?: Action } | null>(null);
  const target = sheetOpen?.target ?? null;
  // One at a time: while an action chosen in the menu still runs, unseen,
  // nothing else opens over it.
  const openSheet = useCallback(
    (at: Target | null, start?: Action) =>
      at && setSheetOpen((now) => now ?? { target: at, ...(start && { start }) }),
    [],
  );
  const manage = useManage(tools, spaceId);
  // The "…" while the tree can't be shown, as offline with nothing kept: what needs no tree.
  const [bare, setBare] = useState(false);
  const closeSheet = useCallback(() => setSheetOpen(null), []);
  const standing = useOwnerStanding(tools, spaceId, tree);
  const online = useLive(tools);
  const [filter, setFilter] = useState('');
  const queue = useQuery(queueQuery(tools));
  const rows = useMemo(
    () =>
      query.data
        ? treeRows(query.data, folderId, filter, library, unnamedIn(words), queue.data ?? [], open)
        : [],
    [query.data, folderId, filter, library, words, queue.data, open],
  );
  const name = (tree && placeName(tree, folderId, unnamedIn(words))) ?? place.name;
  const atTop = folderId === null;
  // The place's own "…": the space's top, or the folder shared, as its screen's was (#1300).
  const shownFolder = tree?.folders.find((each) => each.id === folderId);
  const placeTarget: Target | null = atTop
    ? { kind: 'top', spaceId }
    : shownFolder
      ? {
          kind: 'node',
          acting: {
            spaceId,
            id: folderId,
            kind: 'folder',
            name,
            parentId: shownFolder.parentId,
          },
        }
      : null;
  // Name and look…, Move space into…, Copy space into… and Delete space…, as the web's space menu (#1243).
  const spaceItems = useSpaceMenu({
    tools,
    spaceId,
    tree,
    owner: atTop && standing === 'owner',
    onPick: (action) =>
      action === 'moveInto' || action === 'copyInto'
        ? navigation.push('MoveSpace', { spaceId, ...(action === 'copyInto' && { copy: true }) })
        : navigation.push(action === 'look' ? 'SpaceLook' : 'DeleteSpace', { spaceId }),
  });
  // What the space's screen had on its bar, now in its "…" (#1501).
  const shareRoot = useShareRoot(tools, spaceId, folderId, { covering: false });
  const comments = useNewComments(newComments(tools, queries));
  const newCount = comments.data?.length ?? 0;
  // A folder's own screen, with List and Table (#1246): from its sheet, and
  // for a folder shared with the person, from the place's own "…".
  const openFolder = (id: FolderId, title: string, top: boolean): ExtraItem => ({
    key: 'open-folder',
    label: words.spaceHome.openFolder,
    held: null,
    first: true,
    onPress: () =>
      navigation.push('Tree', { spaceId, folderId: id, title, ...(top && { top: true as const }) }),
  });
  const menuItems: ExtraItem[] = [
    {
      key: 'new-comments',
      label: newCount > 0 ? `${words.comments.newTitle} (${newCount})` : words.comments.newTitle,
      held: null,
      first: true,
      onPress: () => navigation.push('Comments'),
    },
    ...(shareRoot
      ? [
          {
            key: 'share',
            label: atTop ? words.sharing.shareSpace : words.sharing.shareFolder,
            held: online ? null : words.pagePublish.needsConnection,
            first: true,
            onPress: () =>
              navigation.push('Share', {
                spaceId,
                rootId: shareRoot.rootId,
                title: shareRoot.title,
              }),
          },
        ]
      : []),
    ...(atTop && standing === 'owner'
      ? [
          {
            key: 'members',
            label: words.sharing.membersButton,
            held: null,
            first: true,
            onPress: () => navigation.push('Members', { spaceId }),
          },
        ]
      : []),
    // The space's trash, for its owner, who alone has one (#1242).
    ...(atTop && tree?.space?.role === 'owner'
      ? [
          {
            key: 'trash',
            label: words.trash.title,
            held: null,
            first: true,
            onPress: () => navigation.push('Trash', { spaceId, title: name }),
          },
        ]
      : []),
    ...(folderId !== null ? [openFolder(folderId, name, true)] : []),
    ...spaceItems,
  ];
  const openPage = (pageId: PageId, title: string, emoji: string | null) =>
    navigation.push('Page', {
      spaceId,
      pageId,
      title,
      emoji,
      ...titleTrust(query.data),
    });
  const actionsLabel = filled(words.manage.actionsFor, { name: isolated(shown(name)) });
  const menu = (
    <Pressable
      testID="tree-actions"
      accessibilityRole="button"
      accessibilityLabel={
        newCount > 0 ? filled(words.comments.buttonNew, { label: actionsLabel }) : actionsLabel
      }
      // The folder shared not in the tree, as a share of it ending: what needs no tree only.
      onPress={() => (tree && placeTarget ? openSheet(placeTarget) : setBare(true))}
      hitSlop={12}
      style={({ pressed }) => [sheet.more, pressed && sheet.dimmed]}
    >
      <Ionicons name="ellipsis-horizontal" size={22} color={colors.foreground} />
      {/* Something new in the comments, as the rail's entry marks it. */}
      {newCount > 0 && <View testID="new-comments-dot" style={sheet.dot} />}
    </Pressable>
  );
  // Open folder on a folder's sheet, for its own screen, with List and Table (#1246).
  const extraFor = (at: Target): readonly ExtraItem[] => {
    if (at.kind === 'top' || (placeTarget && sameTarget(at, placeTarget))) return menuItems;
    return at.acting.kind === 'folder'
      ? [openFolder(at.acting.id as FolderId, at.acting.name, false)]
      : [];
  };
  return (
    <>
      <TopBar
        tools={tools}
        navigation={navigation}
        row={place}
        name={name}
        onSwitch={onSwitch}
        menu={menu}
        busy={runsUnseen(sheetOpen?.start)}
        native={{
          kind: 'menu',
          key: 'menu',
          label:
            newCount > 0 ? filled(words.comments.buttonNew, { label: actionsLabel }) : actionsLabel,
          scope: `${spaceId}/${folderId ?? ''}`,
          fresh: newCount,
          sections: placeSections({
            words,
            // With no tree, as offline with nothing kept, only what needs none.
            extra:
              tree && placeTarget
                ? menuItems
                : menuItems.filter((item) => item.key === 'new-comments'),
            // Share… is among the place's own.
            offered:
              tree && placeTarget
                ? manage
                    .offersFor(placeTarget)
                    .filter(({ action }) => !shareRoot || action !== 'share')
                : [],
            kind: 'folder',
            choose: (action) => {
              openSheet(placeTarget, action);
            },
          }),
        }}
      />
      {/* One scroll for every state of the tree, so what is above it (the
          lists' failure, Waiting for you) stays in reach, and a pull or
          Try again loads the lists again with the tree. */}
      <ScrollView
        {...underTabBar}
        testID="tree"
        contentContainerStyle={sheet.list}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <Refresh
            refreshing={query.isRefetching || asking || listsRefreshing}
            refresh={() => void ask(reloadAll)}
          />
        }
      >
        {listsProblem && <Failed failure={listsProblem} retry={() => void ask(reloadAll)} />}
        {/* What the spaces this person owns wait on from them (#1262). */}
        {ownerWork}
        {tree === undefined ? (
          // Loading, or signing out; else why it couldn't be loaded, with Try again.
          query.isFetching || treeFailure === null || treeFailure === 'signedOut' ? (
            <Loading />
          ) : (
            <Failed failure={treeFailure} retry={() => void ask(reloadAll)} />
          )
        ) : (
          <>
            {/* Loaded before, and failing to load again: said above what it showed. */}
            {treeFailure && treeFailure !== 'signedOut' && !query.isFetching && (
              <Failed failure={treeFailure} retry={() => void ask(reloadAll)} />
            )}
            {/* Who added you as an owner, asked at the space's top (#1262). */}
            {atTop && (
              <OwnerConfirm
                tools={tools}
                spaceId={spaceId}
                tree={tree}
                atTop
                onBusy={onConfirming}
              />
            )}
            <View style={sheet.filterBox}>
              <Ionicons name="search" size={16} color={colors.muted} />
              <TextInput
                testID="tree-filter"
                style={sheet.filter}
                value={filter}
                onChangeText={(text) => {
                  noteActivity();
                  setFilter(text);
                }}
                placeholder={words.treeExtras.filter}
                placeholderTextColor={colors.muted}
                accessibilityLabel={words.treeExtras.filter}
                autoCapitalize="none"
                autoCorrect={false}
                clearButtonMode="while-editing"
                returnKeyType="search"
              />
            </View>
            {rows.length === 0 && (
              <EmptyText
                text={
                  filter.trim() !== ''
                    ? words.treeExtras.noMatch
                    : atTop
                      ? words.pages.noPages
                      : words.pages.emptyFolder
                }
              />
            )}
            {rows.map((row) => (
              <TreeItem
                key={row.id}
                tools={tools}
                row={row}
                spaceId={spaceId}
                inPlace
                publicLink={row.kind === 'page' && !!publicPages?.has(row.id)}
                onLongPress={() =>
                  openSheet({
                    kind: 'node',
                    acting: {
                      spaceId,
                      id: row.id,
                      kind: row.kind,
                      name: row.name,
                      parentId: row.parentId,
                    },
                  })
                }
                onPress={() => {
                  // A filter shows the folders around its matches open whatever was
                  // chosen: a tap then changes nothing, here or once it's cleared.
                  if (row.kind === 'page') openPage(row.id, row.name, row.emoji);
                  else if (filter.trim() === '') toggle(row.id);
                }}
              />
            ))}
            {/* The space's latest agent edit, at the top of what this person sees of it (#1266). */}
            <AgentActivityCard
              tools={tools}
              tree={tree}
              onOpen={(page) =>
                navigation.push('Page', {
                  spaceId,
                  pageId: page.pageId,
                  title: page.title,
                  emoji: null,
                  ...titleTrust(query.data),
                  ...(page.draftOnly && { view: 'draft' as const }),
                })
              }
            />
          </>
        )}
      </ScrollView>
      {bare && (
        <MenuSheet
          tools={tools}
          title={name}
          items={menuItems.filter((item) => item.key === 'new-comments')}
          close={() => setBare(false)}
        />
      )}
      {target && (
        <TreeSheet
          tools={tools}
          navigation={navigation}
          spaceId={spaceId}
          target={target}
          extra={extraFor(target)}
          start={sheetOpen?.start}
          close={closeSheet}
          // A row's sheet while the filter hides the rows around it; not the place's own.
          filtered={
            filter.trim() !== '' &&
            target.kind === 'node' &&
            !(placeTarget && sameTarget(target, placeTarget))
          }
        />
      )}
    </>
  );
}

/** The top bar with no place shown: the switcher, and a "…" with New comments, which needs none. */
function BareTopBar({
  tools,
  navigation,
  onSwitch,
}: Pick<Props, 'navigation'> & { tools: PagesTools; onSwitch: () => void }) {
  const queries = useQueryClient();
  const { words } = tools;
  const count = useNewComments(newComments(tools, queries)).data?.length ?? 0;
  const label = words.comments.newTitle;
  return (
    <TopBar
      tools={tools}
      navigation={navigation}
      row={null}
      name={null}
      onSwitch={onSwitch}
      menu={<CommentsMenu tools={tools} navigation={navigation} />}
      native={{
        kind: 'menu',
        key: 'menu',
        label: count > 0 ? filled(words.comments.buttonNew, { label }) : label,
        scope: '',
        fresh: count,
        sections: [
          [
            {
              key: 'new-comments',
              label: count > 0 ? `${label} (${count})` : label,
              symbol: 'bubble.left',
              run: () => navigation.push('Comments'),
            },
          ],
        ],
      }}
    />
  );
}

/** The "…" with no place shown: New comments alone, with its count and dot. */
function CommentsMenu({ tools, navigation }: Pick<Props, 'navigation'> & { tools: PagesTools }) {
  const sheet = useStyles();
  const colors = useColors();
  const queries = useQueryClient();
  const { words } = tools;
  const [shown, setShown] = useState(false);
  const comments = useNewComments(newComments(tools, queries));
  const count = comments.data?.length ?? 0;
  const label = words.comments.newTitle;
  return (
    <>
      <Pressable
        testID="tree-actions"
        accessibilityRole="button"
        accessibilityLabel={count > 0 ? filled(words.comments.buttonNew, { label }) : label}
        onPress={() => setShown(true)}
        hitSlop={12}
        style={({ pressed }) => [sheet.more, pressed && sheet.dimmed]}
      >
        <Ionicons name="ellipsis-horizontal" size={22} color={colors.foreground} />
        {count > 0 && <View testID="new-comments-dot" style={sheet.dot} />}
      </Pressable>
      {shown && (
        <MenuSheet
          tools={tools}
          title={words.pages.tab}
          items={[
            {
              key: 'new-comments',
              label: count > 0 ? `${label} (${count})` : label,
              held: null,
              first: true,
              onPress: () => navigation.push('Comments'),
            },
          ]}
          close={() => setShown(false)}
        />
      )}
    </>
  );
}

/**
 * The "…" as a sheet of its own, for what needs no tree, as New comments:
 * the tree's sheet goes with the tree, as when it can't be loaded.
 */
function MenuSheet({
  tools,
  title,
  items,
  close,
}: {
  tools: PagesTools;
  title: string;
  items: readonly ExtraItem[];
  close: () => void;
}) {
  const sheet = useStyles();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible transparent animationType="slide" onRequestClose={close}>
      <View style={sheet.backdrop}>
        <Pressable
          style={sheet.grow}
          accessibilityLabel={tools.words.edit.cancel}
          onPress={close}
        />
        <View
          testID="node-sheet"
          style={[sheet.sheet, { paddingBottom: insets.bottom + space.medium }]}
          accessibilityViewIsModal
          onAccessibilityEscape={close}
        >
          <Text style={sheet.sheetTitle} accessibilityRole="header" numberOfLines={2}>
            {isolated(shown(title))}
          </Text>
          {items.map((item) => (
            <Pressable
              key={item.key}
              testID={`space-${item.key}`}
              accessibilityRole="button"
              onPress={() => {
                close();
                item.onPress();
              }}
              style={({ pressed }) => [sheet.item, pressed && sheet.pressed]}
            >
              <Text style={sheet.itemText}>{item.label}</Text>
            </Pressable>
          ))}
        </View>
      </View>
    </Modal>
  );
}

const sameTarget = (a: Target, b: Target) =>
  a.kind === 'top'
    ? b.kind === 'top' && a.spaceId === b.spaceId
    : b.kind === 'node' && a.acting.id === b.acting.id;

const useStyles = themed((colors) => ({
  screen: { flex: 1, backgroundColor: colors.background },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    minHeight: 56,
    paddingHorizontal: space.medium,
  },
  switch: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: space.small + 2 },
  barName: { flexShrink: 1, fontSize: 22, fontWeight: '800', color: colors.foreground },
  dimmed: { opacity: 0.5 },
  grow: { flex: 1 },
  middle: { flexGrow: 1, justifyContent: 'center', padding: space.edge },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  pillText: { fontSize: 13, fontWeight: '600', color: colors.muted },
  more: { padding: 6 },
  dot: {
    position: 'absolute',
    top: 4,
    end: 2,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.dot,
  },
  list: { paddingHorizontal: space.small, paddingBottom: space.large, gap: 2 },
  filterBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    marginHorizontal: space.small,
    marginTop: space.small,
    marginBottom: space.small,
    paddingHorizontal: space.small + 4,
    borderRadius: 10,
    backgroundColor: colors.card,
  },
  filter: { flex: 1, paddingVertical: 9, fontSize: 16, color: colors.foreground },
  empty: { fontSize: 15, color: colors.muted, textAlign: 'center', padding: space.large },
  backdrop: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.4)' },
  sheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: space.medium,
    paddingTop: space.medium,
    gap: space.small,
  },
  sheetTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: colors.foreground,
    marginBottom: space.small,
  },
  item: { minHeight: 48, justifyContent: 'center', paddingHorizontal: space.small },
  itemText: { fontSize: 16, color: colors.foreground },
  pressed: { backgroundColor: colors.background },
}));
