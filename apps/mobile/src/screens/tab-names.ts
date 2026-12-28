/** The tabs, each by its screen's name. Each system's bar has its own order (`TAB_ORDER`, #1518). */
export type TabName = 'Pages' | 'Search' | 'You' | 'New';

/** A count on a tab of what waits there, and the tab's name with it, as a screen reader says them. */
export type TabBadge = { count: number; spoken: string };
