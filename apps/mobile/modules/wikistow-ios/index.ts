// The app's own iOS views (`ios/`, #1518): the menu a press and hold opens,
// and what gives a sheet its size. iOS only: `context-menu.ios.tsx` and
// `bottom-sheet.ios.tsx` alone use them.
import { requireNativeView } from 'expo';
import type { ComponentType } from 'react';
import type { ColorValue, NativeSyntheticEvent, ViewProps } from 'react-native';

export type NativeMenuEntry = {
  key: string;
  label: string;
  symbol?: string | undefined;
  destructive?: boolean | undefined;
};

export const NativeContextMenu: ComponentType<
  ViewProps & {
    /** What the menu is for, which a choice made in it names. */
    scope: string;
    sections: readonly (readonly NativeMenuEntry[])[];
    fill?: ColorValue;
    onChoose: (event: NativeSyntheticEvent<{ key: string; scope: string }>) => void;
    onOpenItem: (event: NativeSyntheticEvent<{ scope: string }>) => void;
    /** A pointer came over it, before any click. */
    onHover: () => void;
  }
> = requireNativeView('WikistowIos', 'ContextMenu');

export const NativeSheet: ComponentType<
  ViewProps & {
    height: number;
    dark: boolean;
    /** How much of its height can be seen, over the safe area and the keyboard. */
    onRoom: (event: NativeSyntheticEvent<{ height: number }>) => void;
  }
> = requireNativeView('WikistowIos', 'Sheet');
