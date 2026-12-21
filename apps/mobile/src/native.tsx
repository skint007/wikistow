// React Native as the app's own modules get it (`metro.config.js`): all of
// it, with Text and TextInput drawn in the app's face (#1500), the web's
// rounded one (`--font-sans`, packages/ui/src/styles/theme.css). A style's
// own `fontFamily`, as code's monospace, still wins; text inside another
// Text takes its parent's, as React Native's does. Libraries get React
// Native's own: the navigators' text takes the face from their theme
// (`navigationTheme`, SignedInTabs.tsx).
import { use } from 'react';
import {
  Platform,
  Text as NativeText,
  TextInput as NativeTextInput,
  unstable_TextAncestorContext as InText,
  type TextInputProps,
  type TextProps,
} from 'react-native';

export * from 'react-native';

/**
 * The app's face: SF Rounded on iOS, a face of the system's, and Nunito on
 * Android, bundled with the app (`assets/fonts`, the `expo-font` plugin in
 * `app.config.js`), with its weights from 200 to 900.
 */
export const ROUNDED = Platform.select({ ios: 'ui-rounded', default: 'Nunito' });

const FACE = { fontFamily: ROUNDED };

export function Text({ style, ...props }: TextProps) {
  // Within a Text, its own face, which may be monospace.
  const nested = use(InText);
  return <NativeText {...props} style={nested ? style : [FACE, style]} />;
}

export const TextInput = Object.assign(
  function TextInput({ style, ...props }: TextInputProps) {
    return <NativeTextInput {...props} style={[FACE, style]} />;
  },
  { State: NativeTextInput.State },
);
