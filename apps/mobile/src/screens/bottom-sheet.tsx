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
  /** What the backdrop says to a screen reader, where it is read out. */
  closeLabel?: string | undefined;
  /** Holds a field to type in: it rises with the keyboard. */
  typed?: boolean;
  /** As tall as the screen allows whatever it holds, as a list to search. */
  tall?: boolean;
  /** Once it is gone, on iOS alone: another sheet, or the system's, can open then. */
  onDismiss?: (() => void) | undefined;
  testID?: string;
  role?: 'menu';
  /**
   * How dark what is over the sheet goes, on Android, behind its corners
   * not; none given, all that is behind it goes darker. iOS's own does that
   * itself.
   */
  dim?: number;
  /** What it holds, and Android's height and padding; iOS's own has those of the system. */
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
  dim,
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
      <KeyboardAvoidingView
        style={[styles.frame, dim === undefined && styles.dimmed]}
        behavior="padding"
        enabled={typed}
      >
        <Pressable
          style={[styles.frame, dim !== undefined && { backgroundColor: `rgba(0, 0, 0, ${dim})` }]}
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
  dimmed: { backgroundColor: 'rgba(0, 0, 0, 0.4)' },
  sheet: {
    maxHeight: '85%',
    backgroundColor: colors.card,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: space.medium,
  },
}));
