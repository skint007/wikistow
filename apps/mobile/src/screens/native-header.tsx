// The buttons and menus at the top of a screen as iOS's own (#1518): each
// button on the system's glass, and a "…" whose menu opens from it, as the
// system's apps have them, in place of a sheet from the bottom. Android's
// headers draw their own, and this gives them nothing.
import type {
  NativeStackHeaderItem,
  NativeStackNavigationOptions,
} from '@react-navigation/native-stack';
import { useRoute } from '@react-navigation/native';
import { useEffect, useRef } from 'react';
import { ActivityIndicator, Alert, Platform } from 'react-native';
import {
  menuItems,
  menuPlaces,
  timesMoved,
  type Header,
  type HeaderItem,
  type SymbolName,
} from '../header-menu';
import type { Glyph } from '../page-actions';
import type { Action } from '../manage';
import { useColors } from '../theme';

/** Whether a header's buttons are the system's: on iOS. */
export const NATIVE_HEADER = Platform.OS === 'ios';

/** The system's symbol for each of a page's actions, where the web draws the glyph named. */
export const GLYPH_SYMBOLS: Readonly<Record<Glyph, SymbolName>> = {
  'rotate-ccw-clock': 'clock.arrow.circlepath',
  'message-square': 'bubble.left',
  share: 'square.and.arrow.up',
  pencil: 'pencil',
  unlink: 'scissors',
  check: 'checkmark',
  'file-text': 'doc.text',
  'circle-check': 'checkmark.circle',
  'undo-2': 'arrow.uturn.backward',
  forward: 'arrowshape.turn.up.right',
  files: 'doc.on.doc',
  globe: 'globe',
  'eye-off': 'eye.slash',
  download: 'square.and.arrow.up.on.square',
  'external-link': 'safari',
  'folder-input': 'folder',
  copy: 'plus.square.on.square',
  trash: 'trash',
  sparkles: 'sparkles',
  list: 'list.bullet',
  search: 'magnifyingglass',
  puzzle: 'puzzlepiece.extension',
  'panel-right': 'sidebar.right',
  star: 'star',
  'star-off': 'star.slash',
};

/** The same, for what may be done to a folder or space (`manage.ts`). */
export const ACTION_SYMBOLS: Readonly<Record<Action, SymbolName>> = {
  rename: 'pencil',
  restyle: 'paintpalette',
  sortByName: 'arrow.up.arrow.down',
  moveUp: 'arrow.up',
  moveDown: 'arrow.down',
  move: 'folder',
  copy: 'plus.square.on.square',
  share: 'square.and.arrow.up',
  export: 'square.and.arrow.up.on.square',
  import: 'square.and.arrow.down',
  delete: 'trash',
};

/** Everything an item shows, without what it runs: the header is set again only as this changes. */
const shownBy = (header: Header) =>
  JSON.stringify(header, (key, value: unknown) => (key === 'element' ? undefined : value));

/**
 * The screen's header buttons on iOS, set as what they show changes. A
 * press runs what is given now, not as the header was last set; an entry
 * no longer given, as one the page stopped offering while its menu was
 * open, runs nothing.
 *
 * A menu stays open as the screen changes under it, and the library knows
 * an entry only by its place in the menu (`prepareHeaderBarButtonItems` in
 * react-native-screens): what is chosen would be whatever has that place
 * by then, as Publish where Open in browser was. So each time the places
 * change (`menuPlaces`), the menu's groups move one place on, behind
 * entries that never show, and a choice in the menu opened before finds
 * nothing there.
 */
export function useNativeHeader(
  navigation: { setOptions: (options: Partial<NativeStackNavigationOptions>) => void },
  header: Header,
): void {
  const colors = useColors();
  const now = useRef(header);
  now.current = header;
  const shows = shownBy(header);
  const places = menuPlaces(header);
  const { key: screen } = useRoute();
  const { foreground: tint, dot } = colors;
  useEffect(() => {
    if (!NATIVE_HEADER) return;
    const count = timesMoved(screen, places);
    const items = (side: 'left' | 'right') =>
      (now.current[side] ?? []).map((item) => drawn(item, side, now, { tint, dot }, count));
    const left = items('left');
    const right = items('right');
    navigation.setOptions({
      // None given, the left stays the back button's.
      ...(left.length > 0 && { unstable_headerLeftItems: () => left }),
      unstable_headerRightItems: () => right,
    });
    // `shows` stands for the header, whose functions differ at every draw.
  }, [navigation, screen, shows, places, tint, dot]);
  // Gone, as at a sign-out: its buttons go with it.
  useEffect(() => {
    if (!NATIVE_HEADER) return;
    return () =>
      navigation.setOptions({
        ...(now.current.left && { unstable_headerLeftItems: () => [] }),
        unstable_headerRightItems: () => [],
      });
  }, [navigation]);
}

/** One item as the navigator takes it, each press looked up in what is given `now`. */
function drawn(
  item: HeaderItem,
  side: 'left' | 'right',
  now: { readonly current: Header },
  { tint, dot }: { tint: string; dot: string },
  /** How many times the menus' places have changed (`useNativeHeader`). */
  moved: number,
): NativeStackHeaderItem {
  const current = () => now.current[side]?.find(({ key }) => key === item.key);
  switch (item.kind) {
    case 'custom':
      return { type: 'custom', element: item.element, hidesSharedBackground: true };
    case 'busy':
      return { type: 'custom', element: <ActivityIndicator accessibilityLabel={item.label} /> };
    case 'button':
      return {
        type: 'button',
        label: item.label,
        accessibilityLabel: item.label,
        ...(item.why && { accessibilityHint: item.why }),
        icon: { type: 'sfSymbol', name: item.symbol },
        tintColor: tint,
        onPress: () => {
          const given = current();
          if (given?.kind !== 'button') return;
          if (given.why) Alert.alert(given.label, given.why);
          else given.run();
        },
      };
    case 'menu': {
      const choose = (key: string) => {
        const given = current();
        // Another page's, or the same with other access: not what was offered.
        if (given?.kind !== 'menu' || given.scope !== item.scope) return;
        const entry = given.sections.flat().find((each) => each.key === key);
        if (entry && !entry.why && !entry.off) entry.run();
      };
      return {
        type: 'menu',
        label: item.label,
        accessibilityLabel: item.label,
        icon: { type: 'sfSymbol', name: 'ellipsis' },
        tintColor: tint,
        // No text: the system draws it as a dot.
        ...(item.fresh ? { badge: { value: '', style: { backgroundColor: dot } } } : {}),
        menu: { items: menuItems(item.sections, moved, choose) },
      };
    }
  }
}
