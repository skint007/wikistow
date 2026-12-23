// The app's sheets as iOS's own (#1518): on the system's glass, as tall as
// what they hold, with its grabber, and closed by a swipe down or a tap
// outside. React Native shows it as a page sheet, and the app's own view
// inside gives it its size (`modules/wikistow-ios`).
import { useState } from 'react';
import { Modal, View, useWindowDimensions } from 'react-native';
import { NativeSheet } from '../../modules/wikistow-ios';
import { space, themed, useColors } from '../theme';
import type { BottomSheetProps } from './bottom-sheet';

export type { BottomSheetProps } from './bottom-sheet';

/** Room for the grabber over what a sheet holds. */
const GRABBER = 22;

export function BottomSheet({
  visible = true,
  close,
  held = false,
  tall = false,
  onDismiss,
  testID,
  role,
  style,
  children,
}: BottomSheetProps) {
  const colors = useColors();
  const styles = useStyles();
  const { height: window } = useWindowDimensions();
  const [height, setHeight] = useState(0);
  const most = window * 0.9;
  const leave = () => {
    if (!held) close();
  };
  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      // The system's own background shows: React Native would draw white over it.
      backdropColor="transparent"
      allowSwipeDismissal={!held}
      onRequestClose={leave}
      onDismiss={onDismiss}
    >
      <NativeSheet
        style={styles.fill}
        height={tall ? most : height}
        dark={colors.scheme === 'dark'}
      >
        {/* The app's text is in its palette's colours, which the glass alone
            doesn't keep readable over a bright picture, as the system's are. */}
        <View style={styles.tint} pointerEvents="none" />
        {/* Off the sheet's own height, which follows from this one's. */}
        <View
          testID={testID}
          style={[
            styles.sheet,
            tall ? styles.whole : { maxHeight: most },
            style,
            { paddingTop: GRABBER },
          ]}
          accessibilityViewIsModal
          onAccessibilityEscape={leave}
          onLayout={({ nativeEvent }) => setHeight(Math.ceil(nativeEvent.layout.height))}
          {...(role && { accessibilityRole: role })}
        >
          {children}
        </View>
      </NativeSheet>
    </Modal>
  );
}

const useStyles = themed((colors) => ({
  fill: { flex: 1 },
  tint: { position: 'absolute', inset: 0, backgroundColor: colors.card, opacity: 0.72 },
  sheet: { position: 'absolute', top: 0, start: 0, end: 0, paddingBottom: space.small },
  whole: { bottom: 0 },
}));
