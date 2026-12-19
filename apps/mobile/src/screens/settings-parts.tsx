// The parts the You tab's settings are drawn with, as the web's Settings
// rows (`packages/ui/src/settings/rows.tsx`): a section with its title, and
// rows that say how a setting stands and open to change it, in place.
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { noteActivity } from '../activity';
import { space, themed, useColors } from '../theme';

/** A group of settings under its title, as the web's Settings sections. */
export function SettingsSection({
  title,
  note,
  children,
  testID,
}: {
  title: string;
  note?: string;
  children: ReactNode;
  testID?: string;
}) {
  const styles = useStyles();
  return (
    <View style={styles.section} testID={testID}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      {note && <Text style={styles.hint}>{note}</Text>}
      <View style={styles.rows}>{children}</View>
    </View>
  );
}

/**
 * One setting: its name and how it stands, and, opened, what changes it.
 * `open` and `setOpen` when the row's parent keeps whether it is open.
 */
export function SettingRow({
  name,
  state,
  children,
  testID,
  openLabel,
  closeLabel,
  open: given,
  setOpen: setGiven,
}: {
  name: string;
  state?: ReactNode;
  children?: ReactNode;
  testID: string;
  openLabel: string;
  closeLabel: string;
  open?: boolean;
  setOpen?: (open: boolean) => void;
}) {
  const styles = useStyles();
  const [own, setOwn] = useState(false);
  const open = given ?? own;
  const setOpen = setGiven ?? setOwn;
  return (
    <View style={styles.row}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        // The row's state too, as a sighted person reads it beside the name.
        accessibilityLabel={[
          name,
          typeof state === 'string' ? state : null,
          open ? closeLabel : openLabel,
        ]
          .filter(Boolean)
          .join(', ')}
        disabled={!children}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => [styles.rowHead, pressed && styles.pressed]}
      >
        <View style={styles.rowText}>
          <Text style={styles.rowName}>{name}</Text>
          {state !== undefined && state !== null && (
            <Text style={styles.hint} testID={`${testID}-state`}>
              {state}
            </Text>
          )}
        </View>
        {children && <Text style={styles.toggle}>{open ? closeLabel : openLabel}</Text>}
      </Pressable>
      {open && children && <View style={styles.rowBody}>{children}</View>}
    </View>
  );
}

/** A labelled field, as the web's `Field`, with its problem under it. */
export function LabelledField({
  label,
  problem,
  ...input
}: { label: string; problem?: string | null } & TextInputProps) {
  const colors = useColors();
  const styles = useStyles();
  const { onChangeText } = input;
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.muted}
        autoCapitalize="none"
        autoCorrect={false}
        {...input}
        // A style given adds to the field's own, keeping its box.
        style={[styles.input, input.style]}
        // Typing is someone using the app, for locking when idle.
        onChangeText={(text) => {
          noteActivity();
          onChangeText?.(text);
        }}
      />
      {problem ? (
        <Text style={styles.problem} accessibilityRole="alert">
          {problem}
        </Text>
      ) : null}
    </View>
  );
}

/** A quiet line under a setting. */
export function Hint({ children, testID }: { children: ReactNode; testID?: string }) {
  const styles = useStyles();
  return (
    <Text style={styles.hint} testID={testID}>
      {children}
    </Text>
  );
}

/** A notice that something worked. */
export function Notice({ children, testID }: { children: ReactNode; testID?: string }) {
  const styles = useStyles();
  return (
    <Text
      style={styles.notice}
      testID={testID}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      {children}
    </Text>
  );
}

/** The day `iso` falls on, as the phone writes dates. */
export function dayOf(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(at);
  } catch {
    return at.toDateString();
  }
}

const useStyles = themed((colors) => ({
  section: { gap: space.small },
  sectionTitle: { fontSize: 20, fontWeight: '800', color: colors.foreground },
  rows: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  row: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  rowHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    padding: space.medium,
    minHeight: 56,
  },
  pressed: { opacity: 0.7 },
  rowText: { flex: 1, gap: 2 },
  rowName: { fontSize: 16, fontWeight: '700', color: colors.foreground },
  toggle: { fontSize: 15, fontWeight: '600', color: colors.primary },
  rowBody: { paddingHorizontal: space.medium, paddingBottom: space.medium, gap: space.medium },
  field: { gap: 4 },
  label: { fontSize: 14, fontWeight: '600', color: colors.foreground },
  input: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    color: colors.foreground,
    paddingHorizontal: space.medium,
    fontSize: 16,
  },
  hint: { fontSize: 15, lineHeight: 21, color: colors.muted },
  problem: { color: colors.problem, fontSize: 14, lineHeight: 20 },
  notice: { color: colors.foreground, fontSize: 15, lineHeight: 21, fontWeight: '600' },
}));
