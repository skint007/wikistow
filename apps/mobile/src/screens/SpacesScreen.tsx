// The Pages tab's first screen (#1630): the person's spaces, then what is
// shared with them, as a list, as the mockup Scott chose has it. A tap opens
// one on top (`SpaceHome`), and swiping back comes here. A press and hold on
// one of their spaces offers Move up and Move down (#1243). Waiting for you
// (#1262) shows above the list, and the "…" has it with New comments. Two
// tiles above the spaces open Favourites and Recent (#1799).
import { Ionicons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { SpaceId } from '@wikistow/contracts';
import {
  Fragment,
  use,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ComponentRef,
  type ReactNode,
} from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { isolated, type PlaceRow } from '../pages';
import { space, themed, useColors } from '../theme';
import { filled } from '../words';
import { BottomSheet } from './bottom-sheet';
import { heldRow, HOLD_MENU, HoldMenu } from './context-menu';
import { ACTION_SYMBOLS } from './native-header';
import {
  Failed,
  Loading,
  PagesToolsContext,
  Refresh,
  useAskingFirst,
  type PagesParams,
  type PagesTools,
} from './PagesTab';
import { PendingOwnerWork, useOwnerWorkFollows } from './PendingOwnerWork';
import { BarredScreen, MenuSheet, PlaceBar } from './PlaceBar';
import { newsSections, usePlaceLists, usePlaceNews, usePlacesHeld } from './place-lists';
import { PlaceTile } from './PlaceTile';
import { actionLabel, useSpaceOrder, useSpaceOrders } from './SpaceScreens';
import { underTabBar } from './tab-bar';

export function SpacesScreen({ navigation }: NativeStackScreenProps<PagesParams, 'Places'>) {
  const tools = use(PagesToolsContext);
  if (!tools) throw new Error('The Pages tab is drawn outside its tools');
  const { words } = tools;
  const styles = useStyles();
  const colors = useColors();
  const lists = usePlaceLists(tools);
  const orders = useSpaceOrders(tools);
  const news = usePlaceNews(tools, navigation);
  useOwnerWorkFollows(tools, news.work.read);
  const { workDismissed, dismissWork, workAsked } = usePlacesHeld();
  const [asking, ask] = useAskingFirst(tools.connection);
  const [menu, setMenu] = useState(false);
  // The space whose Move up and Move down show, from a long press on its row, on Android.
  const [ordering, setOrdering] = useState<PlaceRow | null>(null);
  // Waiting for you asked for in a "…": its card is at the top.
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  useEffect(() => {
    if (workAsked > 0) scroll.current?.scrollTo({ y: 0, animated: true });
  }, [workAsked]);
  // Goes to the screen already opened rather than open another, as for a second tap on its way.
  const open = ({ spaceId, folderId }: PlaceRow) =>
    navigation.navigate('Space', { spaceId, folderId });
  // Signed out: nothing loaded shows, and nothing opens, while the phone forgets the session.
  if (lists.signedOut) {
    return (
      <BarredScreen>
        <Loading />
      </BarredScreen>
    );
  }
  const spaces = lists.spaces.rows;
  const shared = lists.shared.rows ?? [];
  return (
    <BarredScreen>
      <PlaceBar
        tools={tools}
        navigation={navigation}
        onMenu={() => setMenu(true)}
        menuLabel={news.labelled(filled(words.manage.actionsFor, { name: words.pages.spaces }))}
        fresh={news.fresh}
        native={{ scope: '', sections: newsSections(words, news.items) }}
      />
      <ScrollView
        {...underTabBar}
        ref={scroll}
        testID="places"
        contentContainerStyle={styles.list}
        refreshControl={
          <Refresh refreshing={asking || lists.refreshing} refresh={() => void ask(lists.reload)} />
        }
      >
        {lists.failure && <Failed failure={lists.failure} retry={() => void ask(lists.reload)} />}
        {/* What the spaces this person owns wait on from them (#1262). */}
        {!workDismissed && (
          <View style={styles.work}>
            <PendingOwnerWork
              tools={tools}
              navigation={navigation}
              work={news.work}
              onDismiss={dismissWork}
            />
          </View>
        )}
        {/* Favourites and Recent (#1733), each on a screen of its own, so the spaces stay in sight (#1799). */}
        <View style={styles.tiles}>
          <ListTile
            icon="star-outline"
            title={words.favourites.title}
            testID="open-favourites"
            onPress={() => navigation.navigate('Favourites')}
          />
          <ListTile
            icon="time-outline"
            title={words.recent.title}
            testID="open-recent"
            onPress={() => navigation.navigate('Recent')}
          />
        </View>
        <Text style={styles.section} accessibilityRole="header">
          {words.pages.spaces}
        </Text>
        {spaces?.length === 0 && <Text style={styles.empty}>{words.pages.noSpaces}</Text>}
        {spaces?.map((row) => {
          const line = (
            <PlaceLine
              row={row}
              onPress={() => open(row)}
              onLongPress={() => setOrdering(row)}
              actionsLabel={filled(words.manage.actionsFor, { name: isolated(row.name) })}
            />
          );
          return HOLD_MENU ? (
            <OrderMenu key={row.key} tools={tools} orders={orders} row={row} open={() => open(row)}>
              {line}
            </OrderMenu>
          ) : (
            <Fragment key={row.key}>{line}</Fragment>
          );
        })}
        {!spaces && lists.spaces.loading && (
          <ActivityIndicator
            style={styles.line}
            color={colors.primary}
            accessibilityLabel={words.pages.loading}
          />
        )}
        <Pressable
          testID="places-new-space"
          accessibilityRole="button"
          accessibilityLabel={words.spaces.newSpace}
          onPress={() => navigation.navigate('NewSpace')}
          style={({ pressed }) => [styles.line, pressed && styles.pressed]}
        >
          <View style={styles.addTile}>
            <Ionicons name="add" size={22} color={colors.primary} />
          </View>
          <Text style={[styles.name, { color: colors.primary }]}>{words.spaces.newSpace}</Text>
        </Pressable>
        {shared.length > 0 && (
          <Text style={styles.section} accessibilityRole="header">
            {words.pages.shared}
          </Text>
        )}
        {shared.map((row) => (
          <PlaceLine key={row.key} row={row} onPress={() => open(row)} />
        ))}
        {spaces && !lists.shared.rows && lists.shared.loading && (
          <ActivityIndicator
            style={styles.line}
            color={colors.primary}
            accessibilityLabel={words.pages.loading}
          />
        )}
      </ScrollView>
      {menu && (
        <MenuSheet
          tools={tools}
          title={words.pages.spaces}
          items={news.items}
          close={() => setMenu(false)}
        />
      )}
      {ordering && (
        <BottomSheet
          close={() => setOrdering(null)}
          closeLabel={words.edit.cancel}
          testID="space-order"
          style={styles.sheet}
        >
          <OrderStep tools={tools} row={ordering} done={() => setOrdering(null)} />
        </BottomSheet>
      )}
    </BarredScreen>
  );
}

/** Opens Favourites or Recent: half the width, or all of it where the words are large. */
function ListTile({
  icon,
  title,
  testID,
  onPress,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  title: string;
  testID: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={onPress}
      style={({ pressed }) => [styles.tile, pressed && styles.tilePressed]}
    >
      <Ionicons name={icon} size={22} color={colors.primary} />
      <Text style={styles.tileName}>{title}</Text>
    </Pressable>
  );
}

/** A space or something shared; a tap opens it. */
function PlaceLine({
  row,
  onPress,
  onLongPress,
  actionsLabel,
}: {
  row: PlaceRow;
  onPress: () => void;
  /** A space's Move up and Move down (#1243), also a screen reader's action on the row. */
  onLongPress?: () => void;
  actionsLabel?: string;
}) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <Pressable
      testID={`place-${row.key}`}
      accessibilityRole="button"
      accessibilityLabel={row.detail ? `${isolated(row.name)}, ${row.detail}` : row.name}
      // As the tree's rows: on iOS the press stays the press, and only the sheet is added.
      {...(onLongPress && {
        accessibilityActions:
          Platform.OS === 'ios'
            ? [{ name: 'longpress', label: actionsLabel }]
            : [{ name: 'activate' }, { name: 'longpress', label: actionsLabel }],
        onAccessibilityAction: ({ nativeEvent }: { nativeEvent: { actionName: string } }) =>
          nativeEvent.actionName === 'longpress' ? onLongPress() : onPress(),
        // iOS's own menu opens for the hold (`OrderMenu`).
        onLongPress: heldRow(onLongPress),
      })}
      onPress={onPress}
      style={({ pressed }) => [styles.line, pressed && styles.pressed]}
    >
      <PlaceTile row={row} size={40} />
      <View style={styles.grow}>
        <Text style={styles.name} numberOfLines={1}>
          {row.name}
        </Text>
        {row.detail && (
          <Text style={styles.detail} numberOfLines={1}>
            {row.detail}
          </Text>
        )}
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.muted} />
    </Pressable>
  );
}

