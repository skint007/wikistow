// The menu a press and hold on a row opens, as in the system's apps
// (#1518): iOS lifts the row, dims the rest, and lists what may be done to
// it on glass (`modules/wikistow-ios`).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { MenuEntry } from '../header-menu';
import { NativeContextMenu, type NativeMenuEntry } from '../../modules/wikistow-ios';
import { useColors } from '../theme';

export const HOLD_MENU = true;

/**
 * A row's own long press here: nothing, as the menu is the system's. Given
 * all the same, so that a hold on a row with no menu isn't taken for a tap.
 */
export const heldRow = (_sheet: (() => void) | undefined) => () => {};

const NONE: readonly (readonly NativeMenuEntry[])[] = [];

/** The row last touched, or come over by a pointer: the only one whose entries are kept up. */
let asked: object | null = null;

export function HoldMenu({
  scope,
  sections,
  open,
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
  const colors = useColors();
  const [shown, setShown] = useState(NONE);
  const now = useRef({ scope, sections, open });
  now.current = { scope, sections, open };
  // As the finger lands, half a second before the menu could open: a list of
  // many rows works out none until then.
  const worked = () =>
    sections().map((section) =>
      section
        // Apple hides what can't be done now, where a "…" says why.
        .filter((entry) => !entry.why && !entry.off)
        .map(({ key, label, symbol, destructive }) => ({ key, label, symbol, destructive })),
    );
  const ready = () => {
    asked = now;
    setShown(worked());
  };
  // From then on they follow the app, as when it learns that the person may
  // delete: before the menu opens, and in the menu as it is open.
  useEffect(() => {
    if (asked !== now) return;
    const next = worked();
    if (JSON.stringify(next) !== JSON.stringify(shown)) setShown(next);
  });
  useEffect(
    () => () => {
      if (asked === now) asked = null;
    },
    [],
  );
  return (
    <NativeContextMenu
      scope={scope}
      sections={shown}
      fill={colors.card}
      onTouchStart={ready}
      // A pointer's secondary click, on an iPad, comes with no touch first.
      onHover={ready}
      onChoose={({ nativeEvent: chosen }) => {
        if (chosen.scope !== now.current.scope) return;
        // As it stands now: the menu may have been open a while.
        const entry = now.current
          .sections()
          .flat()
          .find(({ key }) => key === chosen.key);
        if (entry && !entry.why && !entry.off) entry.run();
      }}
      onOpenItem={({ nativeEvent }) => {
        if (nativeEvent.scope === now.current.scope) now.current.open();
      }}
    >
      {children}
    </NativeContextMenu>
  );
}
