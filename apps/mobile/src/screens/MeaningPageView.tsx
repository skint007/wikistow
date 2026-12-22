// Search by meaning's page (#1269) in a hidden WebView of its own, drawn
// only while its host is started (`MeaningHost`), so the model's memory
// goes with it. It loads nothing and runs only the model: the app hands it
// the model's files and the texts to embed (`apps/mobile-editor/src/meaning-page.ts`).
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import type { MeaningHost } from '../meaning-host';

const PAGE = require('../../assets/editor/meaning.html') as number;

/** Its own address: a secure origin, as the runtime's WebAssembly needs. */
const MEANING_BASE = 'https://meaning.wikistow.invalid/';

let pageText: Promise<string> | null = null;
/** The page, read once from the app's files. */
function meaningPage(): Promise<string> {
  pageText ??= (async () => {
    const asset = Asset.fromModule(PAGE);
    await asset.downloadAsync();
    if (!asset.localUri) throw new Error('Search by meaning’s page is missing');
    return new File(asset.localUri).text();
  })();
  pageText.catch(() => {
    pageText = null;
  });
  return pageText;
}

/** `host`'s page, drawn nowhere a person sees, while it is started. */
export function MeaningPageView({ host }: { host: MeaningHost }) {
  const shown = useSyncExternalStore(host.subscribe, host.shown);
  const [html, setHtml] = useState<string | null>(null);
  const view = useRef<ComponentRef<typeof WebView>>(null);
  const key = shown?.key ?? null;
  useEffect(() => {
    if (key === null) return;
    let gone = false;
    meaningPage().then(
      (text) => {
        if (!gone) setHtml(text);
      },
      () => {
        if (!gone) host.gone(key);
      },
    );
    return () => {
      gone = true;
    };
  }, [host, key]);
  useEffect(() => {
    if (key === null || html === null) return;
    host.attached(key, { say: (script) => view.current?.injectJavaScript(script) });
    return () => host.attached(key, null);
  }, [host, key, html]);
  if (key === null || html === null) return null;
  return (
    <View
      style={styles.hidden}
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
    >
      <WebView
        key={key}
        ref={view}
        source={{ html, baseUrl: MEANING_BASE }}
        originWhitelist={['*']}
        javaScriptEnabled
        onMessage={({ nativeEvent }) => host.heard(key, nativeEvent.data)}
        // Nothing but the page itself loads.
        onShouldStartLoadWithRequest={({ url }) => url === MEANING_BASE || url === 'about:blank'}
        // A page that couldn't load fails its run, as one whose process went.
        onError={() => host.gone(key)}
        onContentProcessDidTerminate={() => host.gone(key)}
        onRenderProcessGone={() => host.gone(key)}
        setSupportMultipleWindows={false}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  hidden: { position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden' },
});
