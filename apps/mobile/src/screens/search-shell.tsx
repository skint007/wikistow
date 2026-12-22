// Search's field and the room for what it finds, on Android: the field at
// the top (#1503). iOS has the system's own (`search-shell.ios.tsx`), with
// the same exports.
import { Ionicons } from '@expo/vector-icons';
import { useState, type ReactNode } from 'react';
import { TextInput, View } from 'react-native';
import { space, themed, useColors } from '../theme';
import { ClearOfBars } from './tab-bar';

export type SearchField = {
  /** What the field holds, typed or set, as by a chip. */
  value: string;
  onChange: (text: string) => void;
  /** The keyboard's search key. */
  onSubmit: () => void;
  /** What it says while empty, and to a screen reader. */
  placeholder: string;
};

/** Nothing more for a list of what was found: iOS's makes room for the keyboard. */
export const foundList = {};

export function SearchShell({
  field,
  children,
}: {
  /** The screen's title, which only iOS shows. */
  title: string;
  field: SearchField;
  /** Whether what is shown ends above the tab bar, on iOS: here it always does. */
  aboveBar: boolean;
  children: ReactNode;
}) {
  const colors = useColors();
  const styles = useStyles();
  const [focused, setFocused] = useState(false);
  return (
    <ClearOfBars top style={styles.screen}>
      <View style={[styles.ring, focused && styles.ringOn]}>
        <View style={[styles.field, focused && styles.fieldOn]}>
          <Ionicons name="search-outline" size={18} color={colors.muted} />
          <TextInput
            testID="search-field"
            style={styles.input}
            value={field.value}
            onChangeText={field.onChange}
            onSubmitEditing={field.onSubmit}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder={field.placeholder}
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            clearButtonMode="while-editing"
            returnKeyType="search"
            accessibilityLabel={field.placeholder}
          />
        </View>
      </View>
      {children}
    </ClearOfBars>
  );
}

const useStyles = themed((colors) => ({
  screen: { flex: 1, backgroundColor: colors.background },
  // The ring around the field while it is focused, as the web's focus ring.
  ring: {
    marginHorizontal: space.medium - 3,
    marginTop: space.small,
    padding: 2,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  ringOn: {
    borderColor: colors.tokens['primary-soft'],
    backgroundColor: colors.tokens['primary-soft'],
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.small,
    paddingHorizontal: 12,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  fieldOn: { borderColor: colors.primary },
  input: { flex: 1, paddingVertical: 10, fontSize: 16, color: colors.foreground },
}));
