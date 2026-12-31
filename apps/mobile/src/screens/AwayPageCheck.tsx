import { type ComponentRef, useEffect, useRef } from 'react';
import { AppState, StyleSheet } from 'react-native';
import { WebView } from 'react-native-webview';
import { usePageScripts } from './page-scripts';

const PAGE = `<!doctype html><title>Away page check</title><script>
const say = (text) => window.ReactNativeWebView.postMessage(text);
window.answer = () => say('answer');
say('ready');
</script>`;

/**
 * A page asked something as the app is left answers while it is still away
 * (#1855), as an editor's is when the vault locks on leaving. Says so each
 * time the app is left while the checks show: `scripts/check-android.sh`
 * leaves it, and by hand anyone can.
 */
export function AwayPageCheck({ report }: { report: (line: string) => void }) {
  const view = useRef<ComponentRef<typeof WebView>>(null);
  const scripts = usePageScripts(view);
  const asked = useRef(false);
  useEffect(() => {
    const listening = AppState.addEventListener('change', (state) => {
      if (state !== 'background') return;
      asked.current = true;
      scripts.run('window.answer(); true;');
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
        report(
          AppState.currentState === 'active'
            ? 'away page FAILED: heard only once the app was back'
            : 'away page: heard while the app was away',
        );
      }}
    />
  );
}

const styles = StyleSheet.create({ box: { height: 40, flexGrow: 0 } });
