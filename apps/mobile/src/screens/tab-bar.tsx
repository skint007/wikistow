// The tab bar on Android: Pages, Search and You as outline icons with their
// labels, the chosen one in the primary colour and the others muted, then
// New at the end as a round button in the primary colour, with a + and no
// label (#1500, #1518). iOS has the system's own bar (`tab-bar.ios.tsx`),
// with the same exports.
import {
  createBottomTabNavigator,
  type BottomTabBarButtonProps,
  type BottomTabNavigationOptions,
} from '@react-navigation/bottom-tabs';
import CircleUser from 'lucide-react-native/icons/circle-user';
import FileText from 'lucide-react-native/icons/file-text';
import Plus from 'lucide-react-native/icons/plus';
import Search from 'lucide-react-native/icons/search';
import type { ReactNode } from 'react';
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { themed, useColors, type Colors } from '../theme';
import { Icon, type LucideIcon } from './icons';
import type { TabBadge, TabName } from './tab-names';

export const createTabs = createBottomTabNavigator;

/** New is last, its round button at the bar's end. */
export const TAB_ORDER: readonly TabName[] = ['Pages', 'Search', 'You', 'New'];

/** Every tab's options. */
export const tabsOptions = (colors: Colors): BottomTabNavigationOptions => ({
  tabBarActiveTintColor: colors.primary,
  tabBarInactiveTintColor: colors.muted,
});

/** Each tab's icon, by its screen's name; New draws its own button. */
const TAB_ICONS = { Pages: FileText, Search, You: CircleUser } satisfies Record<
  Exclude<TabName, 'New'>,
  LucideIcon
>;

/**
 * One tab's options, by its screen's name; `label` says it, shown or
 * spoken. `badge`, a count of what waits there (#1728), shows as the
 * system's red badge, and is spoken in its words.
 */
export const tabOptions = (
  tab: TabName,
  label: string,
  badge: TabBadge | null = null,
): BottomTabNavigationOptions => ({
  title: label,
  ...(badge && { tabBarBadge: badge.count, tabBarAccessibilityLabel: badge.spoken }),
  tabBarButtonTestID: `tab-${tab.toLowerCase()}`,
  ...(tab === 'New'
    ? // Its label for a screen reader: the navigator gives a tab none of its
      // own on Android, where the others' are read from their text.
      { tabBarAccessibilityLabel: label, tabBarButton: NewTabButton }
    : {
        tabBarIcon: ({ color }: { color: string }) => <Icon icon={TAB_ICONS[tab]} color={color} />,
      }),
});

/** Nothing to add: the navigator's own bar goes back to a tab's first screen when pressed again. */
export const tabListeners = {};

/**
 * A screen kept clear of the bars over it: the status bar, for a screen
 * with no header. The tab bar takes its own room here, so `bottom` asks
 * for nothing more.
 */
export function ClearOfBars({
  top = false,
  style,
  children,
  pointerEvents,
}: {
  top?: boolean;
  bottom?: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
  pointerEvents?: 'box-none';
}) {
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[{ flex: 1 }, style, top && { paddingTop: insets.top }]}
      pointerEvents={pointerEvents}
    >
      {children}
    </View>
  );
}

/** For a list that fills its screen: nothing here, where no list runs under the tab bar. */
export const underTabBar = {};

/** New's button's size: within the bar, a tap target wide. */
const NEW_SIZE = 44;

/**
 * New: the round button at the bar's end. It opens what the tab does, and
 * says so to a screen reader as the other tabs do, by the tab's name,
 * which it doesn't show.
 */
function NewTabButton({
  onPress,
  onLongPress,
  testID,
  'aria-label': label,
  'aria-selected': selected,
  role,
  style,
}: BottomTabBarButtonProps) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <View style={[style, styles.slot]} pointerEvents="box-none">
      <Pressable
        onPress={onPress}
        onLongPress={onLongPress}
        testID={testID}
        accessibilityLabel={label}
        accessibilityRole={role === 'tab' ? 'tab' : 'button'}
        accessibilityState={{ selected: selected ?? false }}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <Icon icon={Plus} color={colors.onPrimary} size={26} />
      </Pressable>
    </View>
  );
}

const useStyles = themed((colors) => ({
  // A column, as on a tablet the navigator lays a tab's icon and label in a row.
  slot: { flexDirection: 'column', alignItems: 'center', justifyContent: 'center' },
  button: {
    width: NEW_SIZE,
    height: NEW_SIZE,
    borderRadius: NEW_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
  },
  pressed: { opacity: 0.85 },
}));
