// The workshop's runtime (#1439) in a hidden WebView of its own: the version
// in the preview running in the reader's plugins' script, in sandboxed
// frames as everywhere else, on a document that draws nothing. The preview's
// commands run here, as the web's preview runtime is one for the workshop,
// so a command outlives whatever the sample page shown does meanwhile: a
// save redrawing it, another sample chosen, the last one trashed. Drawn by
// the You stack outside its screens (`WorkshopBuilders`), as a screen
// covered by another would pause it.
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';
import { refusalOf } from '../plugins';
import { viewDocument } from '../reader';
import { useColors } from '../theme';
import { useShownLanguage } from '../words';
import type { PhoneWorkshop, RunAsked } from '../workshop';
import { pluginCallOf } from './page-plugins';
import { readerPluginsText } from './reader-plugins';

export function WorkshopRuntime({ phone }: { phone: PhoneWorkshop }) {
  const { plugins, runtime } = phone;
  const colors = useColors();
  const language = useShownLanguage();
  // Its renderer ended by the system, as under memory pressure: drawn afresh.
  const [ended, setEnded] = useState(0);
  // A document afresh for each language: one never runs the plugins twice.
  const doc = useMemo(
    () => ({ ...viewDocument(colors.palette), language, ended }),
    [colors.palette, language, ended],
  );
  const view = useRef<ComponentRef<typeof WebView>>(null);
  const [loads, setLoads] = useState(0);
  const loadsNow = useRef(loads);
  loadsNow.current = loads;
  const run = useCallback((code: string) => view.current?.injectJavaScript(`${code}; true;`), []);

  // The language of the document loaded now, which it was made in.
  const languageNow = useRef(doc.language);
  languageNow.current = doc.language;
  /** The load that was given the plugins' script, which takes commands from then on. */
  const scriptedIn = useRef(-1);

  // Each load takes the script and commands once; the plugins again as they change.
  useEffect(() => {
    if (loads === 0) return;
    let gone = false;
    let giving: Promise<void> = Promise.resolve();
    const give = () => {
      giving = giving
        .then(async () => {
          const set = await plugins.set();
          const fresh = scriptedIn.current !== loads;
          const script = fresh ? await readerPluginsText() : '';
          if (gone || loadsNow.current !== loads) return;
          const given = { set, language: languageNow.current };
          run(
            `${script};window.wikistowPreviewRuntime && window.wikistowPreviewRuntime(${JSON.stringify(given)})`,
          );
          // Told once its script is in, which these reach.
          if (fresh) {
            scriptedIn.current = loads;
            runtime.loaded({
              run: (asked: RunAsked) =>
                run(
                  `window.wikistowRunCommand && window.wikistowRunCommand(${JSON.stringify(asked)})`,
                ),
              shown: (page) =>
                run(
                  `window.wikistowPreviewShown && window.wikistowPreviewShown(${JSON.stringify(page)})`,
                ),
            });
          }
        })
        .catch(() => {});
    };
    give();
    const stop = plugins.subscribe(give);
    return () => {
      gone = true;
      stop();
      // What this document ran ends with it: another loads, or the workshop ends.
      if (scriptedIn.current === loads) runtime.gone();
    };
  }, [plugins, runtime, loads, run]);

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
      // Only the page's own script, which knows its read mark: never a frame.
      if (message['read'] !== doc.mark) return;
      if (message['type'] !== 'plugin') {
        runtime.heard(message);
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
        .answerRuntime({ pluginId: call.pluginId, version: call.version }, call.call, call.args)
        .then(
          (value) => answer({ id: call.id, value: value ?? null }),
          (error: unknown) => answer({ id: call.id, error: refusalOf(error) }),
        );
    },
    [doc.mark, plugins, runtime, run],
  );

  // Nothing loads but its own document, and a plugin's frame its own.
  const follow: NonNullable<WebViewProps['onShouldStartLoadWithRequest']> = (request) => {
    const { url } = request;
    if (request.isTopFrame === false) return url === 'about:srcdoc' || url === 'about:blank';
    return url === 'about:blank' || url.startsWith('about:blank#') || url.startsWith('data:');
  };
  const redraw = () => setEnded((count) => count + 1);

  return (
    <View
      style={styles.hidden}
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
    >
      <WebView
        key={doc.mark}
        ref={view}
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
      />
    </View>
  );
}

const styles = StyleSheet.create({
  hidden: { position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden' },
});
