import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, space } from '../theme';

/** The app's name, as it is written everywhere. */
export function Wordmark() {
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
  testID,
}: {
  label: string;
  onPress: () => void;
  /** A second choice beside the main one. */
  quiet?: boolean;
  /** Shown working, and not pressed twice. */
  busy?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: busy }}
      disabled={busy}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        quiet ? styles.quiet : styles.main,
        (pressed || busy) && styles.dimmed,
      ]}
    >
      {busy && <ActivityIndicator color={quiet ? colors.foreground : colors.onPrimary} />}
      <Text style={[styles.label, quiet ? styles.quietLabel : styles.mainLabel]}>{label}</Text>
    </Pressable>
  );
}

/** Something that went wrong, said to a screen reader as it appears. */
export function Problem({ children }: { children: ReactNode }) {
  return (
    <Text style={styles.problem} accessibilityRole="alert" accessibilityLiveRegion="polite">
      {children}
    </Text>
  );
}

/** A screen's contents, in the middle of it. */
export function Centered({ children }: { children: ReactNode }) {
  return <View style={styles.centered}>{children}</View>;
}

const styles = StyleSheet.create({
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
  centered: { flex: 1, justifyContent: 'center', padding: space.edge, gap: space.medium },
});
