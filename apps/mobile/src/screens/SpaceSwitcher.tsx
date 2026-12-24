// The space switcher (#1501): a sheet from the Pages tab's top bar that
// lists the person's spaces, then what is shared with them, in the order
// and with the looks the spaces list had, then New space. A long press on
// one of their spaces offers Move up and Move down (#1243) in the same
// sheet, as iOS can refuse a second sheet over the first.
import { Ionicons } from '@expo/vector-icons';
import type { SpaceId } from '@wikistow/contracts';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { isolated, type PlaceRow } from '../pages';
import { space, themed, useColors } from '../theme';
import { filled } from '../words';
import { BottomSheet } from './bottom-sheet';
import { heldRow, HOLD_MENU, HoldMenu } from './context-menu';
import { ACTION_SYMBOLS } from './native-header';
import type { PagesTools } from './PagesTab';
import { Picture } from './Picture';
import { actionLabel, useSpaceOrder, useSpaceOrders } from './SpaceScreens';

/** A place's tile: its image, else its icon, else its emoji or initials, as the spaces list drew it. */
export function PlaceTile({ row, size }: { row: PlaceRow; size: number }) {
  const styles = useStyles();
  return (
    <View style={[styles.tile, { width: size, height: size, borderRadius: size / 4 }]}>
      <Picture
        image={row.image}
        symbol={row.symbol}
        size={Math.round(size * 0.6)}
        emoji={
          <Text style={[styles.tileText, { fontSize: Math.round(size * 0.5) }]} numberOfLines={1}>
            {row.badge}
          </Text>
        }
      />
    </View>
  );
}

export function SpaceSwitcher({
  tools,
  spaces,
  shared,
  loading,
  current,
  pick,
  newSpace,
  close,
}: {
  tools: PagesTools;
  /** The person's spaces, or null while not known. */
  spaces: readonly PlaceRow[] | null;
  shared: readonly PlaceRow[];
  /** A list is still being loaded the first time: a spinner under what it has. */
  loading: boolean;
  /** The place shown now: a whole space shared is ticked in both lists. */
  current: { spaceId: string; folderId: string | null } | null;
  pick: (row: PlaceRow) => void;
  newSpace: () => void;
  close: () => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  const { words } = tools;
  const orders = useSpaceOrders(tools);
  // The space whose Move up and Move down show, from a long press on its row.
  const [ordering, setOrdering] = useState<PlaceRow | null>(null);
  return (
    <BottomSheet
      close={close}
      closeLabel={words.edit.cancel}
      testID="space-switcher-sheet"
      style={styles.sheet}
    >
      {ordering ? (
        <OrderStep tools={tools} row={ordering} done={() => setOrdering(null)} failed={close} />
      ) : (
        <ScrollView contentContainerStyle={styles.lines}>
          <Text style={styles.section} accessibilityRole="header">
            {words.pages.spaces}
          </Text>
          {spaces?.length === 0 && <Text style={styles.empty}>{words.pages.noSpaces}</Text>}
          {spaces?.map((row) => {
            const line = (
              <PlaceLine
                row={row}
                current={
                  !!current && row.spaceId === current.spaceId && row.folderId === current.folderId
                }
                onPress={() => pick(row)}
                onLongPress={() => setOrdering(row)}
                actionsLabel={filled(words.manage.actionsFor, { name: isolated(row.name) })}
              />
            );
            return HOLD_MENU ? (
              <OrderMenu
                key={row.key}
                tools={tools}
                orders={orders}
                row={row}
                open={() => pick(row)}
                failed={close}
              >
                {line}
              </OrderMenu>
            ) : (
              <Fragment key={row.key}>{line}</Fragment>
            );
          })}
          {shared.length > 0 && (
            <Text style={styles.section} accessibilityRole="header">
              {words.pages.shared}
            </Text>
          )}
          {shared.map((row) => (
            <PlaceLine
              key={row.key}
              row={row}
              current={
                !!current && row.spaceId === current.spaceId && row.folderId === current.folderId
              }
              onPress={() => pick(row)}
            />
          ))}
          {loading && (
            <ActivityIndicator
              style={styles.line}
              color={colors.primary}
              accessibilityLabel={words.pages.loading}
            />
          )}
          <Pressable
            testID="places-new-space"
            accessibilityRole="button"
            onPress={newSpace}
            style={({ pressed }) => [styles.line, styles.newSpace, pressed && styles.pressed]}
          >
            <View style={[styles.tile, styles.addTile]}>
              <Ionicons name="add" size={22} color={colors.primary} />
            </View>
            <Text style={[styles.name, { color: colors.primary }]}>{words.spaces.newSpace}</Text>
          </Pressable>
        </ScrollView>
      )}
    </BottomSheet>
  );
}

/** A space or something shared, in the switcher; the one shown now is ticked. */
function PlaceLine({
  row,
  current,
  onPress,
  onLongPress,
  actionsLabel,
}: {
  row: PlaceRow;
  current: boolean;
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
      accessibilityState={{ selected: current }}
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
      style={({ pressed }) => [styles.line, (pressed || current) && styles.pressed]}
    >
      <PlaceTile row={row} size={36} />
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
      {current && <Ionicons name="checkmark" size={20} color={colors.primary} />}
    </Pressable>
  );
}

/** The same on iOS, in the menu a press and hold on the space's row opens (#1518). */
function OrderMenu({
  tools,
  orders,
  row,
  open,
  failed,
  children,
}: {
  tools: PagesTools;
  orders: ReturnType<typeof useSpaceOrders>;
  row: PlaceRow;
  open: () => void;
  /** A move refused: the switcher goes, so the notice saying so isn't behind it. */
  failed: () => void;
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
              run: () => void orders.move(spaceId, action).then((moved) => moved || failed()),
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

/** Move up and Move down for one of the person's spaces, in the switcher's sheet. */
function OrderStep({
  tools,
  row,
  done,
  failed,
}: {
  tools: PagesTools;
  row: PlaceRow;
  done: () => void;
  /** A move refused: the switcher goes, so the notice saying so isn't behind it. */
  failed: () => void;
}) {
  const styles = useStyles();
  const colors = useColors();
  const { words } = tools;
  const { offers, waiting, move } = useSpaceOrder(tools, row.spaceId as SpaceId);
  // Gone from the list, or nothing to offer: back to the list.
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
            if (action === 'moveUp' || action === 'moveDown')
              void move(action).then((moved) => moved || failed());
          }}
          style={({ pressed }) => [styles.item, pressed && styles.pressed]}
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
        style={({ pressed }) => [styles.item, pressed && styles.pressed]}
      >
        <Text style={[styles.itemText, { color: colors.primary }]}>{words.edit.cancel}</Text>
      </Pressable>
    </View>
  );
}

const useStyles = themed((colors) => ({
  grow: { flex: 1 },
  sheet: { maxHeight: '80%', paddingHorizontal: space.small, paddingTop: space.small },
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
    minHeight: 52,
    paddingHorizontal: space.small + 4,
    paddingVertical: 6,
    borderRadius: 12,
  },
  newSpace: { marginTop: space.small },
  pressed: { backgroundColor: colors.background },
  tile: {
    overflow: 'hidden',
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addTile: {
    width: 36,
    height: 36,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: 'transparent',
  },
  tileText: { fontWeight: '700', color: colors.foreground },
  name: { fontSize: 16, fontWeight: '600', color: colors.foreground },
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
  itemText: { fontSize: 16, color: colors.foreground },
  off: { color: colors.muted },
}));
