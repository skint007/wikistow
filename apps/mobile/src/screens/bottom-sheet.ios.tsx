// The app's sheets as iOS's own (#1518): on the system's glass, as tall as
// what they hold, with its grabber, and closed by a swipe down or a tap
// outside. React Native shows it as a page sheet, and the app's own view
// inside gives it its size (`modules/wikistow-ios`).
import { useEffect, useState } from 'react';
import { Modal, Pressable, View, useWindowDimensions } from 'react-native';
import { NativeSheet } from '../../modules/wikistow-ios';
import { limitOf } from '../sheet-size';
import { space, themed, useColors } from '../theme';
import type { BottomSheetProps } from './bottom-sheet';

export type { BottomSheetProps } from './bottom-sheet';

/** Room for the grabber over what a sheet holds. */
const GRABBER = 22;

export function BottomSheet({
  visible = true,
  close,
  held = false,
  closeLabel,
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
  // What it holds takes, and how much of the sheet can be seen, over the
  // keyboard too: 0 until each is known.
  const [wanted, setWanted] = useState(0);
  const [room, setRoom] = useState(0);
  useEffect(() => {
    if (visible) return;
    // Opened again, it may hold something else.
    setWanted(0);
    setRoom(0);
  }, [visible]);
  const most = Math.floor(window * 0.9);
  const limit = limitOf({ wanted, room, most, tall });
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
        height={tall ? most : wanted}
        dark={colors.scheme === 'dark'}
        // As it goes, what it says would stay for the next time it opens.
        onRoom={({ nativeEvent }) => visible && setRoom(nativeEvent.height)}
      >
        {/* The app's text is in its palette's colours, which the glass alone
            doesn't keep readable over a bright picture, as the system's are. */}
        <View style={styles.tint} pointerEvents="none" />
        {/* Off the sheet's own height, which follows from this one's. */}
        <View
          testID={testID}
          style={[
            styles.sheet,
            style,
            styles.edges,
            { height: tall ? limit : undefined, maxHeight: limit },
          ]}
          accessibilityViewIsModal
          onAccessibilityEscape={leave}
          onLayout={({ nativeEvent }) => {
            if (!visible) return;
            const height = Math.ceil(nativeEvent.layout.height);
            // Held to the room there is, it says nothing of what it would take.
            if (height < limit || limit === most) setWanted(height);
          }}
          {...(role && { accessibilityRole: role })}
        >
          {closeLabel && (
            // For a screen reader: what the backdrop says elsewhere. Beside the
            // grabber, which takes a press on itself.
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={closeLabel}
              onPress={leave}
              style={styles.close}
            />
          )}
          {children}
        </View>
      </NativeSheet>
    </Modal>
  );
}

const useStyles = themed((colors) => ({
  fill: { flex: 1 },
  tint: { position: 'absolute', inset: 0, backgroundColor: colors.card, opacity: 0.72 },
  sheet: { position: 'absolute', top: 0, start: 0, end: 0 },
  // Whatever a sheet gives for Android's.
  edges: { paddingTop: GRABBER, paddingBottom: space.small },
  close: { position: 'absolute', top: 0, start: 0, width: '35%', height: GRABBER },
}));
