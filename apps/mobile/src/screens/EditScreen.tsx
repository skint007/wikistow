import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { colors } from '../theme';
import type { PagesParams } from './PagesTab';

/** The editor page, built by `apps/mobile-editor` into one file. */
const EDITOR = require('../../assets/editor/index.html') as number;

/**
 * Where the editor page says it is: an address no request can reach (the
 * page's CSP allows none), but not an opaque one, so its Markdown worker
 * can start from a `blob:`.
 */
const EDITOR_BASE = 'https://editor.wikistow.invalid/';

let editorHtml: Promise<string> | null = null;
function loadEditor(): Promise<string> {
  editorHtml ??= (async () => {
    const asset = Asset.fromModule(EDITOR);
    await asset.downloadAsync();
    if (!asset.localUri) throw new Error('The editor is missing');
    return new File(asset.localUri).text();
  })();
  editorHtml.catch(() => {
    editorHtml = null;
  });
  return editorHtml;
}

export function EditScreen({ route }: NativeStackScreenProps<PagesParams, 'Edit'>) {
  const { spaceId, pageId, markdown } = route.params;
  const [html, setHtml] = useState<string | null>(null);
  const view = useRef<ComponentRef<typeof WebView>>(null);
  useEffect(() => {
    let live = true;
    void loadEditor().then((text) => live && setHtml(text));
    return () => {
      live = false;
    };
  }, []);
  const take = (event: WebViewMessageEvent) => {
    const message = JSON.parse(event.nativeEvent.data) as { type: string; markdown?: string };
    if (message.type === 'ready') {
      const opening = { page: { spaceId, pageId }, markdown, attachments: [], pages: [], table: [] };
      const text = JSON.stringify(JSON.stringify({ type: 'open', opening }));
      view.current?.injectJavaScript(`window.wikistowReceive(${text}); true;`);
    } else if (message.type === 'changed') {
      console.log('editor changed', message.markdown?.length);
    }
  };
  if (!html) {
    return (
      <View style={styles.middle}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  return (
    <WebView
      ref={view}
      testID="page-editor"
      style={styles.grow}
      source={{ html, baseUrl: EDITOR_BASE }}
      originWhitelist={['https://editor.wikistow.invalid']}
      onShouldStartLoadWithRequest={({ url }) => url.startsWith(EDITOR_BASE) || url === 'about:blank'}
      onMessage={take}
      setSupportMultipleWindows={false}
    />
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, backgroundColor: colors.background },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
