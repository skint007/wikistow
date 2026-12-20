// The workshop's build page (#1272) in a hidden WebView of its own: the
// web's build of a plugin draft, with esbuild's WebAssembly build, which
// the phone's engine can't run (`apps/mobile-editor/src/workshop-build.ts`).
// It loads nothing and runs no plugin code; it only bundles what it is
// handed, and says how each build went.
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import type { BuildQueue } from '../workshop';

const PAGE = require('../../assets/editor/workshop-build.html') as number;

/** Its own address: a secure origin, as the library's hash needs `crypto.subtle`. */
const BUILD_BASE = 'https://workshop.wikistow.invalid/';

let pageText: Promise<string> | null = null;
/** The build page, read once from the app's files. */
function buildPage(): Promise<string> {
  pageText ??= (async () => {
    const asset = Asset.fromModule(PAGE);
    await asset.downloadAsync();
    if (!asset.localUri) throw new Error('The plugin builder is missing');
    return new File(asset.localUri).text();
  })();
  pageText.catch(() => {
    pageText = null;
  });
  return pageText;
}

/**
 * The build page for `queue`, drawn nowhere a person sees: each load gives
 * the queue how builds go to it, which it sends once the page says it's
 * ready. A page whose process goes fails what it had and loads afresh.
 */
export function WorkshopBuilder({ queue }: { queue: BuildQueue }) {
  const [html, setHtml] = useState<string | null>(null);
  const [loads, setLoads] = useState(0);
  const view = useRef<ComponentRef<typeof WebView>>(null);
  useEffect(() => {
    let gone = false;
    buildPage().then(
      (text) => {
        if (!gone) setHtml(text);
      },
      () => {
        if (!gone)
          void queue.heard(
            JSON.stringify({ type: 'broken', message: 'The plugin builder is missing' }),
          );
      },
    );
    return () => {
      gone = true;
    };
  }, [queue]);
  if (html === null) return null;
  const restart = () => {
    queue.gone();
    setLoads((count) => count + 1);
  };
  return (
    <View
      style={styles.hidden}
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
    >
      <WebView
        key={loads}
        ref={view}
        source={{ html, baseUrl: BUILD_BASE }}
        originWhitelist={['*']}
        javaScriptEnabled
        onLoadStart={() =>
          queue.loaded((asked) =>
            view.current?.injectJavaScript(
              `window.wikistowBuild && window.wikistowBuild(${JSON.stringify(asked)}); true;`,
            ),
          )
        }
        onMessage={({ nativeEvent }) => void queue.heard(nativeEvent.data)}
        // Nothing but the page itself loads.
        onShouldStartLoadWithRequest={({ url }) => url === BUILD_BASE || url === 'about:blank'}
        onContentProcessDidTerminate={restart}
        onRenderProcessGone={restart}
        setSupportMultipleWindows={false}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  hidden: { position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden' },
});
