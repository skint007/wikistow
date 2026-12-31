/** Scripts for one web view's page, run in the order given. */
export type PageScripts = {
  /** Run `script` in the page, with the app in the background too. */
  run: (script: string) => void;
  /** The page said something, in the view this names (`target`). */
  heard: (event: { nativeEvent: object }) => void;
  /** The page went, as its renderer ended: another is drawn in its place. */
  gone: () => void;
};

/**
 * Scripts for one web view's page, which reach it while the app is in the
 * background too, as Lock asks an editor what it holds as the app is left
 * (#1855). On Android a view's own commands, `inject` among them, wait
 * until the app is back, so the app's own module runs them (`runInPage`).
 * It finds the view by its React tag, which each thing the page says
 * carries. Until the page has said something it isn't listening, and what
 * is said to it goes nowhere: kept by `inject` instead, it would come after
 * what the module ran later.
 */
export function pageScripts(
  runInPage: ((view: number, script: string) => void) | null,
  inject: (script: string) => void,
): PageScripts {
  let tag: number | null = null;
  return {
    run: (script) => {
      if (!runInPage) inject(script);
      else if (tag !== null) runInPage(tag, script);
    },
    heard: ({ nativeEvent }) => {
      // Not in the library's types. -1 where the view was already let go of.
      const { target } = nativeEvent as { target?: unknown };
      if (typeof target === 'number' && target > 0) tag = target;
    },
    gone: () => {
      tag = null;
    },
  };
}
