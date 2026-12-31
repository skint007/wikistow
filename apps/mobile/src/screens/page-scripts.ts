import { type ComponentRef, useMemo, useRef, type RefObject } from 'react';
import type { WebView, WebViewMessageEvent } from 'react-native-webview';
import { runInPage } from '../../modules/wikistow-page';

/** Scripts for one web view's page, run in the order given. */
export type PageScripts = {
  /** Run `script` in the page, with the app in the background too. */
  run: (script: string) => void;
  /** The page said something: which view it is in. */
  heard: (event: WebViewMessageEvent) => void;
  /** The page went, as its renderer ended: another is drawn in its place. */
  gone: () => void;
};

/**
 * Scripts for the page in `view`, which reach it while the app is in the
 * background too, as Lock asks an editor what it holds as the app is left
 * (#1855). On Android a view's own commands, `injectJavaScript` among them,
 * wait until the app is back, so the app's own module runs them. It finds
 * the view by its React tag, which each thing the page says carries: until
 * the page has said something, it isn't listening either.
 */
export function usePageScripts(view: RefObject<ComponentRef<typeof WebView> | null>): PageScripts {
  const tag = useRef<number | null>(null);
  return useMemo(
    () => ({
      run: (script) => {
        if (tag.current === null || !runInPage(tag.current, script))
          view.current?.injectJavaScript(script);
      },
      heard: ({ nativeEvent }) => {
        // Not in the library's types. -1 where the view was already let go of.
        const { target } = nativeEvent as { target?: unknown };
        if (typeof target === 'number' && target > 0) tag.current = target;
      },
      gone: () => {
        tag.current = null;
      },
    }),
    [view],
  );
}
