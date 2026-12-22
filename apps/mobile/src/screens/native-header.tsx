// The buttons and menus at the top of a screen as iOS's own (#1518): each
// button on the system's glass, and a "…" whose menu opens from it, as the
// system's apps have them, in place of a sheet from the bottom. Android's
// headers draw their own, and this gives them nothing.
import type {
  NativeStackHeaderItem,
  NativeStackHeaderItemMenuAction,
  NativeStackNavigationOptions,
} from '@react-navigation/native-stack';
import { useEffect, useRef, type ReactElement } from 'react';
import { ActivityIndicator, Alert, Platform } from 'react-native';
import type { Glyph } from '../page-actions';
import type { Action } from '../manage';
import { useColors } from '../theme';

/** Whether a header's buttons are the system's: on iOS. */
export const NATIVE_HEADER = Platform.OS === 'ios';

/** An SF Symbol's name. */
export type SymbolName = Extract<
  NonNullable<NativeStackHeaderItemMenuAction['icon']>,
  { type: 'sfSymbol' }
>['name'];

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

export type MenuEntry = {
  /** Unique in its menu. */
  key: string;
  label: string;
  symbol?: SymbolName | undefined;
  /** Why it can't go now, said under its label; it is dimmed then. */
  why?: string | null | undefined;
  /** Not to be chosen now, with nothing to say why. */
  off?: boolean | undefined;
  destructive?: boolean | undefined;
  run: () => void;
};

export type HeaderItem =
  | {
      kind: 'button';
      key: string;
      label: string;
      symbol: SymbolName;
      /** Why it can't go now: a press says it. */
      why?: string | null;
      run: () => void;
    }
  | {
      kind: 'menu';
      key: string;
      label: string;
      /** Its entries in groups, a line between each two; an empty one is left out. */
      sections: readonly (readonly MenuEntry[])[];
      /** How many things are new behind it, on its button. */
      fresh?: number;
    }
  /** Something running, as a Publish. */
  | { kind: 'busy'; key: string; label: string }
  | {
      kind: 'custom';
      key: string;
      /** What it shows, as text: it is drawn again when this changes. */
      shows: string;
      element: ReactElement;
    };

type Header = { left?: readonly HeaderItem[]; right: readonly HeaderItem[] };

/** Everything an item shows, without what it runs: the header is set again only as this changes. */
const shownBy = (header: Header) =>
  JSON.stringify(header, (key, value: unknown) => (key === 'element' ? undefined : value));

/**
 * The screen's header buttons on iOS, set as what they show changes. A
 * press runs what is given now, not as the header was last set; an entry
 * no longer given, as one the page stopped offering while its menu was
 * open, runs nothing.
 */
export function useNativeHeader(
  navigation: { setOptions: (options: Partial<NativeStackNavigationOptions>) => void },
  header: Header,
): void {
  const colors = useColors();
  const now = useRef(header);
  now.current = header;
  const shows = shownBy(header);
  const tint = colors.foreground;
  useEffect(() => {
    if (!NATIVE_HEADER) return;
    const items = (side: 'left' | 'right') =>
      (now.current[side] ?? []).map((item) => drawn(item, side, now, tint));
    const left = items('left');
    const right = items('right');
    navigation.setOptions({
      // None given, the left stays the back button's.
      ...(left.length > 0 && { unstable_headerLeftItems: () => left }),
      unstable_headerRightItems: () => right,
    });
    // `shows` stands for the header, whose functions differ at every draw.
  }, [navigation, shows, tint]);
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
  tint: string,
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
        if (given?.kind !== 'menu') return;
        const entry = given.sections.flat().find((each) => each.key === key);
        if (entry && !entry.why && !entry.off) entry.run();
      };
      return {
        type: 'menu',
        label: item.label,
        accessibilityLabel: item.label,
        icon: { type: 'sfSymbol', name: 'ellipsis' },
        tintColor: tint,
        ...(item.fresh ? { badge: { value: item.fresh } } : {}),
        menu: {
          items: item.sections
            .filter((section) => section.length > 0)
            .map((section) => ({
              type: 'submenu' as const,
              label: '',
              inline: true,
              items: section.map((entry) => ({
                type: 'action' as const,
                label: entry.label,
                ...(entry.symbol && { icon: { type: 'sfSymbol' as const, name: entry.symbol } }),
                ...(entry.why && { description: entry.why }),
                disabled: !!entry.why || !!entry.off,
                destructive: !!entry.destructive,
                onPress: () => choose(entry.key),
              })),
            })),
        },
      };
    }
  }
}
