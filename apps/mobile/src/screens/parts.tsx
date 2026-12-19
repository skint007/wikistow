import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text } from 'react-native';
import { space, themed, useColors } from '../theme';

/** The app's name, as it is written everywhere. */
export function Wordmark() {
  const styles = useStyles();
  return (
    <Text style={styles.wordmark} accessibilityRole="header">
      Wiki<Text style={styles.stow}>Stow</Text>
    </Text>
  );
}

export function Button({
  label,
  onPress,
  quiet = false,
  busy = false,
  disabled = false,
  testID,
  accessibilityLabel,
}: {
  label: string;
  /** What a screen reader says, where the label alone doesn't say which. */
  accessibilityLabel?: string;
  onPress: () => void;
  /** A second choice beside the main one. */
  quiet?: boolean;
  /** Shown working, and not pressed twice. */
  busy?: boolean;
  /** Not pressed for now, as while another button's work runs. */
  disabled?: boolean;
  testID?: string;
}) {
  const colors = useColors();
  const styles = useStyles();
  const off = busy || disabled;
  return (
    <Pressable
      accessibilityRole="button"
      {...(accessibilityLabel && { accessibilityLabel })}
      accessibilityState={{ busy, disabled: off }}
      disabled={off}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        quiet ? styles.quiet : styles.main,
        (pressed || off) && styles.dimmed,
      ]}
    >
      {busy && <ActivityIndicator color={quiet ? colors.foreground : colors.onPrimary} />}
      <Text style={[styles.label, quiet ? styles.quietLabel : styles.mainLabel]}>{label}</Text>
    </Pressable>
  );
}

/** Something that went wrong, said to a screen reader as it appears. */
export function Problem({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return (
    <Text style={styles.problem} accessibilityRole="alert" accessibilityLiveRegion="polite">
      {children}
    </Text>
  );
}

/**
 * A screen's contents, in the middle of it, and scrolled when they don't
 * fit: with the phone's largest text a button could otherwise end up below
 * the screen, out of reach.
 */
export function Centered({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return (
    <ScrollView
      contentContainerStyle={styles.centered}
      // A tap on a button goes to the button, not to closing the keyboard.
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  );
}

const useStyles = themed((colors) => ({
  wordmark: { fontSize: 30, fontWeight: '800', color: colors.foreground, textAlign: 'center' },
  stow: { color: colors.primary },
  button: {
    minHeight: 48,
    borderRadius: 12,
    paddingHorizontal: space.medium,
    flexDirection: 'row',
    gap: space.small,
    alignItems: 'center',
    justifyContent: 'center',
  },
  main: { backgroundColor: colors.primary },
  quiet: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  dimmed: { opacity: 0.7 },
  label: { fontSize: 16, fontWeight: '700' },
  mainLabel: { color: colors.onPrimary },
  quietLabel: { color: colors.foreground },
  problem: { color: colors.problem, fontSize: 15, lineHeight: 21 },
  centered: { flexGrow: 1, justifyContent: 'center', padding: space.edge, gap: space.medium },
}));
