// The parts the You tab's settings are drawn with (#1526), laid out as
// Apple's Settings is: a group is a screen of rows, each saying how a
// setting stands, and pressing one opens a screen of its own that changes
// it. A group is drawn the same on both screens; where it is drawn
// (`SettingsPlace`) says whether its rows are listed or one of them is open.
import { Ionicons } from '@expo/vector-icons';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import { createContext, use, useEffect, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type TextInputProps,
} from 'react-native';
import { noteActivity } from '../activity';
import { space, themed, useColors } from '../theme';
import { Icon, type LucideIcon } from './icons';

/** Where a group is drawn: its rows listed, or one of them, `row`, open on its own screen. */
export type SettingsPlace = {
  row: string | null;
  /** Open `row`'s own screen, under its name. */
  open: (row: string, name: string) => void;
};
const SettingsPlaceContext = createContext<SettingsPlace>({ row: null, open: () => {} });
export const SettingsPlaceProvider = SettingsPlaceContext.Provider;

/** The row open on this screen, or null where the group's rows are listed. */
export const useOpenRow = (): string | null => use(SettingsPlaceContext).row;

/** What a group shows only beside its rows, such as a switch: nothing on an open row's screen. */
export function Listed({ children }: { children: ReactNode }) {
  return useOpenRow() === null ? children : null;
}

/** Leave `row`'s own screen once there is nothing more on it (`empty`). */
export function useLeaveEmpty(row: string, empty: boolean) {
  useLeave(useOpenRow() === row && empty);
}

/**
 * Leave this screen once `over`, or, where that came while another tab or
 * screen was in front, once it is shown again.
 */
export function useLeave(over: boolean) {
  const navigation = useNavigation();
  const focused = useIsFocused();
  useEffect(() => {
    if (over && focused && navigation.canGoBack()) navigation.goBack();
  }, [over, focused, navigation]);
}

/** A group's rows on one card, with a quiet note under it; or its open row alone. */
export function SettingsSection({
  note,
  children,
  testID,
}: {
  note?: string;
  children: ReactNode;
  testID?: string;
}) {
  const styles = useStyles();
  if (useOpenRow() !== null) return children;
  return (
    <View style={styles.section} testID={testID}>
      <View style={styles.rows}>{children}</View>
      {note && <Text style={styles.footer}>{note}</Text>}
    </View>
  );
}

/**
 * One setting: its name and how it stands, listed, which opens its own
 * screen; there, what changes it. One with nothing to change isn't pressed.
 */
export function SettingRow({
  name,
  state,
  problem,
  children,
  testID,
}: {
  name: string;
  state?: ReactNode;
  /** What went wrong with it, said over its form too: the list, which has its state, is a screen back. */
  problem?: string | null;
  children?: ReactNode;
  testID: string;
}) {
  const colors = useColors();
  const styles = useStyles();
  const { row, open } = use(SettingsPlaceContext);
  const navigation = useNavigation();
  const here = row === testID;
  // The screen's title is the row's name, in the language shown now.
  useEffect(() => {
    if (here) navigation.setOptions({ title: name });
  }, [here, name, navigation]);
  if (here) {
    return (
      <View style={styles.open}>
        {problem && (
          <Text style={styles.problem} accessibilityRole="alert" testID={`${testID}-problem`}>
            {problem}
          </Text>
        )}
        {children}
      </View>
    );
  }
  if (row !== null) return null;
  return (
    <Pressable
      testID={testID}
      accessibilityRole={children ? 'button' : 'text'}
      // The row's state too, as a sighted person reads it under the name.
      accessibilityLabel={[name, typeof state === 'string' ? state : null]
        .filter(Boolean)
        .join(', ')}
      disabled={!children}
      onPress={() => open(testID, name)}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={styles.rowText}>
        <Text style={styles.rowName}>{name}</Text>
        {state !== undefined && state !== null && (
          <Text style={styles.state} testID={`${testID}-state`}>
            {state}
          </Text>
        )}
      </View>
      {children && <Ionicons name="chevron-forward" size={18} color={colors.muted} />}
    </Pressable>
  );
}

/** A row's icon, white on a tile of its own colour, so a group is found by its look. */
export type RowIcon = { glyph: LucideIcon; tile: string };

/** Text this much larger than usual leaves no room for a value beside its name. */
const VALUE_BELOW = 1.35;

/**
 * A row that opens a screen (a chevron), does something at once (`action`,
 * in the primary colour), or, with no `onPress`, only says something.
 */
