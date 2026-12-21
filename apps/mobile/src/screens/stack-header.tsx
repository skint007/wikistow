// A stack's header title in the app's face (#1500). On iOS the native
// header draws its title with React Native's older font lookup, which
// doesn't know SF Rounded (`ui-rounded`) and falls back to the system's
// face; drawn as the app's own text, it takes it, as the rest of the app
// does. The back button's label stays the system's face (`System`): with
// any other, iOS no longer shortens a long one to "Back" or the arrow.
// Android's header finds Nunito by its name, from the theme's fonts.
import { Platform, Text } from 'react-native';
import { fonts, useColors } from '../theme';

function StackTitle({ children }: { children: string }) {
  const colors = useColors();
  return (
    <Text
      accessibilityRole="header"
      numberOfLines={1}
      style={{ ...fonts.bold, fontSize: 17, color: colors.foreground }}
    >
      {children}
    </Text>
  );
}

/** A native stack's `screenOptions` for its title, spread into its own. */
export const stackTitle =
  Platform.OS === 'ios'
    ? { headerTitle: StackTitle, headerBackTitleStyle: { fontFamily: 'System' } }
    : {};
