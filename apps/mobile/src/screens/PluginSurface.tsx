// A document of its own in which the plugins' script draws a plugin's view
// that is all a place shows (#1270): a plugin's own page (`PluginViewScreen`)
// or the region it replaces (`search.results` in Search). Made as the
// reader's are (`viewDocument`), afresh for each palette and language, so
// one document never runs the plugins twice; given the plugins' script
// once a load, and the plugins and what to draw (`entry`, `payload`), one
// delivery after another, again as they or the payload change. Its plugins'
// calls are answered as `place` answers them; whatever else its own script
// says goes to `heard`. Only that script, which knows its read mark, is
// heard: a frame's messages, which the WebView hands on as the page's, are not.
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Platform } from 'react-native';
import { WebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';
import { refusalOf, replacerOf, type CallPlace, type PhonePlugins } from '../plugins';
import { viewDocument } from '../reader';
import { themeStyle, useColors } from '../theme';
import { useShownLanguage } from '../words';
import { pluginCallOf } from './page-plugins';
import { readerPluginsText } from './reader-plugins';

export function PluginSurface({
  plugins,
  entry,
  payload,
  place,
  heard,
  failed,
  reset,
  padded = false,
  testID,
}: {
  plugins: PhonePlugins;
  /** The script's entry it is given to (`wikistowPluginView`, `wikistowPluginReplace`). */
  entry: 'wikistowPluginView' | 'wikistowPluginReplace';
  /** What it is given beside the plugins and the language: given again as it changes. */
  payload: object;
  place: CallPlace;
  /** Whatever else its own script says, with the read mark checked. */
  heard: (message: Record<string, unknown>) => void;
  /** Its script or plugins couldn't be given. */
  failed: () => void;
  /** A new document is drawn (a palette or language changed): nothing it said before holds. */
  reset?: () => void;
  /** Its view kept off the screen's edges, as a list in a place. */
  padded?: boolean;
  testID: string;
}) {
  const colors = useColors();
  const language = useShownLanguage();
  // Its renderer ended by the system, as under memory pressure: drawn afresh.
  const [ended, setEnded] = useState(0);
  const doc = useMemo(
    // In the palette and a plugin theme over it (#1270), drawn afresh as either changes.
    () => ({ ...viewDocument(colors.palette, padded, themeStyle(colors)), language, ended }),
    [colors.palette, colors.theme, language, padded, ended],
  );
  const redraw = useCallback(() => setEnded((count) => count + 1), []);
  const view = useRef<ComponentRef<typeof WebView>>(null);
  // How many times the document loaded: what is given goes to the one loaded now.
  const [loads, setLoads] = useState(0);
  const loadsNow = useRef(loads);
  loadsNow.current = loads;
  const run = useCallback((code: string) => view.current?.injectJavaScript(`${code}; true;`), []);
  const payloadText = JSON.stringify(payload);
  const latest = useRef({ heard, failed, place, reset });
  latest.current = { heard, failed, place, reset };
  // A new document: what the one before said no longer holds.
  useEffect(() => {
    latest.current.reset?.();
  }, [doc.mark]);

  // The script once a load; the plugins and what to draw again as they change.
  const scriptedIn = useRef(-1);
  const giving = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    if (loads === 0) return;
    let gone = false;
    const give = () => {
      giving.current = giving.current
        .then(async () => {
          const set = await plugins.shown().catch(() => null);
          const script = scriptedIn.current === loads ? '' : await readerPluginsText();
          if (gone || loadsNow.current !== loads) return;
          scriptedIn.current = loads;
          const given = { ...(JSON.parse(payloadText) as object), set, language: doc.language };
          run(`${script};window.${entry} && window.${entry}(${JSON.stringify(given)})`);
        })
        .catch(() => {
          if (!gone) latest.current.failed();
        });
    };
    give();
    const stop = plugins.subscribe(give);
    return () => {
      gone = true;
      stop();
    };
    // The document's own language: a new one comes with a new document.
  }, [plugins, loads, payloadText, entry, run]);

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let message: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(event.nativeEvent.data);
        if (typeof parsed !== 'object' || parsed === null) return;
        message = parsed as Record<string, unknown>;
      } catch {
        return;
      }
      if (message['read'] !== doc.mark) return;
      if (message['type'] !== 'plugin') {
        latest.current.heard(message);
        return;
      }
      const call = pluginCallOf(message);
      if (!call) return;
      const from = loadsNow.current;
      const answer = (reply: object) => {
        if (from === loadsNow.current)
          run(
            `window.wikistowPluginAnswer && window.wikistowPluginAnswer(${JSON.stringify(reply)})`,
          );
      };
      plugins
        .answer(
          { pluginId: call.pluginId, version: call.version },
          call.call,
          call.args,
          latest.current.place,
        )
        .then(
          (value) => answer({ id: call.id, value: value ?? null }),
          (error: unknown) => answer({ id: call.id, error: refusalOf(error) }),
        );
    },
    [doc.mark, plugins, run],
  );

  // Nothing loads but its own document, and a plugin's frame its own.
  const follow = (
    request: Parameters<NonNullable<WebViewProps['onShouldStartLoadWithRequest']>>[0],
  ): boolean => {
    const { url } = request;
    if (request.isTopFrame === false) return url === 'about:srcdoc' || url === 'about:blank';
    return url === 'about:blank' || url.startsWith('about:blank#') || url.startsWith('data:');
  };

  return (
    <WebView
      key={doc.mark}
      ref={view}
      testID={testID}
      style={{ backgroundColor: colors.background }}
      source={{ html: doc.html }}
      originWhitelist={['*']}
      javaScriptEnabled
      onLoadEnd={() => setLoads((count) => count + 1)}
      {...(Platform.OS === 'android'
        ? { onRenderProcessGone: redraw }
        : { onContentProcessDidTerminate: redraw })}
      onMessage={onMessage}
      onShouldStartLoadWithRequest={follow}
      setSupportMultipleWindows={false}
      {...(Platform.OS === 'ios' && { allowsLinkPreview: false })}
    />
  );
}

/**
 * Whether a running plugin replaces `region` (`replacerOf`): as the session's
 * plugins are listed, and again as they change.
 */
export function useReplacer(
  plugins: PhonePlugins | undefined,
  region: string,
  /** Looked again as it changes, as the query: a listing that failed before is tried again. */
  again?: unknown,
): boolean {
  const [replacing, setReplacing] = useState(false);
  useEffect(() => {
    if (!plugins) return;
    let gone = false;
    const look = () =>
      void plugins.shown().then(
        (set) => {
          if (!gone) setReplacing(replacerOf(set, region) !== null);
        },
        () => {
          if (!gone) setReplacing(false);
        },
      );
    look();
    const stop = plugins.subscribe(look);
    return () => {
      gone = true;
      stop();
    };
  }, [plugins, region, again]);
  return replacing;
}
