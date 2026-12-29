// Favourites and Recent (#1733), each a screen of its own that a tile on the
// Spaces screen opens (#1799), and both in Search before anything is typed:
// pages and folders of any space, each by its name and look in its space's
// tree now. A tap opens one. A press and hold offers Move up, Move down and
// its star.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  useIsFetching,
  useQueries,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import type { Favourite } from '@wikistow/client';
import {
  listedNodes,
  placeBefore,
  recentEntries,
  stepBefore,
  type ListedNode,
  type ListedTree,
} from '@wikistow/client/listed-nodes';
import type { SpaceId } from '@wikistow/contracts';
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
  AccessibilityInfo,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { hearsSignOut } from '../hears-sign-out';
import { folderRow, isolated, pageRow, shown, type NodeRow } from '../pages';
import { servedTree } from '../space-refusals';
import type { SpaceTree } from '../space-tree';
import { useSyncedSettings } from '../synced-settings';
import { space, themed } from '../theme';
import { titleTrust } from '../trust-checked';
import { filled } from '../words';
import { heldRow, HoldMenu } from './context-menu';
import { starred, useFavourites } from './favourites';
import type { ExtraItem } from './NodeSheet';
import {
  live,
  OfflineNote,
  PagesToolsContext,
  refusal,
  Refresh,
  shownData,
  treeOptions,
  unnamedIn,
  useAskingFirst,
  type PagesParams,
  type PagesTools,
} from './PagesTab';
import { MenuSheet } from './PlaceBar';
import { placeSections } from './place-menu';
import { underTabBar } from './tab-bar';
import { NodePicture } from './TreeItem';

/** One that loaded, as its row shows it and a tap opens it. */
export type ListedRow = {
  spaceId: SpaceId;
  row: NodeRow;
  /** The space it is in, or that it was shared, for someone who holds only folders there. */
  place: string;
  /** What the phone trusted as a page's title was read (`titled`). */
  trustAt?: number;
};

type Trees = (ListedTree<SpaceTree> & { trust: ReturnType<typeof titleTrust> })[];
const treesOf = (results: UseQueryResult<SpaceTree>[]): Trees =>
  results.map((query) => {
    const tree = shownData(query);
    const { error, isFetching, errorUpdateCount } = query;
    return {
      tree,
      // Only the first time: one that failed, as a space this person lost, is read again unseen.
      loading: query.isPending && errorUpdateCount === 0,
      sure:
        !isFetching &&
        (refusal(error) ||
          (!error && tree !== undefined && servedTree(tree) && !tree.changesUnread)),
      trust: titleTrust(tree),
    };
  });

type Place = Favourite | null;
const placesOf = (results: UseQueryResult<Place>[]) => results.map(({ data }) => data);

/**
 * `entries` as their spaces' trees have them now, and those a move took
 * into another space followed there (`onMoved`), as the web lists them
 * (`useListedNodes`).
 */
