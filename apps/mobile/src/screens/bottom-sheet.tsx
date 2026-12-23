// The sheet that comes up from the bottom over a screen: what every sheet of
// the app is drawn in. iOS has its own (`bottom-sheet.ios.tsx`, #1518).
import type { ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Pressable,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { space, themed } from '../theme';

export type BottomSheetProps = {
  visible?: boolean;
  /** The backdrop, the system's back, or a swipe down on iOS. */
  close: () => void;
  /** Not to be closed now, as while what it does runs. */
  held?: boolean;
  /**
   * What the backdrop says to a screen reader; none where the sheet has a
   * button of its own that closes it.
   */
  closeLabel?: string;
  /** Holds a field to type in: it rises with the keyboard. */
  typed?: boolean;
  /** As tall as the screen allows whatever it holds, as a list to search. */
  tall?: boolean;
  /** Once it is gone, on iOS alone: another sheet, or the system's, can open then. */
  onDismiss?: (() => void) | undefined;
  testID?: string;
  role?: 'menu';
  /** For what the sheet holds, as its padding; never its background. */
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
};

export function BottomSheet({
  visible = true,
  close,
  held = false,
  closeLabel,
  typed = false,
  onDismiss,
  testID,
  role,
  style,
  children,
}: BottomSheetProps) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const leave = () => {
    if (!held) close();
  };
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={leave}
      onDismiss={onDismiss}
    >
      <KeyboardAvoidingView style={styles.frame} behavior="padding" enabled={typed}>
        <Pressable
          style={styles.backdrop}
          {...(closeLabel ? { accessibilityLabel: closeLabel } : { accessible: false })}
          onPress={leave}
        />
        <View
          testID={testID}
          style={[styles.sheet, { paddingBottom: insets.bottom + space.medium }, style]}
          accessibilityViewIsModal
          onAccessibilityEscape={leave}
          {...(role && { accessibilityRole: role })}
        >
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const useStyles = themed((colors) => ({
  frame: { flex: 1 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.4)' },
  sheet: {
    maxHeight: '85%',
    backgroundColor: colors.card,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: space.medium,
  },
}));
