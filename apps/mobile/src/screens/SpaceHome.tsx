// A place of the Pages tab (#1501), over the list of spaces (#1630): a
// space's tree, or one folder shared with the person, under a bar with the
// way back, the place's look and name, an Offline pill while the app is
// offline, and one "…" with New comments and Waiting for you, then Share…,
// Members and owners, Trash, and the space's own actions (#1243, #1300).
// Folders open and close in place; a folder's own screen, with List and
// Table (#1246), opens from its sheet's Open folder.
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery } from '@tanstack/react-query';
import type { FolderId, PageId, SpaceId } from '@wikistow/contracts';
import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';
import { noteActivity } from '../activity';
import { isListed, placeNow } from '../current-place';
import { hearsSignOut } from '../hears-sign-out';
import type { Action } from '../manage';
import { isolated, placeName, shown, type PlaceRow } from '../pages';
import { space, themed, useColors } from '../theme';
import { treeRows, type TreeRow } from '../tree-rows';
import { titleTrust } from '../trust-checked';
import { filled } from '../words';
import { AgentActivityCard } from './AgentActivityCard';
import { starred, useFavourites } from './favourites';
import { useManage, type Target } from './ManageSheet';
import { leaveRoute } from './move-parts';
import type { ExtraItem } from './NodeSheet';
import { OwnerConfirm } from './OwnerConfirm';
import {
  Failed,
  Loading,
  PagesToolsContext,
  queueQuery,
  Refresh,
  shownData,
  treeOptions,
  unnamedIn,
  useAskingFirst,
  useSignedOutWith,
  type PagesParams,
  type PagesTools,
} from './PagesTab';
import { BarredScreen, MenuSheet, PlaceBar } from './PlaceBar';
import { placeSections, rowOffers, runsUnseen } from './place-menu';
import { newsSections, usePlaceLists, usePlaceNews, usePlacesHeld } from './place-lists';
import { usePublicPages } from './public-marker';
import { useShareRoot } from './ShareScreen';
import { useLive, useOwnerStanding } from './sharing-parts';
import { forgetPlace, usedPlace } from './space-place';
import { useSpaceMenu } from './SpaceScreens';
import { underTabBar } from './tab-bar';
import { TreeItem } from './TreeItem';
import { TreeSheet } from './tree-sheet';

type Props = NativeStackScreenProps<PagesParams, 'Space'>;

