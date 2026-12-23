// The menu a press and hold on a row opens (#1518), which is iOS's own
// (`context-menu.ios.tsx`). Android has the row's sheet from a long press.
import type { ReactNode } from 'react';
import type { MenuEntry } from '../header-menu';

/** Whether a press and hold opens the system's menu, in place of a sheet. */
export const HOLD_MENU = false;

/** What a long press on a row does: opens its sheet. */
export const heldRow = (sheet: (() => void) | undefined) => sheet;

export function HoldMenu({
  children,
}: {
  /** What the menu is for: a choice made in one opened for another does nothing. */
  scope: string;
  /** Its entries in groups, worked out as the row is touched, and again as one is chosen. */
  sections: () => readonly (readonly MenuEntry[])[];
  /** A tap on the row as iOS holds it up: what a tap on it does. */
  open: () => void;
  children: ReactNode;
}) {
  return children;
}
