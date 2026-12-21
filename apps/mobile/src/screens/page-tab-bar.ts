// While a page is open in the Pages tab, its bar takes the tab bar's place
// (Navigation B, #1502): the tab bar is hidden, and comes back with any
// other screen in front of the tab, the tree, the editor, or a screen the
// page opened. The editor keeps the tab bar it has today, which its layout
// sits above.
import { getFocusedRouteNameFromRoute, type RouteProp } from '@react-navigation/native';

/** The Pages tab's screens that hide the tab bar: the page, whose own bar is in its place. */
const PAGE_SCREENS: ReadonlySet<string> = new Set(['Page']);

/**
 * The Pages tab's options while a page is in front: the tab bar hidden.
 * Nothing otherwise, so the tab bar's own look stands.
 */
export function pageTabBar(route: RouteProp<Record<string, object | undefined>>): {
  tabBarStyle?: { display: 'none' };
} {
  const front = getFocusedRouteNameFromRoute(route);
  return front !== undefined && PAGE_SCREENS.has(front) ? { tabBarStyle: { display: 'none' } } : {};
}