export function SpaceHome({ navigation, route }: Props) {
  const tools = use(PagesToolsContext);
  if (!tools) throw new Error('The Pages tab is drawn outside its tools');
  const { spaceId, folderId } = route.params;
  const sheet = useStyles();
  const lists = usePlaceLists(tools);
  const [asking, ask] = useAskingFirst(tools.connection);
  const now = placeNow({ spaceId, folderId }, lists.spaces, lists.shared);
  // In front, and listed: the app opens here next.
  const found = typeof now !== 'string';
  useFocusEffect(
    useCallback(() => {
      if (found) usedPlace(tools, { spaceId, folderId });
    }, [found, tools, spaceId, folderId]),
  );
  // In neither list: the server is asked. Gone, as a space deleted or a
  // share ended, back to what is under it; else the lists were out of date.
  const missing = now === 'missing' && !lists.signedOut;
  const online = useLive(tools);
  const [unsure, setUnsure] = useState(false);
  const reload = useRef(lists.reload);
  reload.current = lists.reload;
  // Whether the lists were loaded again for it, and lack it still, as where
  // that failed and what's kept stood in: then Try again, not without end.
  const reloaded = useRef(false);
  if (found) reloaded.current = false;
  useEffect(() => {
    if (!missing || !online) return;
    let left = false;
    setUnsure(false);
    // Each read by itself: one that failed first mustn't hide the other's refusal.
    const heard = <T,>(read: () => Promise<T>) => hearsSignOut(tools.signedOut, read)();
    isListed({ spaceId, folderId }, tools.ctx, {
      loadSpaces: (ctx) => heard(() => tools.library.loadSpaces(ctx)),
      sharedWithMe: (ctx) => heard(() => tools.library.sharedWithMe(ctx)),
    }).then(
      (listed) => {
        if (left) return;
        if (listed) {
          if (reloaded.current) return setUnsure(true);
          reloaded.current = true;
          return reload.current();
        }
        forgetPlace(tools, { spaceId, folderId });
        leaveRoute(navigation, route.key);
      },
      () => {
        if (!left) setUnsure(true);
      },
    );
    return () => {
      left = true;
    };
  }, [missing, online, tools, spaceId, folderId, navigation, route.key]);
  // Why it can't be shown, where that is known: Try again loads the lists, and asks again.
  const failure =
    now === 'failed'
      ? lists.failure
      : missing && !online
        ? 'unreachable'
        : missing && unsure
          ? 'failed'
          : null;
  if (lists.signedOut) {
    return (
      <BarredScreen>
        <Loading />
      </BarredScreen>
    );
  }
  if (typeof now === 'string') {
    // Not in the lists: loading, being asked about, or a list couldn't be
    // read, which says so with Try again.
    return (
      <BarredScreen>
        <BareBar tools={tools} navigation={navigation} />
        {failure ? (
          <ScrollView
            {...underTabBar}
            contentContainerStyle={sheet.middle}
            refreshControl={<Refresh refreshing={asking} refresh={() => void ask(lists.reload)} />}
          >
            <Failed failure={failure} retry={() => void ask(lists.reload)} />
          </ScrollView>
        ) : (
          <Loading />
        )}
      </BarredScreen>
    );
  }
  return (
    <BarredScreen>
      <PlaceTree
        // By its space and folder, not its row: a whole space shared is in
        // both lists, and finding it in the other mustn't draw it afresh.
        key={`${spaceId}/${folderId ?? ''}`}
        tools={tools}
        navigation={navigation}
        place={now}
        listsRefreshing={lists.refreshing}
        listsProblem={lists.failure}
        reloadLists={lists.reload}
      />
    </BarredScreen>
  );
}

const NONE_OPEN: ReadonlySet<string> = new Set();

/** The bar while the place isn't known: the way back, and a "…" with what needs no place. */
function BareBar({ tools, navigation }: Pick<Props, 'navigation'> & { tools: PagesTools }) {
  const { words } = tools;
  const news = usePlaceNews(tools, navigation);
  const [shown, setShown] = useState(false);
  return (
    <>
      <PlaceBar
        tools={tools}
        navigation={navigation}
        place={{ row: null, name: '' }}
        onMenu={() => setShown(true)}
        menuLabel={news.labelled(filled(words.manage.actionsFor, { name: words.pages.tab }))}
        fresh={news.fresh}
        native={{ scope: '', sections: newsSections(words, news.items) }}
      />
      {shown && (
        <MenuSheet
          tools={tools}
          title={words.pages.tab}
          items={news.items}
          close={() => setShown(false)}
        />
      )}
    </>
  );
}

function EmptyText({ text }: { text: string }) {
  const sheet = useStyles();
  return <Text style={sheet.empty}>{text}</Text>;
}

