import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet } from 'react-native';
import { WebView } from 'react-native-webview';
import { runInPage } from '../../modules/wikistow-page';
import { pageScripts } from '../page-scripts';

const PAGE = `<!doctype html><title>Away page check</title><script>
const say = (text) => window.ReactNativeWebView.postMessage(text);
window.answer = () => say('answer');
say('ready');
</script>`;

/**
 * A page asked something as the app is left answers while it is still away
 * (#1855), as an editor's is when the vault locks on leaving. Says so each
 * time the app is left while the checks show, and nothing if the answer
 * came only once it was back: `scripts/check-android.sh` leaves it, and by
 * hand anyone can.
 */
export function AwayPageCheck({ report }: { report: (line: string) => void }) {
  const view = useRef<ComponentRef<typeof WebView>>(null);
  const [scripts] = useState(() =>
    pageScripts(runInPage, (script) => view.current?.injectJavaScript(script)),
  );
  const asked = useRef(false);
  useEffect(() => {
    const listening = AppState.addEventListener('change', (state) => {
      asked.current = state === 'background';
      if (asked.current) scripts.run('window.answer(); true;');
    });
    return () => listening.remove();
  }, [scripts]);
  return (
    <WebView
      ref={view}
      style={styles.box}
      source={{ html: PAGE }}
      onMessage={(event) => {
        scripts.heard(event);
        if (event.nativeEvent.data !== 'answer' || !asked.current) return;
        asked.current = false;
        report('away page: heard while the app was away');
      }}
    />
  );
}

const styles = StyleSheet.create({ box: { height: 40, flexGrow: 0 } });