function useListed(
  tools: PagesTools,
  entries: readonly Favourite[],
  onMoved: (from: Favourite, to: Favourite) => void,
): (ListedRow | { loading: string })[] {
  const { ctx, library, words, connection } = tools;
  const online = useSyncExternalStore(connection.subscribe, () => live(tools));
  const spaceIds = useMemo(() => [...new Set(entries.map(({ spaceId }) => spaceId))], [entries]);
  const trees = useQueries({
    // Changed under what lists them, they load again (`useFollowing`).
    queries: spaceIds.map((spaceId) => ({
      ...treeOptions(tools, spaceId),
      staleTime: 60_000,
    })),
    combine: treesOf,
  });
  const { nodes, missing } = useMemo(
    () => listedNodes(entries, new Map(spaceIds.map((spaceId, at) => [spaceId, trees[at]!]))),
    [entries, spaceIds, trees],
  );
  const places = useQueries({
    queries: missing.map(({ spaceId, id }) => ({
      // Not under `moves`, which every change asks again: one that went
      // nowhere, as deleted, may stay listed for good.
      queryKey: ['listed-moves', spaceId, id],
      queryFn: hearsSignOut(tools.signedOut, async (): Promise<Place> => {
        const to = await library.movedTo(ctx, { spaceId, nodeId: id });
        return to && ({ kind: to.kind, id: to.nodeId, spaceId: to.spaceId } as Favourite);
      }),
      enabled: online,
      retry: false,
      staleTime: 5 * 60_000,
    })),
    combine: placesOf,
  });
  const told = useRef(onMoved);
  useEffect(() => {
    told.current = onMoved;
  });
  useEffect(() => {
    missing.forEach((entry, at) => {
      const to = places[at];
      if (to) told.current(entry, to);
    });
  }, [missing, places]);
  return useMemo(() => {
    const unnamed = unnamedIn(words);
    const placeOf = ({ space: at }: ListedNode<SpaceTree>) => {
      if (!at) return words.favourites.shared;
      const opened = at.metadata?.opened;
      return opened?.kind === 'current' ? shown(opened.metadata.name) : unnamed.space;
    };
    return nodes.map((node) => {
      if (node.kind === 'loading') return { loading: node.id };
      const { spaceId } = node;
      const row =
        node.kind === 'folder' ? folderRow(node.folder, unnamed) : pageRow(node.page, unnamed);
      return { spaceId, row, place: placeOf(node), ...trees[spaceIds.indexOf(spaceId)]?.trust };
    });
  }, [nodes, words, trees, spaceIds]);
}

type List = 'favourites' | 'recent';
/** How many of each Search shows before **Show all**. */
const FEW: Record<List, number> = { favourites: 5, recent: 3 };

/** What each list has, and what follows one that moved to another space. */
function useLists(tools: PagesTools) {
  const { ctx, library, words } = tools;
  const { favourites, ready } = useSyncedSettings(tools);
  const recent = library.recentPages(ctx);
  const pages = useSyncExternalStore(
    useCallback((listener) => recent.subscribe(listener), [recent]),
    () => recent.get(),
  );
  const recentReady = useSyncExternalStore(
    useCallback((listener) => recent.subscribe(listener), [recent]),
    () => recent.ready,
  );
  const opened = useMemo(() => recentEntries(pages), [pages]);
  const follow = (from: Favourite, to: Favourite) =>
    void library
      .accountSettings(ctx)
      .change({ kind: 'favourite-replace', id: from.id, with: to })
      .catch(() => {});
  const followOpened = (from: Favourite, to: Favourite) => {
    if (from.kind !== 'page' || to.kind !== 'page') return;
    void recent.moved(from.id, { spaceId: to.spaceId, pageId: to.id });
  };
  const clear = () =>
    void recent.clear().catch(() => Alert.alert(words.recent.title, words.trash.failed));
  return {
    favourites: { entries: favourites, onMoved: follow, clear: undefined, ready },
    recent: { entries: opened, onMoved: followOpened, clear, ready: recentReady },
  };
}

/** Both lists in Search, to pick from: each there only while it has something in it. */
export function ListedSections({
  tools,
  open,
}: {
  tools: PagesTools;
  open: (listed: ListedRow) => void;
}) {
  const lists = useLists(tools);
  return (['favourites', 'recent'] as const).map((list) => {
    const { entries, onMoved, clear } = lists[list];
    return (
      entries.length > 0 && (
        <Section
          key={list}
          tools={tools}
          list={list}
          entries={entries}
          onMoved={onMoved}
          clear={clear}
          open={open}
          whole={false}
        />
      )
    );
  });
}