/** The place shown: its top bar, with its "…", and its tree. */
function PlaceTree({
  tools,
  navigation,
  place,
  listsProblem,
  reloadLists,
  listsRefreshing,
}: Pick<Props, 'navigation'> & {
  tools: PagesTools;
  place: PlaceRow;
  /** Why the spaces or what's shared couldn't be loaded again, said above the tree. */
  listsProblem: 'unreachable' | 'failed' | null;
  reloadLists: () => void;
  /** The spaces or what's shared being loaded again, which the pull's spinner waits for too. */
  listsRefreshing: boolean;
}) {
  const sheet = useStyles();
  const colors = useColors();
  const { library, words } = tools;
  const spaceId = place.spaceId as SpaceId;
  const folderId = place.folderId;
  // Its open folders and filter, kept by the tab, so opening it again finds them as left.
  const { asLeft } = usePlacesHeld();
  const placeKey = `${spaceId}/${folderId ?? ''}`;
  const [open, setOpen] = useState(() => asLeft.get(placeKey)?.open ?? NONE_OPEN);
  const [filter, setFilter] = useState(() => asLeft.get(placeKey)?.filter ?? '');
  useEffect(() => {
    asLeft.set(placeKey, { open, filter });
  }, [asLeft, placeKey, open, filter]);
  // Another screen of the same place, over this one, may have changed them since.
  useFocusEffect(
    useCallback(() => {
      const left = asLeft.get(placeKey);
      if (!left) return;
      setOpen(left.open);
      setFilter(left.filter);
    }, [asLeft, placeKey]),
  );
  const toggle = (id: FolderId) =>
    setOpen((before) => {
      const now = new Set(before);
      if (!now.delete(id)) now.add(id);
      return now;
    });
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
  const queue = useQuery(queueQuery(tools));
  const rows = useMemo(
    () =>
      query.data
        ? treeRows(query.data, folderId, filter, library, unnamedIn(words), queue.data ?? [], open)
        : [],
    [query.data, folderId, filter, library, words, queue.data, open],
  );
  const name = (tree && placeName(tree, folderId, unnamedIn(words))) ?? place.name;
  // The screens after say where they go back to.
  useEffect(() => navigation.setOptions({ title: name }), [navigation, name]);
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
  const news = usePlaceNews(tools, navigation);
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
    ...news.items,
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
  // Open folder on a folder's sheet, for its own screen, with List and Table (#1246).
  // Its star too (#1733), a page's as well.
  const { starOf } = useFavourites(tools);
  const extraFor = (at: Target): readonly ExtraItem[] => {
    if (at.kind === 'top') return menuItems;
    const star = starOf(starred(at.acting));
    if (placeTarget && sameTarget(at, placeTarget)) return [...menuItems, star];
    return at.acting.kind === 'folder'
      ? [openFolder(at.acting.id as FolderId, at.acting.name, false), star]
      : [star];
  };
  /** What a row's press and hold acts on. */
  const rowTarget = (row: TreeRow): Target => ({
    kind: 'node',
    acting: { spaceId, id: row.id, kind: row.kind, name: row.name, parentId: row.parentId },
  });
  const rowMenu = (row: TreeRow) => {
    // One at a time (`openSheet`): none is offered till what runs unseen ends,
    // most often before a hold is long enough to open the menu.
    if (runsUnseen(sheetOpen?.start)) return [];
    const at = rowTarget(row);
    return placeSections({
      words,
      extra: extraFor(at),
      offered: rowOffers(manage.offersFor(at), filter.trim() !== ''),
      kind: row.kind,
      choose: (action) => openSheet(at, action),
    });
  };
  return (
    <>
      <PlaceBar
        tools={tools}
        navigation={navigation}
        place={{ row: place, name }}
        // The folder shared not in the tree, as a share of it ending: what needs no tree only.
        onMenu={() => (tree && placeTarget ? openSheet(placeTarget) : setBare(true))}
        menuLabel={news.labelled(actionsLabel)}
        fresh={news.fresh}
        busy={runsUnseen(sheetOpen?.start)}
        native={{
          scope: `${spaceId}/${folderId ?? ''}`,
          sections: placeSections({
            words,
            // With no tree, as offline with nothing kept, only what needs none.
            extra: tree && placeTarget ? extraFor(placeTarget) : news.items,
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
          lists' failure) stays in reach, and a pull or Try again loads the
          lists again with the tree. */}
      <ScrollView
        {...underTabBar}
        testID="tree"
        contentContainerStyle={sheet.list}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <Refresh
            refreshing={query.isFetching || asking || listsRefreshing}
            refresh={() => void ask(reloadAll)}
          />
        }
      >
        {listsProblem && <Failed failure={listsProblem} retry={() => void ask(reloadAll)} />}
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
            {atTop && <OwnerConfirm tools={tools} spaceId={spaceId} tree={tree} atTop />}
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
                onLongPress={() => openSheet(rowTarget(row))}
                menu={() => rowMenu(row)}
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
        <MenuSheet tools={tools} title={name} items={news.items} close={() => setBare(false)} />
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

const sameTarget = (a: Target, b: Target) =>
  a.kind === 'top'
    ? b.kind === 'top' && a.spaceId === b.spaceId
    : b.kind === 'node' && a.acting.id === b.acting.id;

const useStyles = themed((colors) => ({
  middle: { flexGrow: 1, justifyContent: 'center', padding: space.edge },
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
}));
