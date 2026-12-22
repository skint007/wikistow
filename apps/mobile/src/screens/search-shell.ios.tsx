// Search's field on iOS (#1518): the system's own. The Search tab is its
// search tab (`tab-bar.ios.tsx`): pressed, the tab bar turns into the field
// at the bottom, the keyboard up, and its × goes back to the tab before, as
// Scott asked (2026-12-22). iOS gives the field to a native stack's screen
// alone, so what is found is drawn in one of its own. `search-shell.tsx` is
// Android's, with the same exports.
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { KeyboardAvoidingView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { SearchBarCommands } from 'react-native-screens';
import { useColors } from '../theme';
import type { SearchField } from './search-shell';
import { stackTitle } from './stack-header';
import { ClearOfBars, underTabBar } from './tab-bar';

const Stack = createNativeStackNavigator<{ Found: undefined }>();

/** The field's height over the keyboard, with the room around it. */
const FIELD = 68;

/** For a list of what was found: its end stays above the keyboard, which a drag puts away. */
export const foundList = {
  ...underTabBar,
  automaticallyAdjustKeyboardInsets: true,
  keyboardDismissMode: 'on-drag',
} as const;

export function SearchShell({
  title,
  field,
  aboveBar,
  children,
}: {
  title: string;
  field: SearchField;
  /** Whether what is shown ends above the bar, as a plugin's view, which doesn't scroll under it. */
  aboveBar: boolean;
  children: ReactNode;
}) {
  const colors = useColors();
  const { top } = useSafeAreaInsets();
  const bar = useRef<SearchBarCommands>(null);
  // The system's field holds its own text: this is what it holds, as last
  // typed in it or set here, so only a change made elsewhere is written to it.
  const held = useRef('');
  const now = useRef(field);
  now.current = field;
  const { value, placeholder } = field;
  useEffect(() => {
    if (value === held.current) return;
    held.current = value;
    bar.current?.setText(value);
  }, [value]);
  const searchBar = useMemo(() => {
    const typed = (text: string) => {
      if (text === held.current) return;
      held.current = text;
      now.current.onChange(text);
    };
    return {
      ref: bar,
      placeholder,
      autoCapitalize: 'none' as const,
      tintColor: colors.primary,
      // What is found stays in view, and in reach, while the field is typed in.
      obscureBackground: false,
      hideWhenScrolling: false,
      onChangeText: ({ nativeEvent }: { nativeEvent: { text: string } }) => typed(nativeEvent.text),
      onSearchButtonPress: () => now.current.onSubmit(),
      onCancelButtonPress: () => typed(''),
    };
  }, [placeholder, colors.primary]);
  return (
    <Stack.Navigator
      screenOptions={{
        ...stackTitle,
        headerStyle: { backgroundColor: colors.background },
        headerTitleStyle: { color: colors.foreground },
        headerShadowVisible: false,
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      <Stack.Screen name="Found" options={{ title, headerSearchBarOptions: searchBar }}>
        {() => (
          // Below the header, or the status bar while the field is typed in
          // and iOS puts the header away: the screen runs under both.
          <ClearOfBars top bottom={aboveBar}>
            {/* A plugin's view, and the list under it, don't inset themselves
                for the keyboard: they end above it and the field. Always
                here, so it knows of a keyboard already up when one shows. */}
            <KeyboardAvoidingView
              style={{ flex: 1 }}
              behavior="padding"
              enabled={aboveBar}
              keyboardVerticalOffset={top + FIELD}
            >
              {children}
            </KeyboardAvoidingView>
          </ClearOfBars>
        )}
      </Stack.Screen>
    </Stack.Navigator>
  );
}