/** One list whole, as its tile on the Spaces screen opens it. */
export function ListedScreen({
  route,
  navigation,
}: NativeStackScreenProps<PagesParams, 'Favourites' | 'Recent'>) {
  const tools = use(PagesToolsContext);
  if (!tools) throw new Error('The Pages tab is drawn outside its tools');
  const { words } = tools;
  const styles = useStyles();
  const queries = useQueryClient();
  const list = route.name === 'Favourites' ? 'favourites' : 'recent';
  const lists = useLists(tools);
  const { entries, onMoved, clear, ready } = lists[list];
  const [asking, ask] = useAskingFirst(tools.connection);
  const ofList = {
    queryKey: ['tree'],
    predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
      entries.some(({ spaceId }) => spaceId === queryKey[1]),
  };
  const loading = useIsFetching(ofList) > 0;
  const open = ({ row, spaceId, trustAt }: ListedRow) =>
    row.kind === 'page'
      ? navigation.push('Page', {
          spaceId,
          pageId: row.id,
          title: row.name,
          emoji: row.emoji,
          ...(trustAt !== undefined && { trustAt }),
        })
      : navigation.push('Tree', { spaceId, folderId: row.id, title: row.name });
  return (
    <ScrollView
      {...underTabBar}
      testID={`${list}-screen`}
      contentContainerStyle={styles.screen}
      refreshControl={
        <Refresh
          refreshing={asking || loading}
          refresh={() => void ask(() => void queries.refetchQueries(ofList))}
        />
      }
    >
      <OfflineNote />
      {entries.length === 0 ? (
        // Once that is known: they are read from the phone first.
        ready && <Text style={styles.empty}>{words[list].empty}</Text>
      ) : (
        <Section
          tools={tools}
          list={list}
          entries={entries}
          onMoved={onMoved}
          clear={clear}
          open={open}
          whole
        />
      )}
    </ScrollView>
  );
}

function Section({
  tools,
  list,
  entries,
  onMoved,
  open,
  clear,
  whole,
}: {
  tools: PagesTools;
  list: List;
  entries: readonly Favourite[];
  onMoved: (from: Favourite, to: Favourite) => void;
  open: (listed: ListedRow) => void;
  clear: (() => void) | undefined;
  /** On its own screen, whose title is its heading: every row, and a line when none can be opened. */
  whole: boolean;
}) {
  const styles = useStyles();
  const { words } = tools;
  const listed = useListed(tools, entries, onMoved);
  const { favourites, change, starOf } = useFavourites(tools);
  const [all, setAll] = useState(false);
  // The row whose menu is open, on Android.
  const [heldId, setHeldId] = useState<string | null>(null);
  const rows = listed.filter((each) => 'row' in each);
  // As the row is now: named no longer than the row is.
  const held = rows.find(({ row }) => row.id === heldId);
  useEffect(() => {
    // Its row went: its menu doesn't open by itself if it comes back.
    if (heldId !== null && !held) setHeldId(null);
  }, [heldId, held]);
  const ids = rows.map(({ row }) => ({ id: row.id }));
  const title = words[list].title;

  const step = async ({ row }: ListedRow, before: string | null) => {
    const after = placeBefore(favourites, row.id, before);
    if (!(await change({ kind: 'favourite-move', id: row.id, after }))) return;
    const others = ids.filter(({ id }) => id !== row.id);
    const at = before === null ? others.length : others.findIndex(({ id }) => id === before);
    AccessibilityInfo.announceForAccessibility(
      filled(words.favourites.moved, {
        name: isolated(row.name),
        place: String(at + 1),
        count: String(ids.length),
      }),
    );
  };
  const itemsOf = (each: ListedRow): ExtraItem[] => {
    const { row, spaceId } = each;
    const moves = ([-1, 1] as const).flatMap((by) => {
      const before = list === 'favourites' ? stepBefore(ids, row.id, by) : undefined;
      if (before === undefined) return [];
      return [
        {
          key: by === -1 ? 'moveUp' : 'moveDown',
          label: by === -1 ? words.manage.moveUp : words.manage.moveDown,
          held: null,
          first: true,
          onPress: () => void step(each, before),
        },
      ];
    });
    return [...moves, starOf(starred({ kind: row.kind, id: row.id, spaceId }))];
  };

  // All of them deleted, say.
  const none = listed.length === 0;
  if (none && !whole) return null;
  const few = all || whole ? listed : listed.slice(0, FEW[list]);
  return (
    <View testID={`list-${list}`}>
      {(!whole || clear) && (
        <View style={styles.heading}>
          {whole ? (
            <View />
          ) : (
            <Text testID={`list-${list}-heading`} style={styles.section} accessibilityRole="header">
              {title}
            </Text>
          )}
          {clear && (
            <Pressable
              testID="recent-clear"
              accessibilityRole="button"
              accessibilityLabel={words.recent.clearLabel}
              hitSlop={8}
              onPress={clear}
              style={({ pressed }) => [styles.clear, pressed && styles.pressed]}
            >
              <Text style={styles.action}>{words.recent.clear}</Text>
            </Pressable>
          )}
        </View>
      )}
      {none && <Text style={styles.empty}>{words[list].noneShown}</Text>}
      {few.map((each) =>
        'loading' in each ? (
          <View key={each.loading} style={styles.row} />
        ) : (
          <ListedLine
            key={each.row.id}
            tools={tools}
            listed={each}
            list={list}
            open={() => open(each)}
            items={() => itemsOf(each)}
            hold={() => setHeldId(each.row.id)}
          />
        ),
      )}
      {!whole && listed.length > FEW[list] && (
        <Pressable
          testID={`list-${list}-all`}
          accessibilityRole="button"
          accessibilityState={{ expanded: all }}
          onPress={() => setAll(!all)}
          style={({ pressed }) => [styles.more, pressed && styles.pressed]}
        >
          <Text style={styles.action}>
            {all
              ? words.recent.showFewer
              : filled(words.recent.showAll, { count: String(listed.length) })}
          </Text>
        </Pressable>
      )}
      {held && (
        <MenuSheet
          tools={tools}
          title={held.row.name}
          items={itemsOf(held)}
          close={() => setHeldId(null)}
        />
      )}
    </View>
  );
}