/** The same on iOS, in the menu a press and hold on the space's row opens (#1518). */
function OrderMenu({
  tools,
  orders,
  row,
  open,
  children,
}: {
  tools: PagesTools;
  orders: ReturnType<typeof useSpaceOrders>;
  row: PlaceRow;
  open: () => void;
  children: ReactNode;
}) {
  const spaceId = row.spaceId as SpaceId;
  const sections = () => [
    orders.offers(spaceId).flatMap(({ action, held }) =>
      action === 'moveUp' || action === 'moveDown'
        ? [
            {
              key: action,
              label: actionLabel(tools.words, action),
              symbol: ACTION_SYMBOLS[action],
              why: held && tools.words.manage.needsConnection,
              run: () => void orders.move(spaceId, action),
            },
          ]
        : [],
    ),
  ];
  return (
    <HoldMenu scope={row.key} open={open} sections={sections}>
      {children}
    </HoldMenu>
  );
}

/** Move up and Move down for one of the person's spaces, in a sheet of their own. */
function OrderStep({ tools, row, done }: { tools: PagesTools; row: PlaceRow; done: () => void }) {
  const styles = useStyles();
  const colors = useColors();
  const { words } = tools;
  const { offers, waiting, move } = useSpaceOrder(tools, row.spaceId as SpaceId);
  // Gone from the list, or nothing to offer: the sheet closes.
  useEffect(() => {
    if (offers.length === 0 && !waiting) done();
  }, [offers.length, waiting, done]);
  return (
    <View testID="space-sheet" style={styles.lines}>
      <Text style={styles.title} accessibilityRole="header" numberOfLines={2}>
        {row.name}
      </Text>
      {offers.map(({ action, held }) => (
        <Pressable
          key={action}
          testID={`space-${action}`}
          accessibilityRole="button"
          accessibilityState={{ disabled: held !== null }}
          accessibilityHint={held ? words.manage.needsConnection : undefined}
          disabled={held !== null}
          onPress={() => {
            done();
            if (action === 'moveUp' || action === 'moveDown') void move(action);
          }}
          style={({ pressed }) => [styles.item, pressed && styles.itemPressed]}
        >
          <Text style={[styles.itemText, held !== null && styles.off]}>
            {actionLabel(words, action)}
          </Text>
          {held && <Text style={styles.detail}>{words.manage.needsConnection}</Text>}
        </Pressable>
      ))}
      {waiting && (
        <ActivityIndicator
          style={styles.item}
          color={colors.primary}
          accessibilityLabel={words.pages.loading}
        />
      )}
      <Pressable
        testID="space-order-back"
        accessibilityRole="button"
        onPress={done}
        style={({ pressed }) => [styles.item, pressed && styles.itemPressed]}
      >
        <Text style={[styles.itemText, { color: colors.primary }]}>{words.edit.cancel}</Text>
      </Pressable>
    </View>
  );
}

