// Favourites and Recent (#1733), on the Spaces screen and in Search before
// anything is typed: pages and folders of any space, each by its name and
// look in its space's tree now. A tap opens one. A press and hold offers
// Move up, Move down and its star.
import { Ionicons } from '@expo/vector-icons';
import { useQueries, type UseQueryResult } from '@tanstack/react-query';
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
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { AccessibilityInfo, Alert, Platform, Pressable, Text, View } from 'react-native';
import { listOpenChoices } from '../device';
import { hearsSignOut } from '../hears-sign-out';
import { folderRow, isolated, pageRow, shown, type NodeRow } from '../pages';
import { ShowProperties } from '../show-properties';
import { servedTree } from '../space-refusals';
import type { SpaceTree } from '../space-tree';
import { useSyncedSettings } from '../synced-settings';
import { space, themed, useColors } from '../theme';
import { titleTrust } from '../trust-checked';
import { filled } from '../words';
import { heldRow, HoldMenu } from './context-menu';
import { starred, useFavourites } from './favourites';
import type { ExtraItem } from './NodeSheet';
import { live, refusal, shownData, treeOptions, unnamedIn, type PagesTools } from './PagesTab';
import { MenuSheet } from './PlaceBar';
import { placeSections } from './place-menu';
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
 * (`useListedNodes`). None are read while not `enabled`.
 */
function useListed(
  tools: PagesTools,
  entries: readonly Favourite[],
  enabled: boolean,
  onMoved: (from: Favourite, to: Favourite) => void,
): (ListedRow | { loading: string })[] {
  const { ctx, library, words, connection } = tools;
  const online = useSyncExternalStore(connection.subscribe, () => live(tools));
  const spaceIds = useMemo(() => [...new Set(entries.map(({ spaceId }) => spaceId))], [entries]);
  const trees = useQueries({
    // Changed under what lists them, they load again (`useFollowing`).
    queries: spaceIds.map((spaceId) => ({
      ...treeOptions(tools, spaceId),
      enabled,
      staleTime: 60_000,
    })),
    combine: treesOf,
  });
  const { nodes, missing } = useMemo(
    () =>
      listedNodes(
        enabled ? entries : [],
        new Map(spaceIds.map((spaceId, at) => [spaceId, trees[at]!])),
      ),
    [entries, enabled, spaceIds, trees],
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
/** Whether each list shows its rows on the Spaces screen, as this phone remembers it (`ShowProperties` keeps it). */
const opens: Partial<Record<List, ShowProperties>> = {};
const openOf = (list: List) => (opens[list] ??= new ShowProperties(listOpenChoices[list]));

/** How many of each show before **Show all**: fewer recent ones, so the spaces stay in sight. */
const FEW: Record<List, number> = { favourites: 5, recent: 3 };

/**
 * Both lists, each there only while it has something in it. On the Spaces
 * screen a heading folds its list; in Search, which shows them to pick
 * from, they are open. `children` come after, and are told whether either shows.
 */
export function ListedSections({
  tools,
  open,
  foldable,
  children,
}: {
  tools: PagesTools;
  open: (listed: ListedRow) => void;
  foldable: boolean;
  children?: (shows: boolean) => ReactNode;
}) {
  const { ctx, library, words } = tools;
  const { favourites } = useSyncedSettings(tools);
  const recent = library.recentPages(ctx);
  const pages = useSyncExternalStore(
    useCallback((listener) => recent.subscribe(listener), [recent]),
    () => recent.get(),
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
  return (
    <>
      {favourites.length > 0 && (
        <Section
          tools={tools}
          list="favourites"
          entries={favourites}
          onMoved={follow}
          open={open}
          foldable={foldable}
        />
      )}
      {opened.length > 0 && (
        <Section
          tools={tools}
          list="recent"
          entries={opened}
          onMoved={followOpened}
          open={open}
          foldable={foldable}
          clear={clear}
        />
      )}
      {children?.(favourites.length + opened.length > 0)}
    </>
  );
}

function Section({
  tools,
  list,
  entries,
  onMoved,
  open,
  foldable,
  clear,
}: {
  tools: PagesTools;
  list: List;
  entries: readonly Favourite[];
  onMoved: (from: Favourite, to: Favourite) => void;
  open: (listed: ListedRow) => void;
  foldable: boolean;
  clear?: () => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  const { words } = tools;
  const choice = openOf(list);
  const chosen = useSyncExternalStore(choice.subscribe, choice.get);
  const unfolded = !foldable || chosen;
  const listed = useListed(tools, entries, unfolded, onMoved);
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

  const few = all ? listed : listed.slice(0, FEW[list]);
  // All of them deleted, say: folded, that isn't known.
  if (unfolded && listed.length === 0) return null;
  return (
    <View testID={`list-${list}`}>
      <View style={styles.heading}>
        <Pressable
          testID={`list-${list}-heading`}
          accessibilityRole={foldable ? 'button' : 'header'}
          accessibilityLabel={title}
          {...(foldable && { accessibilityState: { expanded: unfolded } })}
          disabled={!foldable}
          onPress={() =>
            void choice.choose(!chosen).catch(() => Alert.alert(words.keep.notChanged))
          }
          style={({ pressed }) => [styles.fold, pressed && styles.pressed]}
        >
          <Text style={styles.section}>{title}</Text>
          {foldable && (
            <Ionicons
              name={unfolded ? 'chevron-down' : 'chevron-forward'}
              size={14}
              color={colors.muted}
            />
          )}
        </Pressable>
        {clear && unfolded && (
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
      {unfolded &&
        few.map((each) =>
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
      {unfolded && listed.length > FEW[list] && (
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
  fold: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: space.small + 4,
    borderRadius: 10,
  },
  section: { fontSize: 13, fontWeight: '700', color: colors.muted, textTransform: 'uppercase' },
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
