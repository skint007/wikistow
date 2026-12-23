// A page's picture opened alone (#1527), over the whole screen, on the
// page's own background, as a diagram's lines are drawn for it: pinched,
// double-tapped and dragged, and closed with ×, or Android's back.
import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Modal, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { PICTURE_SCRIPT, pictureHtml, type OpenPicture } from '../picture';
import { space, themed, useColors } from '../theme';
import type { Words } from '../words';
import { GLASS, GlassView } from './glass';

/**
 * The picture a page's tap opened: `view` draws it, and `open` shows one.
 * It goes once the page isn't `shown`, as one the server took away, and
 * doesn't come back with it.
 */
export function usePictureView(
  words: Words,
  shown: boolean,
): { open: (picture: OpenPicture) => void; view: ReactNode } {
  const [picture, setPicture] = useState<OpenPicture | null>(null);
  if (picture && !shown) setPicture(null);
  const close = useCallback(() => setPicture(null), []);
  return {
    open: setPicture,
    view: picture && shown ? <PictureView words={words} picture={picture} close={close} /> : null,
  };
}

function PictureView({
  words,
  picture,
  close,
}: {
  words: Words;
  picture: OpenPicture;
  close: () => void;
}) {
  const colors = useColors();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const [drawn, setDrawn] = useState(0);
  const html = useMemo(() => pictureHtml(picture, colors.background), [picture, colors.background]);
  const Round = GLASS ? GlassView : View;
  return (
    <Modal
      visible
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={close}
    >
      <StatusBar style={colors.scheme === 'dark' ? 'light' : 'dark'} />
      <View style={styles.fill}>
        <WebView
          key={drawn}
          testID="picture"
          style={styles.fill}
          source={{ html }}
          originWhitelist={['*']}
          // Only for the app's own script: the document's policy lets nothing in it run.
          javaScriptEnabled
          injectedJavaScript={PICTURE_SCRIPT}
          // Pinched, then double-tapped: whole again (`PICTURE_SCRIPT`).
          onMessage={() => setDrawn((count) => count + 1)}
          onShouldStartLoadWithRequest={({ url }) =>
            url === 'about:blank' || url.startsWith('data:text/html')
          }
          startInLoadingState
          renderLoading={() => (
            <View style={styles.loading}>
              <ActivityIndicator accessibilityLabel={words.pages.loading} color={colors.muted} />
            </View>
          )}
          setSupportMultipleWindows={false}
          setDisplayZoomControls={false}
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustContentInsets={false}
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
        />
        <Round
          style={[
            styles.close,
            { top: insets.top + space.small, right: insets.right + space.medium },
          ]}
          {...(GLASS && { colorScheme: colors.scheme, isInteractive: true })}
        >
          <Pressable
            testID="picture-close"
            accessibilityRole="button"
            accessibilityLabel={words.security.close}
            onPress={close}
            style={styles.press}
          >
            <Ionicons name="close" size={24} color={colors.foreground} />
          </Pressable>
        </Round>
      </View>
    </Modal>
  );
}

const useStyles = themed((colors) => ({
  fill: { flex: 1, backgroundColor: colors.background },
  loading: {
    position: 'absolute',
    inset: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
  close: {
    position: 'absolute',
    width: 44,
    height: 44,
    borderRadius: 22,
    // Glass brings its own; elsewhere it stands out from the picture under it.
    ...(!GLASS && {
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
    }),
  },
  press: { flex: 1, alignItems: 'center', justifyContent: 'center' },
}));