export function LinkRow({
  label,
  detail,
  value,
  icon,
  action = false,
  busy = false,
  onPress,
  testID,
}: {
  label: string;
  /** What is behind it, under its name. */
  detail?: string;
  /** How it stands, at the row's end. */
  value?: string;
  icon?: RowIcon;
  action?: boolean;
  /** Doing what it does, and not pressed twice. */
  busy?: boolean;
  onPress?: () => void;
  testID: string;
}) {
  const colors = useColors();
  const styles = useStyles();
  const below = useWindowDimensions().fontScale > VALUE_BELOW;
  const under = detail ?? (below ? value : undefined);
  return (
    <Pressable
      testID={testID}
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityState={{ busy, disabled: busy }}
      accessibilityLabel={[label, value, detail].filter(Boolean).join(', ')}
      disabled={!onPress || busy}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      {icon && (
        <View style={[styles.tile, { backgroundColor: icon.tile }]}>
          <Icon icon={icon.glyph} size={18} color="#fff" />
        </View>
      )}
      <View style={styles.rowText}>
        <Text style={[styles.rowName, action && styles.action]}>{label}</Text>
        {under ? <Text style={styles.state}>{under}</Text> : null}
      </View>
      {value && !below ? (
        <Text style={styles.value} numberOfLines={1}>
          {value}
        </Text>
      ) : null}
      {busy && <ActivityIndicator color={colors.muted} />}
      {onPress && !action && <Ionicons name="chevron-forward" size={18} color={colors.muted} />}
    </Pressable>
  );
}

/** A setting that is on or off, changed where it is listed. */
export function SwitchRow({
  name,
  note,
  value,
  disabled = false,
  onChange,
  testID,
}: {
  name: string;
  note?: string;
  value: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  testID: string;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={styles.rowName}>{name}</Text>
        {note && <Text style={styles.state}>{note}</Text>}
      </View>
      <Switch
        testID={testID}
        accessibilityLabel={name}
        {...(note && { accessibilityHint: note })}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        // iOS's sits at the row's top on its own.
        style={styles.switch}
        trackColor={{ true: colors.primary, false: colors.border }}
        // Android's own thumb is its theme's teal; iOS draws a white one.
        {...(Platform.OS === 'android' && { thumbColor: colors.card })}
      />
    </View>
  );
}

/** One of several, as Apple's lists have it: the one chosen is ticked. */
export function Choices<T extends string | number | null>({
  label,
  options,
  value,
  choose,
  again = false,
  disabled = false,
  testID,
}: {
  label: string;
  options: readonly { value: T; label: string; detail?: string; before?: ReactNode }[];
  value: T;
  choose: (value: T) => void;
  /** Whether the one chosen can be pressed again. */
  again?: boolean;
  disabled?: boolean;
  /** Each option's is this and its value, `off` for null. */
  testID: string;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.rows}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <Pressable
            key={String(option.value)}
            testID={`${testID}-${option.value ?? 'off'}`}
            accessibilityRole="radio"
            accessibilityState={{ checked: on, disabled }}
            accessibilityLabel={option.detail ? `${option.label}, ${option.detail}` : option.label}
            disabled={disabled}
            onPress={() => {
              if (!on || again) choose(option.value);
            }}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          >
            {option.before}
            <View style={styles.rowText}>
              <Text style={styles.rowName}>{option.label}</Text>
              {option.detail && <Text style={styles.state}>{option.detail}</Text>}
            </View>
            {/* Its room kept, so no name moves as another is chosen. */}
            <Ionicons
              name="checkmark"
              size={22}
              color={colors.primary}
              style={!on && styles.unticked}
            />
          </Pressable>
        );
      })}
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
  // On an open row's screen no card is behind it, so it is one itself.
  const open = useOpenRow() !== null;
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
        style={[styles.input, open && styles.inputOpen, input.style]}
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
  rows: {
    backgroundColor: colors.card,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  footer: { fontSize: 13, lineHeight: 18, color: colors.muted, paddingHorizontal: space.medium },
  open: { gap: space.medium },
  // Each row's line is over it, and the first's lies on the card's own edge.
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: space.medium,
    paddingVertical: 12,
    minHeight: 52,
    marginTop: -StyleSheet.hairlineWidth,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  pressed: { backgroundColor: colors.border },
  rowText: { flex: 1, gap: 2 },
  rowName: { fontSize: 17, color: colors.foreground },
  state: { fontSize: 14, lineHeight: 19, color: colors.muted },
  unticked: { opacity: 0 },
  switch: { alignSelf: 'center' },
  tile: { width: 30, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  action: { color: colors.primary },
  value: { flexShrink: 1, maxWidth: '55%', fontSize: 16, color: colors.muted },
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
  inputOpen: { backgroundColor: colors.card },
  hint: { fontSize: 15, lineHeight: 21, color: colors.muted },
  problem: { color: colors.problem, fontSize: 14, lineHeight: 20 },
  notice: { color: colors.foreground, fontSize: 15, lineHeight: 21, fontWeight: '600' },
}));
