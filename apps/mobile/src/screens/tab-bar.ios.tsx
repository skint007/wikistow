// The tab bar on iOS (#1518): the system's own, so it is drawn in Liquid
// Glass, over what scrolls under it, and follows the phone's settings for
// transparency, contrast and text size by itself. Pages, New and You, then
// Search apart as a round button, which turns the bar into its field
// (`search-shell.ios.tsx`). Only one tab can be apart, and iOS puts the
// field in the bar's place only for Search there, so New is in the middle
// of the others. `tab-bar.tsx` is Android's, with the same exports: what
// one takes, both do.
import {
  createNativeBottomTabNavigator,
  type NativeBottomTabNavigationOptions,
} from '@react-navigation/bottom-tabs/unstable';
import { StackActions, type NavigationState } from '@react-navigation/native';
import type { ReactNode } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-screens/experimental';
import type { Colors } from '../theme';
import type { TabBadge, TabName } from './tab-names';

export const createTabs = createNativeBottomTabNavigator;

/** Search is last, where the system sets it apart. */
export const TAB_ORDER: readonly TabName[] = ['Pages', 'New', 'You', 'Search'];

/** Every tab's options. The bar's background is the system's to draw: none is given. */
export const tabsOptions = (colors: Colors): NativeBottomTabNavigationOptions => ({
  tabBarActiveTintColor: colors.primary,
  // The system's face: its bar doesn't know SF Rounded by the name React
  // Native has for it, as the stacks' back titles don't (`stack-header.tsx`).
  tabBarLabelStyle: { fontFamily: 'System', fontWeight: '600' },
  // A tab's screens are made when it is first opened, as on Android.
  lazy: true,
  // Pressing the tab in front goes back to its first screen by the
  // navigator (`tabListeners`), never by the system alone, which would take
  // an open editor away before it saves and asks.
  tabBarRepeatedPressBehavior: { popToTop: false },
});

/** SF Symbols, outlined, and filled for the tab chosen, as the system's own apps have them. */
const SYMBOLS = {
  Pages: ['doc.text', 'doc.text.fill'],
  Search: ['magnifyingglass', 'magnifyingglass'],
  You: ['person.crop.circle', 'person.crop.circle.fill'],
  New: ['plus', 'plus'],
} as const satisfies Record<TabName, readonly [string, string]>;

/**
 * One tab's options, by its screen's name; `label` says it, shown or
 * spoken. `badge`, a count of what waits there (#1728), shows as the
 * system's red badge, which it reads out itself.
 */
export const tabOptions = (
  tab: TabName,
  label: string,
  badge: TabBadge | null = null,
): NativeBottomTabNavigationOptions => ({
  title: label,
  ...(badge && { tabBarBadge: badge.count }),
  tabBarIcon: ({ focused }) => ({ type: 'sfSymbol', name: SYMBOLS[tab][focused ? 1 : 0] }),
  // The system's search tab: pressed, the bar becomes its field (`search-shell.ios.tsx`).
  // Its screen is there before it is first opened, or iOS finds no field to
  // put the keyboard up for.
  ...(tab === 'Search' && {
    tabBarRole: 'search' as const,
    tabBarSearchAutoFocus: true,
    lazy: false,
  }),
});

/** The part of the tabs' navigation the listener below uses. */
type TabNavigation = {
  isFocused: () => boolean;
  getState: () => NavigationState;
  dispatch: (action: ReturnType<typeof StackActions.popToTop> & { target: string }) => void;
};

/**
 * A press on the tab in front goes back to its first screen, as the drawn
 * bar's does: by the navigator, so a screen that asks before it goes (an
 * open editor, an import) still does.
 */
export const tabListeners = ({
  navigation,
  route,
}: {
  navigation: TabNavigation;
  route: { key: string };
}) => ({
  tabPress: () => {
    if (!navigation.isFocused()) return;
    const stack = navigation.getState().routes.find(({ key }) => key === route.key)?.state;
    if (stack?.type !== 'stack' || !stack.key || !stack.index) return;
    navigation.dispatch({ ...StackActions.popToTop(), target: stack.key });
  },
});

/**
 * A screen kept clear of the bars the system draws over it: at the bottom
 * the tab bar, or the home indicator where the bar is hidden, and at the
 * top the status bar, with an iPad's tab bar, for a screen with no header.
 */
export function ClearOfBars({
  top = false,
  bottom = false,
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
  return (
    <SafeAreaView edges={{ top, bottom }} style={style} pointerEvents={pointerEvents}>
      {children}
    </SafeAreaView>
  );
}

/** For a list that fills its screen: it scrolls under the tab bar, and its end stops above it. */
export const underTabBar = { contentInsetAdjustmentBehavior: 'automatic' } as const;
