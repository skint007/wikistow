// What a screen's header holds, as iOS's own buttons and menus take it
// (#1518, `screens/native-header.tsx`), and how a menu's entries keep
// their places. No React Native in it, so Node's tests run it.
import type {
  NativeStackHeaderItemMenuAction,
  NativeStackHeaderItemMenu,
} from '@react-navigation/native-stack';
import type { ReactElement } from 'react';

/** An SF Symbol's name. */
export type SymbolName = Extract<
  NonNullable<NativeStackHeaderItemMenuAction['icon']>,
  { type: 'sfSymbol' }
>['name'];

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
      /**
       * What its entries act on, and the access they were offered for: a
       * menu opened for one does nothing for another.
       */
      scope: string;
      /** Its entries in groups, a line between each two; an empty one is left out. */
      sections: readonly (readonly MenuEntry[])[];
      /** Something in it is new, or waits for the person: a dot on its button. */
      fresh?: boolean;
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

export type Header = { left?: readonly HeaderItem[]; right: readonly HeaderItem[] };

/**
 * What each place in a header's menus stands for: its entries' keys, in
 * their groups, and what they act on.
 */
export const menuPlaces = (header: Header): string =>
  JSON.stringify(
    [...(header.left ?? []), ...header.right].map((item) =>
      item.kind === 'menu'
        ? [item.key, item.scope, item.sections.map((section) => section.map(({ key }) => key))]
        : item.key,
    ),
  );

const MOVED = new Map<string, { places: string; count: number }>();

/**
 * How many times the places in `screen`'s menus have changed, now that
 * they are `places`: how far on they go (`menuItems`). By the screen's
 * route, whose key is never used again, not by the part of it that gives
 * the header: that is drawn afresh as the Pages tab's first screen shows
 * another space, while a menu opened for the one before may still be open.
 */
export function timesMoved(screen: string, places: string): number {
  const before = MOVED.get(screen);
  if (before?.places === places) return before.count;
  const count = before ? before.count + 1 : 0;
  MOVED.set(screen, { places, count });
  return count;
}

/** Takes a place in a menu, and nothing else (`useNativeHeader`). */
const NEVER_SHOWN: NativeStackHeaderItemMenuAction = {
  type: 'action',
  label: '',
  hidden: true,
  onPress: () => {},
};

/**
 * A menu's entries as the navigator takes them: its groups, one after
 * another with a line between, `moved` places on. The library knows an
 * entry by its place alone, so a menu opened before its places changed
 * (`menuPlaces`) finds nothing at the ones it had.
 */
export function menuItems(
  sections: readonly (readonly MenuEntry[])[],
  moved: number,
  choose: (key: string) => void,
): NativeStackHeaderItemMenu['menu']['items'] {
  return [
    ...Array.from({ length: moved }, () => NEVER_SHOWN),
    {
      type: 'submenu',
      label: '',
      inline: true,
      items: sections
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
  ];
}
