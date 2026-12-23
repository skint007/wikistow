import Ellipsis from 'lucide-react-native/icons/ellipsis';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { ParamListBase } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  aroundGlass,
  aroundSolid,
  arranged,
  BAR,
  fitted,
  FLOAT,
  menuSections,
  type PageAction,
} from '../page-actions';
import { GLASS, GlassView } from './glass';
import { Icon, ICON_SIZE } from './icons';
import type { MenuEntry } from '../header-menu';
import { GLYPH_SYMBOLS, NATIVE_HEADER, useNativeHeader } from './native-header';
import { useNoticeLift } from './Notice';
import { GLYPHS } from './page-glyphs';
import { space, themed, useColors } from '../theme';
import type { Words } from '../words';

/** A menu row's glyph, beside its label at the sheet's text size. */
const MENU_ICON = 20;

/**
 * How far a label on glass grows with the phone's text size: as far as its
 * pill holds. As on the system's bars, which grow theirs no more than this,
 * holding an item shows it large instead.
 */
const LABEL_GROWS = GLASS ? { maxFontSizeMultiplier: 1.6 } : {};

/** How far up the bar floats, over the phone's `bottom` inset. */
const floatBottom = (bottom: number) => Math.max(FLOAT.edge, bottom - 13);

/**
 * How much of the page's end the bar covers: on glass it floats over the
 * page, which runs under it and needs that much more room at its end.
 * None where the bar has the screen's bottom to itself.
 */
export function usePageBarRoom(): number {
  const { bottom } = useSafeAreaInsets();
  return GLASS ? floatBottom(bottom) + FLOAT.height + space.small : 0;
}

/** A press on an action that waits says why, as the web's hint does, rather than doing nothing. */
function press(action: PageAction) {
  if (action.busy || action.disabled) return;
  if (action.waits) Alert.alert(action.label, action.waits);
  else action.run();
}

/**
 * The page's bar, at the bottom of the screen in the tab bar's place
 * (Navigation B, #1013, #1502): History, Comments and Share as their icons,
 * spaced evenly, then Edit at the right, a compact filled pill with its
 * label (#1508); and "…" at the header's right with the rest, as a sheet
 * from the bottom, each row its glyph and label. Each drawn with the app's
 * Lucide icons, as the web's (`GLYPHS`). Drawn only with something in it. The primary label is
 * measured as drawn, and its item made at least as wide: the icons that
 * don't fit beside it go to the top of the menu (`fitted`, #1488), so it
 * isn't shrunk, nor cut short but where it is too wide for the bar alone.
 *
 * Where the phone draws Liquid Glass (iOS 26 on, #1518) the bar floats over
 * the page: the icons in one pill, and Edit apart in its own, tinted in the
 * primary colour. The page runs under both (`usePageBarRoom`).
 */