/** A page or folder, with its space's name under it. */
function ListedLine({
  tools,
  listed: { row, spaceId, place },
  list,
  open,
  items,
  hold,
}: {
  tools: PagesTools;
  listed: ListedRow;
  list: List;
  open: () => void;
  /** What a press and hold offers, worked out as it opens. */
  items: () => ExtraItem[];
  /** Opens them in a sheet, where they aren't the system's menu. */
  hold: () => void;
}) {
  const styles = useStyles();
  const { words } = tools;
  const actions = {
    name: 'longpress',
    label: filled(words.manage.actionsFor, { name: isolated(row.name) }),
  };
  return (
    <HoldMenu
      scope={`${list} ${row.id}`}
      open={open}
      sections={() =>
        placeSections({ words, extra: items(), offered: [], kind: row.kind, choose: () => {} })
      }
    >
      <Pressable
        testID={`${list}-${row.id}`}
        accessibilityRole="button"
        accessibilityLabel={`${isolated(row.name)}, ${isolated(place)}`}
        // As the tree's rows: on iOS the press stays the press, and only the sheet is added.
        accessibilityActions={Platform.OS === 'ios' ? [actions] : [{ name: 'activate' }, actions]}
        onAccessibilityAction={({ nativeEvent }) =>
          nativeEvent.actionName === 'longpress' ? hold() : open()
        }
        onPress={open}
        onLongPress={heldRow(hold)}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <NodePicture tools={tools} spaceId={spaceId} row={row} />
        <View style={styles.text}>
          <Text style={styles.name} numberOfLines={1}>
            {row.name}
          </Text>
          <Text style={styles.place} numberOfLines={1}>
            {place}
          </Text>
        </View>
      </Pressable>
    </HoldMenu>
  );
}

const useStyles = themed((colors) => ({
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: space.small,
  },
  screen: { paddingHorizontal: space.small, paddingBottom: space.large },
  section: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '700',
    color: colors.muted,
    textTransform: 'uppercase',
    paddingVertical: 9,
    paddingHorizontal: space.small + 4,
  },
  empty: { fontSize: 15, color: colors.muted, padding: space.small + 4 },
  clear: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: space.small + 4,
    borderRadius: 10,
  },
  action: { fontSize: 14, fontWeight: '600', color: colors.primary },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small + 4,
    minHeight: 48,
    paddingHorizontal: space.small + 4,
    paddingVertical: 4,
    borderRadius: 10,
  },
  pressed: { backgroundColor: colors.card },
  text: { flex: 1 },
  name: { fontSize: 16, color: colors.foreground },
  place: { fontSize: 13, color: colors.muted },
  more: {
    minHeight: 40,
    justifyContent: 'center',
    // Under the names, past the pictures.
    paddingStart: space.small + 4 + 26 + space.small + 4,
    borderRadius: 10,
  },
}));
