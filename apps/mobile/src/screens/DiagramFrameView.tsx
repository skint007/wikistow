import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
} from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import type { Diagrams } from '../diagrams';

/** The diagram frame's page, built by `apps/mobile-editor` beside the editor's. */
const DIAGRAM = require('../../assets/editor/diagram.html') as number;

let diagramHtml: Promise<string> | null = null;
function loadPage(): Promise<string> {
  diagramHtml ??= (async () => {
    const asset = Asset.fromModule(DIAGRAM);
    await asset.downloadAsync();
    if (!asset.localUri) throw new Error('The diagram frame is missing');
    return new File(asset.localUri).text();
  })();
  diagramHtml.catch(() => {
    diagramHtml = null;
  });
  return diagramHtml;
}

/**
 * The session's diagram frame (`Diagrams`), while it is shown: a WebView
 * laid out off screen, not hidden, so Mermaid can measure text, that
 * loads nothing but its own page and opens no link.
 */
export function DiagramFrameView({ diagrams }: { diagrams: Diagrams }) {
  const frame = useSyncExternalStore(diagrams.subscribe, diagrams.shown);
  return frame === 0 ? null : <Frame key={frame} diagrams={diagrams} frame={frame} />;
}

// Each frame tells `Diagrams` what happens to it through its own calls,
// which count only while it is the frame shown (#1302).
function Frame({ diagrams, frame }: { diagrams: Diagrams; frame: number }) {
  const calls = useMemo(() => diagrams.frame(frame), [diagrams, frame]);
  const [html, setHtml] = useState<string | null>(null);
  const view = useRef<ComponentRef<typeof WebView>>(null);
  useEffect(() => {
    let gone = false;
    loadPage().then(
      (page) => {
        if (!gone) setHtml(page);
      },
      () => {
        if (!gone) calls.failedToLoad();
      },
    );
    return () => {
      gone = true;
    };
  }, [calls]);
  useEffect(() => {
    if (!html) return;
    calls.attach({
      // Each request as the window's own message, which the host takes as its parent's.
      post: (message) =>
        view.current?.injectJavaScript(
          `window.postMessage(${JSON.stringify(message)}, '*'); true;`,
        ),
    });
    return () => calls.attach(null);
  }, [calls, html]);
  if (!html) return null;
  return (
    <View pointerEvents="none" style={styles.frame} importantForAccessibility="no-hide-descendants">
      <WebView
        ref={view}
        source={{ html }}
        originWhitelist={['*']}
        javaScriptEnabled
        // Its own page only: nothing in a diagram opens anything.
        onShouldStartLoadWithRequest={({ url }) => url === 'about:blank' || url.startsWith('data:')}
        onLoadEnd={() => calls.loaded()}
        onMessage={({ nativeEvent }) => calls.heard(nativeEvent.data)}
        onRenderProcessGone={() => calls.gone()}
        onContentProcessDidTerminate={() => calls.gone()}
        setSupportMultipleWindows={false}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { position: 'absolute', top: 0, left: -10_000, width: 1000, height: 1000, opacity: 0 },
});