export function PageBar({
  actions,
  words,
  scope,
}: {
  actions: readonly (PageAction | null | false | undefined)[];
  words: Words;
  /**
   * The page and its access as they stand, which a choice made in the menu
   * holds to: changed while the sheet closes, the choice is dropped.
   */
  scope: string;
}) {
  const colors = useColors();
  const styles = useStyles();
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  // Below the phone's own bar or home indicator, as the tab bar was.
  const { bottom } = useSafeAreaInsets();
  const given = arranged(actions);
  // Each label's width as drawn, by its text, and the bar's own.
  const [labelWidths, setLabelWidths] = useState<Readonly<Record<string, number>>>({});
  const [room, setRoom] = useState(0);
  const fit = fitted(
    given.bar,
    given.menu,
    (label) => labelWidths[label],
    room,
    GLASS ? aroundGlass : aroundSolid,
  );
  const { bar, menu } = fit ?? given;
  // The notice above the tab bar sits above this bar while its page is in front.
  const focused = useIsFocused();
  const [height, setHeight] = useState(0);
  useNoticeLift(height, focused);
  // As they are now, for a choice run once the sheet has gone.
  const now = useRef({ given, scope });
  now.current = { given, scope };
  const [open, setOpen] = useState(false);
  // What was chosen in the menu, run once the sheet has gone: iOS shows
  // nothing else, an Alert or another screen, while a sheet is closing.
  const chosen = useRef<{ id: string; scope: string } | null>(null);
  const runChosen = () => {
    const picked = chosen.current;
    chosen.current = null;
    if (!picked || picked.scope !== now.current.scope) return;
    // The action as offered now, if it still is, on the bar or in the menu.
    const { bar: onBar, menu: inMenu } = now.current.given;
    const action = [...inMenu, ...onBar].find((each) => each.id === picked.id);
    if (action) press(action);
  };
  useEffect(() => {
    if (!open && Platform.OS !== 'ios') runChosen();
  }, [open]);
  // The menu's actions went while it was open, as the page changed: it closes.
  const hasMenu = menu.length > 0;
  // One of the menu's running, as Publish: "…" shows it working (#1502).
  const menuBusy = menu.some(({ busy }) => busy);
  useEffect(() => {
    if (!hasMenu) setOpen(false);
  }, [hasMenu]);
  // On iOS the "…" is the system's, its menu too (#1518). A choice there is
  // run as one in the sheet: only while the page and its access are those
  // it was offered for.
  const entry = (action: PageAction): MenuEntry => ({
    key: action.id,
    // Something new is said, as the menu has no dot for it.
    label:
      action.fresh && action.spoken
        ? action.spoken
        : action.count === undefined
          ? action.label
          : `${action.label} ${action.count}`,
    symbol: GLYPH_SYMBOLS[action.icon],
    why: action.waits,
    off: !!action.disabled || !!action.busy,
    destructive: action.destructive,
    run: () => {
      chosen.current = { id: action.id, scope };
      runChosen();
    },
  });
  useNativeHeader(navigation, {
    right: hasMenu
      ? [
          ...(menuBusy
            ? [{ kind: 'busy' as const, key: 'busy', label: words.pageActions.menu }]
            : []),
          {
            kind: 'menu',
            key: 'menu',
            label: words.pageActions.menu,
            scope,
            sections: menuSections(menu).map((section) => section.map(entry)),
          },
        ]
      : [],
  });
  // "…" at the header's right, while the menu has anything in it.
  useEffect(() => {
    if (NATIVE_HEADER) return;
    navigation.setOptions({
      headerRight: hasMenu
        ? () => (
            <Pressable
              testID="page-menu"
              accessibilityRole="button"
              accessibilityLabel={words.pageActions.menu}
              accessibilityState={{ expanded: open, busy: menuBusy }}
              onPress={() => setOpen(true)}
              hitSlop={12}
              style={({ pressed }) => [styles.headerMore, pressed && styles.dimmed]}
            >
              {menuBusy ? (
                <ActivityIndicator testID="page-menu-busy" color={colors.primary} />
              ) : (
                <Icon icon={Ellipsis} color={colors.primary} />
              )}
            </Pressable>
          )
        : () => null,
    });
  }, [navigation, hasMenu, menuBusy, open, words, colors, styles]);
  if (bar.length === 0 && !hasMenu) return null;
  const widthOf = (action: PageAction) => {
    const width = fit?.widths.get(action.id) ?? 0;
    return GLASS && !action.primary ? Math.min(width, FLOAT.icon) : width;
  };
  const item = (action: PageAction) => (
    <Pressable
      key={action.id}
      testID={`page-${action.id}`}
      accessibilityRole="button"
      accessibilityLabel={action.spoken ?? action.label}
      accessibilityHint={action.waits ?? undefined}
      accessibilityState={{
        disabled: !!action.waits || !!action.disabled,
        busy: !!action.busy,
      }}
      accessibilityShowsLargeContentViewer={GLASS}
      accessibilityLargeContentTitle={action.label}
      onPress={() => press(action)}
      style={({ pressed }) => [
        styles.item,
        action.primary ? [styles.primary, GLASS && styles.onGlass] : styles.icon,
        fit ? { flexGrow: 0, width: widthOf(action) } : !action.primary && styles.grows,
        (pressed || action.waits || action.disabled) && styles.dimmed,
      ]}
    >
      {action.busy ? (
        <ActivityIndicator color={action.primary ? colors.onPrimary : colors.foreground} />
      ) : (
        <View>
          <Icon
            icon={GLYPHS[action.icon]}
            size={action.primary ? BAR.icon : ICON_SIZE}
            color={action.primary ? colors.onPrimary : colors.foreground}
          />
          {action.fresh && <View style={styles.dot} testID={`page-${action.id}-new`} />}
          {/* Beside the icon: the icons have no label to say it. */}
          {action.count !== undefined && (
            <Text style={styles.count} testID={`page-${action.id}-count`}>
              {action.count}
            </Text>
          )}
        </View>
      )}
      {/* The others' labels are spoken (`accessibilityLabel`), not drawn. */}
      {action.primary && (
        <Text {...LABEL_GROWS} numberOfLines={1} style={[styles.label, styles.primaryLabel]}>
          {action.label}
        </Text>
      )}
    </Pressable>
  );
  return (
    <View
      style={
        GLASS
          ? [styles.floating, { bottom: floatBottom(bottom) }]
          : [styles.bar, { paddingBottom: 6 + bottom }, bar.length === 0 && styles.empty]
      }
      // The page between and around the pills is still the page's to touch.
      pointerEvents={GLASS ? 'box-none' : 'auto'}
      testID="page-bar"
      onLayout={({ nativeEvent }) => {
        const { height: drawn } = nativeEvent.layout;
        setHeight(GLASS && drawn > 0 ? drawn + floatBottom(bottom) : drawn);
        setRoom(nativeEvent.layout.width);
      }}
    >
      {/* The primary label, drawn unseen at its own width, which decides what fits. */}
      <View
        style={styles.measures}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {[...new Set(given.bar.filter(({ primary }) => primary).map(({ label }) => label))].map(
          (label) => (
            <Text
              key={label}
              {...LABEL_GROWS}
              numberOfLines={1}
              style={styles.label}
              onLayout={({ nativeEvent }) => {
                const width = Math.ceil(nativeEvent.layout.width);
                setLabelWidths((now) => (now[label] === width ? now : { ...now, [label]: width }));
              }}
            >
              {label}
            </Text>
          ),
        )}
      </View>
      {!GLASS ? (
        bar.map(item)
      ) : (
        <>
          {bar.some(({ primary }) => !primary) && (
            <GlassView style={styles.pill} colorScheme={colors.scheme} isInteractive>
              {bar.filter(({ primary }) => !primary).map(item)}
            </GlassView>
          )}
          <View
            style={[styles.between, bar.every(({ primary }) => primary) && styles.alone]}
            pointerEvents="none"
          />
          {bar
            .filter(({ primary }) => primary)
            .map((action) => (
              <GlassView
                key={action.id}
                style={[styles.pill, styles.shrinks]}
                colorScheme={colors.scheme}
                tintColor={colors.primary}
                isInteractive
              >
                {item(action)}
              </GlassView>
            ))}
        </>
      )}
      <Modal
        visible={open}
        transparent
        animationType="slide"
        onRequestClose={() => setOpen(false)}
        onDismiss={runChosen}
      >
        {/* Cancel, below, is what a screen reader offers: the backdrop isn't read twice. */}
        <Pressable style={styles.backdrop} accessible={false} onPress={() => setOpen(false)} />
        <View
          style={[styles.sheet, { paddingBottom: space.large + bottom }]}
          accessibilityRole="menu"
          testID="page-menu-sheet"
        >
          <ScrollView>
            {menu.map((action) => (
              <Pressable
                key={action.id}
                testID={`page-${action.id}`}
                accessibilityRole="menuitem"
                accessibilityLabel={action.spoken ?? action.label}
                accessibilityHint={action.waits ?? undefined}
                accessibilityState={{
                  disabled: !!action.waits || !!action.disabled || !!action.busy,
                  busy: !!action.busy,
                }}
                onPress={() => {
                  chosen.current = { id: action.id, scope };
                  setOpen(false);
                }}
                style={({ pressed }) => [styles.row, pressed && styles.pressedRow]}
              >
                <View style={styles.rowLine}>
                  {/* Its glyph before its label, as the web's menu draws each item (#1508). */}
                  <Icon
                    icon={GLYPHS[action.icon]}
                    size={MENU_ICON}
                    color={
                      // Dimmed while it waits, as its label is, before the problem colour.
                      action.waits || action.disabled || action.busy
                        ? colors.muted
                        : action.destructive
                          ? colors.problem
                          : colors.foreground
                    }
                  />
                  <Text
                    style={[
                      styles.rowLabel,
                      action.destructive && styles.destructive,
                      (!!action.waits || !!action.disabled || !!action.busy) && styles.waiting,
                    ]}
                  >
                    {/* A bar action moved here keeps its count and its dot. */}
                    {action.count === undefined ? action.label : `${action.label} ${action.count}`}
                  </Text>
                  {action.fresh && <View style={styles.rowDot} testID={`page-${action.id}-new`} />}
                  {action.busy && <ActivityIndicator size="small" color={colors.primary} />}
                </View>
                {action.waits && <Text style={styles.hint}>{action.waits}</Text>}
              </Pressable>
            ))}
            <Pressable
              testID="page-menu-cancel"
              accessibilityRole="button"
              onPress={() => setOpen(false)}
              style={({ pressed }) => [styles.row, styles.cancel, pressed && styles.pressedRow]}
            >
              <Text style={styles.cancelLabel}>{words.edit.cancel}</Text>
            </Pressable>
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

const useStyles = themed((colors) => ({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: BAR.gap,
    // A primary item alone sits at the right, where it is beside the icons.
    justifyContent: 'flex-end',
    paddingHorizontal: BAR.edge,
    paddingTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.card,
  },
  // On glass: over the page's end, and beneath the keyboard, not pushed up by it.
  floating: {
    position: 'absolute',
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: FLOAT.edge,
  },
  pill: {
    height: FLOAT.height,
    borderRadius: FLOAT.height / 2,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: FLOAT.inset,
  },
  between: { flexGrow: 1, minWidth: BAR.gap },
  // No icons beside Edit: no gap, and Edit cut short before it leaves the screen.
  alone: { minWidth: 0 },
  shrinks: { flexShrink: 1 },
  // Edit's colour is its glass's, whose whole height it takes.
  onGlass: { backgroundColor: 'transparent', minHeight: FLOAT.height },
  // Only the menu's sheet: nothing drawn but the phone's edge.
  empty: { paddingTop: 0, borderTopWidth: 0 },
  item: {
    flexShrink: 1,
    minWidth: BAR.target,
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // An icon alone, at least a tap target wide (`item`).
  icon: { flexShrink: 0 },
  // Edit, a filled pill, its icon beside its label, at least a third of the bar (#1508).
  primary: {
    minWidth: BAR.primary,
    flexDirection: 'row',
    gap: BAR.between,
    paddingHorizontal: BAR.inset,
    backgroundColor: colors.primary,
  },
  // An icon before the bar is measured: an even share of what Edit leaves.
  // Once it is, each item is given its width (`fitted`), and shrinking
  // takes up a rounding.
  grows: { flexGrow: 1, flexBasis: 0 },
  headerMore: { paddingHorizontal: 4, minWidth: 32, alignItems: 'center' },
  measures: { position: 'absolute', left: 0, top: 0, opacity: 0, alignItems: 'flex-start' },
  dimmed: { opacity: 0.55 },
  label: { fontSize: 15, fontWeight: '600', color: colors.primary },
  primaryLabel: { color: colors.onPrimary, flexShrink: 1 },
  count: {
    position: 'absolute',
    top: -6,
    left: 20,
    fontSize: 11,
    fontWeight: '700',
    color: colors.muted,
  },
  // The web's update dot (`bg-update-dot`).
  dot: {
    position: 'absolute',
    top: -1,
    left: -8,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.dot,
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
  row: { minHeight: 52, justifyContent: 'center', paddingHorizontal: space.edge, gap: 2 },
  pressedRow: { backgroundColor: colors.background },
  rowLine: { flexDirection: 'row', alignItems: 'center', gap: space.medium },
  rowLabel: { flexShrink: 1, fontSize: 17, color: colors.foreground },
  rowDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.dot },
  destructive: { color: colors.problem },
  waiting: { color: colors.muted },
  // Under the label, past the glyph.
  hint: { fontSize: 13, color: colors.muted, marginLeft: MENU_ICON + space.medium },
  cancel: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  cancelLabel: { fontSize: 17, fontWeight: '600', color: colors.primary },
}));
