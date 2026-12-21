// React Native as the app's own modules get it (`metro.config.js`), alone
// in its folder, as Metro needs it to be: all of it, with Text and
// TextInput drawn in the app's face (#1500, `face.ts`). A style's own
// `fontFamily`, as code's monospace, still wins; text inside another Text
// takes its parent's, as React Native's does. Libraries get React Native's
// own: the navigators' text takes the face from their theme
// (`navigationTheme`, SignedInTabs.tsx).
//
// Its exports are React Native's own properties, their getters still
// getters, as a CommonJS module's: no `export *`, whose module React
// Refresh takes for an ES one, and reads every export of, getters too,
// which for React Native's deprecated ones (PushNotificationIOS) throws.
import { use } from 'react';
import type { TextInputProps, TextProps } from 'react-native';
import { ROUNDED } from '../face';

const Native = require('react-native') as typeof import('react-native');

const FACE = { fontFamily: ROUNDED };

function Text({ style, ...props }: TextProps) {
  // Within a Text, its own face, which may be monospace.
  const nested = use(Native.unstable_TextAncestorContext);
  return <Native.Text {...props} style={nested ? style : [FACE, style]} />;
}

function TextInput({ style, ...props }: TextInputProps) {
  return <Native.TextInput {...props} style={[FACE, style]} />;
}

const app: Record<string, unknown> = {};
for (const key of Object.getOwnPropertyNames(Native)) {
  const descriptor = Object.getOwnPropertyDescriptor(Native, key);
  if (descriptor) Object.defineProperty(app, key, descriptor);
}
Object.defineProperties(app, {
  Text: { value: Text, enumerable: true },
  TextInput: {
    value: Object.assign(TextInput, { State: Native.TextInput.State }),
    enumerable: true,
  },
});

// Metro's CommonJS module, which the app's types don't name.
declare const module: { exports: unknown };
module.exports = app;
