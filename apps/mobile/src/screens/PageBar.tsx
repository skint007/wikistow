import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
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
import { useIsFocused } from '@react-navigation/native';
import { arranged, type PageAction } from '../page-actions';
import { useNoticeLift } from './Notice';
import { space, themed, useColors } from '../theme';
import type { Words } from '../words';

type Icon = ComponentProps<typeof Ionicons>['name'];

/** A press on an action that waits says why, as the web's hint does, rather than doing nothing. */
function press(action: PageAction) {
  if (action.busy || action.disabled) return;
  if (action.waits) Alert.alert(action.label, action.waits);
  else action.run();
}

/**
 * The page's bar, at the bottom of the screen (Navigation B, #1013): its
 * actions, then "…" with the rest, as a sheet from the bottom. Drawn only
 * with something in it.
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
  const { bar, menu } = arranged(actions);
  // The notice above the tab bar sits above this bar while its page is in front.
  const focused = useIsFocused();
  const [height, setHeight] = useState(0);
  useNoticeLift(height, focused);
  // As they are now, for a choice run once the sheet has gone.
  const now = useRef({ menu, scope });
  now.current = { menu, scope };
  const [open, setOpen] = useState(false);
  // What was chosen in the menu, run once the sheet has gone: iOS shows
  // nothing else, an Alert or another screen, while a sheet is closing.
  const chosen = useRef<{ id: string; scope: string } | null>(null);
  const runChosen = () => {
    const picked = chosen.current;
    chosen.current = null;
    if (!picked || picked.scope !== now.current.scope) return;
    // The action as offered now, if it still is.
    const action = now.current.menu.find((each) => each.id === picked.id);
    if (action) press(action);
  };
  useEffect(() => {
    if (!open && Platform.OS !== 'ios') runChosen();
  }, [open]);
  // The menu's actions went while it was open, as the page changed: it closes.
  const hasMenu = menu.length > 0;
  useEffect(() => {
    if (!hasMenu) setOpen(false);
  }, [hasMenu]);
  if (bar.length === 0 && !hasMenu) return null;
  return (
    <View
      style={styles.bar}
      testID="page-bar"
      onLayout={({ nativeEvent }) => setHeight(nativeEvent.layout.height)}
    >
      {bar.map((action) => (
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
          onPress={() => press(action)}
          style={({ pressed }) => [
            styles.item,
            action.primary && styles.primary,
            (pressed || action.waits || action.disabled) && styles.dimmed,
          ]}
        >
          {action.busy ? (
            <ActivityIndicator color={action.primary ? colors.onPrimary : colors.primary} />
          ) : (
            <View>
              <Ionicons
                name={action.icon as Icon}
                size={22}
                color={action.primary ? colors.onPrimary : colors.primary}
              />
              {action.fresh && <View style={styles.dot} testID={`page-${action.id}-new`} />}
              {/* Beside the icon, not in the label, which a long word cuts short. */}
              {action.count !== undefined && (
                <Text style={styles.count} testID={`page-${action.id}-count`}>
                  {action.count}
                </Text>
              )}
            </View>
          )}
          {/* iOS's type is wider than Android's: "Comments" beside Publish
              was cut to "Comm…" there, so it shrinks a little to fit first. */}
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit={Platform.OS === 'ios'}
            minimumFontScale={0.8}
            style={[styles.label, action.primary && styles.primaryLabel]}
          >
            {action.label}
          </Text>
        </Pressable>
      ))}
      {hasMenu && (
        <Pressable
          testID="page-menu"
          accessibilityRole="button"
          accessibilityLabel={words.pageActions.menu}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(true)}
          style={({ pressed }) => [styles.item, styles.more, pressed && styles.dimmed]}
        >
          <Ionicons name="ellipsis-horizontal" size={22} color={colors.primary} />
        </Pressable>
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
        <View style={styles.sheet} accessibilityRole="menu" testID="page-menu-sheet">
          <ScrollView>
            {menu.map((action) => (
              <Pressable
                key={action.id}
                testID={`page-${action.id}`}
                accessibilityRole="menuitem"
                accessibilityLabel={action.label}
                accessibilityHint={action.waits ?? undefined}
                accessibilityState={{
                  disabled: !!action.waits || !!action.disabled || !!action.busy,
                }}
                onPress={() => {
                  chosen.current = { id: action.id, scope };
                  setOpen(false);
                }}
                style={({ pressed }) => [styles.row, pressed && styles.pressedRow]}
              >
                <Text
                  style={[
                    styles.rowLabel,
                    action.destructive && styles.destructive,
                    (!!action.waits || !!action.disabled || !!action.busy) && styles.waiting,
                  ]}
                >
                  {action.label}
                </Text>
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
    alignItems: 'stretch',
    gap: space.small,
    paddingHorizontal: space.small,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
  item: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingHorizontal: 4,
  },
  more: { flex: 0, minWidth: 48 },
  primary: { backgroundColor: colors.primary },
  dimmed: { opacity: 0.55 },
  label: { fontSize: 12, fontWeight: '600', color: colors.primary },
  primaryLabel: { color: colors.onPrimary },
  count: {
    position: 'absolute',
    top: -4,
    left: 24,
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
  rowLabel: { fontSize: 17, color: colors.foreground },
  destructive: { color: colors.problem },
  waiting: { color: colors.muted },
  hint: { fontSize: 13, color: colors.muted },
  cancel: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  cancelLabel: { fontSize: 17, fontWeight: '600', color: colors.primary },
}));
