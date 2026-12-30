import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { Screen, ScreenContainer } from 'react-native-screens';
import { WebView } from 'react-native-webview';

/** Says it is there, then says so again once it is hidden. */
const PAGE = `<!doctype html><title>Hidden page check</title><script>
const say = (text) => window.ReactNativeWebView.postMessage(text);
document.addEventListener('visibilitychange', () => { if (document.hidden) say('hidden'); });
say('shown');
</script>`;

/**
 * How long a page may take to be heard before the check fails. Never waited
 * for where it works; a page never heard gives no other sign.
 */
const HEARD_MS = 30_000;

/**
 * A web page in a hidden tab is still heard (#1749), as an editor's is when
 * Lock asks what it holds: a page in a screen the navigator took out of
 * the window, as it does a tab's that isn't in front. Android's web view
 * kept what such a page said until its tab was back
 * (`patches/react-native-webview@14.0.1.patch`). `onResult` gets what went
 * wrong, or null.
 */
export function HiddenPageCheck({ onResult }: { onResult: (problem: string | null) => void }) {
  const [hidden, setHidden] = useState(false);
  const last = useRef('nothing');
  const result = useRef(onResult);
  useEffect(() => {
    const timer = setTimeout(
      () => result.current(`the last heard of the page was: ${last.current}`),
      HEARD_MS,
    );
    return () => clearTimeout(timer);
  }, []);
  return (
    <ScreenContainer style={styles.box}>
      <Screen activityState={hidden ? 0 : 2} style={StyleSheet.absoluteFill}>
        <WebView
          source={{ html: PAGE }}
          onMessage={({ nativeEvent: { data } }) => {
            last.current = data;
            if (data === 'shown') setHidden(true);
            else if (data === 'hidden') result.current(null);
          }}
        />
      </Screen>
      <Screen activityState={hidden ? 2 : 0} style={StyleSheet.absoluteFill}>
        <Text>…</Text>
      </Screen>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({ box: { height: 40 } });
