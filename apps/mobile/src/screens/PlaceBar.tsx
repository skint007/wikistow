// The bar at the top of the Pages tab's list of spaces and of a place
// (#1501, #1630), with the Offline pill and the "…". On iOS it is the
// header's (#1518); Android draws it here.
import { Ionicons } from '@expo/vector-icons';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSyncExternalStore, type ReactNode } from 'react';
import { Alert, Pressable, Text, useWindowDimensions, View } from 'react-native';
import type { HeaderItem } from '../header-menu';
import { isolated, keptAsOf, shown, type PlaceRow } from '../pages';
import { space, themed, useColors } from '../theme';
import { filled } from '../words';
import { BottomSheet } from './bottom-sheet';
import { NATIVE_HEADER, useNativeHeader } from './native-header';
import type { ExtraItem } from './NodeSheet';
import { whenOf, type PagesParams, type PagesTools } from './PagesTab';
import { SymbolIcon } from './Picture';
import { PlaceTile } from './PlaceTile';
import { TITLE_GROWS } from './stack-header';
import { ClearOfBars } from './tab-bar';

/** A screen below the status bar: on Android it draws its own bar; on iOS it starts below the header. */
export function BarredScreen({ children }: { children: ReactNode }) {
  const sheet = useStyles();
  return (
    <ClearOfBars top={!NATIVE_HEADER} style={sheet.screen}>
      {children}
    </ClearOfBars>
  );
}

/**
 * The bar: a place's look and name after a way back, or, with no `place`
 * given, the list's title, which iOS draws large in the header itself.
 */
export function PlaceBar({
  tools,
  navigation,
  place,
  onMenu,
  menuLabel,
  fresh,
  native,
  busy = false,
}: {
  tools: PagesTools;
  navigation: Pick<NativeStackNavigationProp<PagesParams>, 'setOptions' | 'goBack'>;
  /** The place shown: its name as its tree has it now, and its row, or null while not known. */
  place?: { row: PlaceRow | null; name: string };
  /** The "…" pressed, on Android, and what it is called. */
  onMenu: () => void;
  menuLabel: string;
  /** Something in it is new, or waits for the person. */
  fresh: boolean;
  /** Its entries, as iOS's header has them, and what they act on. */
  native: Pick<Extract<HeaderItem, { kind: 'menu' }>, 'scope' | 'sections'>;
  /** An action chosen in it still runs. */
  busy?: boolean;
}) {
  const sheet = useStyles();
  const colors = useColors();
  const { words } = tools;
  const { width } = useWindowDimensions();
  const offline = useOfflineNote(tools);
  const label = fresh ? filled(words.comments.buttonNew, { label: menuLabel }) : menuLabel;
  const title = place && (
    <View
      style={[
        sheet.place,
        // On iOS, what the back button and the header's buttons at its right leave.
        NATIVE_HEADER && { maxWidth: width - (offline ? 232 : 180) },
      ]}
    >
      {place.row && <PlaceTile row={place.row} size={30} />}
      <Text
        testID="place-name"
        accessibilityRole="header"
        style={sheet.name}
        numberOfLines={1}
        {...(NATIVE_HEADER && { maxFontSizeMultiplier: TITLE_GROWS })}
      >
        {place.name}
      </Text>
    </View>
  );
  useNativeHeader(navigation, {
    ...(title && {
      left: [
        {
          kind: 'custom',
          key: 'place',
          shows: JSON.stringify([place, colors.palette, width, offline !== null]),
          element: title,
        },
      ],
    }),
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
      { kind: 'menu', key: 'menu', label, fresh, ...native },
    ],
  });
  if (NATIVE_HEADER) return null;
  return (
    <View style={sheet.bar}>
      {place ? (
        <>
          <Pressable
            testID="place-back"
            accessibilityRole="button"
            accessibilityLabel={words.spaceMoves.back}
            onPress={() => navigation.goBack()}
            hitSlop={12}
            style={({ pressed }) => [sheet.button, pressed && sheet.dimmed]}
          >
            <Ionicons name="arrow-back" size={24} color={colors.foreground} />
          </Pressable>
          {title}
        </>
      ) : (
        <Text style={sheet.title} accessibilityRole="header" numberOfLines={1}>
          {words.pages.spaces}
        </Text>
      )}
      <View style={sheet.grow} />
      <OfflinePill tools={tools} />
      <Pressable
        testID="tree-actions"
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onMenu}
        hitSlop={12}
        style={({ pressed }) => [sheet.button, pressed && sheet.dimmed]}
      >
        <Ionicons name="ellipsis-horizontal" size={22} color={colors.foreground} />
        {fresh && <View testID="new-dot" style={sheet.dot} />}
      </Pressable>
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

/**
 * The "…" as a sheet of its own, on Android, for what needs no tree: the
 * list of spaces', and a place's while its tree can't be shown.
 */
export function MenuSheet({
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
  return (
    <BottomSheet
      close={close}
      closeLabel={tools.words.edit.cancel}
      testID="node-sheet"
      style={sheet.sheet}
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
    </BottomSheet>
  );
}

const useStyles = themed((colors) => ({
  screen: { flex: 1, backgroundColor: colors.background },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    minHeight: 56,
    paddingHorizontal: space.medium,
  },
  place: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: space.small + 2 },
  name: { flexShrink: 1, fontSize: 22, fontWeight: '800', color: colors.foreground },
  title: { flexShrink: 1, fontSize: 28, fontWeight: '800', color: colors.foreground },
  dimmed: { opacity: 0.5 },
  grow: { flex: 1 },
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
  button: { padding: 6 },
  dot: {
    position: 'absolute',
    top: 4,
    end: 2,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.dot,
  },
  sheet: { maxHeight: undefined, paddingHorizontal: space.medium, gap: space.small },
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