const useStyles = themed((colors) => ({
  list: { paddingHorizontal: space.small, paddingBottom: space.large, gap: 2 },
  work: { marginHorizontal: space.small, marginTop: space.small },
  grow: { flex: 1 },
  sheet: { paddingHorizontal: space.small, paddingTop: space.small },
  lines: { gap: 2, paddingBottom: space.small },
  section: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.muted,
    textTransform: 'uppercase',
    marginTop: space.medium,
    marginBottom: space.small - 4,
    marginHorizontal: space.small + 4,
  },
  empty: { fontSize: 15, color: colors.muted, padding: space.small + 4 },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small + 4,
    minHeight: 56,
    paddingHorizontal: space.small + 4,
    paddingVertical: 6,
    borderRadius: 12,
  },
  pressed: { backgroundColor: colors.card },
  tiles: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.small,
    marginTop: space.small,
    marginHorizontal: space.small,
  },
  tile: {
    flexGrow: 1,
    flexBasis: '40%',
    gap: 6,
    padding: space.small + 4,
    borderRadius: 14,
    backgroundColor: colors.card,
  },
  tilePressed: { opacity: 0.6 },
  tileName: { fontSize: 16, fontWeight: '600', color: colors.foreground },
  addTile: {
    width: 40,
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  name: { fontSize: 17, fontWeight: '600', color: colors.foreground },
  detail: { fontSize: 13, color: colors.muted },
  title: {
    fontSize: 17,
    fontWeight: '700',
    color: colors.foreground,
    marginTop: space.small,
    marginBottom: space.small,
    marginHorizontal: space.small + 4,
  },
  item: { minHeight: 48, justifyContent: 'center', paddingHorizontal: space.small + 4 },
  itemPressed: { backgroundColor: colors.background },
  itemText: { fontSize: 16, color: colors.foreground },
  off: { color: colors.muted },
}));
