// How a tab's stack draws each of its screens against the tab bar (#1518).
// iOS's bar lies over the screen, so a screen ends above it, as it does on
// Android, unless it runs under it itself: a list, given `underTabBar`, or
// the page, whose own bar is in the tab bar's place (`page-tab-bar.ts`).
import type { ReactElement } from 'react';
import { ClearOfBars } from './tab-bar';

/** A stack's `screenLayout`: each screen ends above the tab bar, but for those named. */
export const aboveTabBar = (...under: readonly string[]) =>
  function TabScreen({
    route,
    children,
  }: {
    route: { name: string };
    children: ReactElement;
  }): ReactElement {
    return under.includes(route.name) ? children : <ClearOfBars bottom>{children}</ClearOfBars>;
  };
