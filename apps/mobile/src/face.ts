// The app's face (#1500), the web's rounded one (`--font-sans`,
// packages/ui/src/styles/theme.css): SF Rounded on iOS, a face of the
// system's, and Nunito on Android, bundled with the app (`assets/fonts`, the
// `expo-font` plugin in `app.config.js`) at the weights the app's styles
// use, 400 to 800. Read by the app's React Native (`native/index.tsx`),
// which this mustn't import: the platform is the one Expo's build names.

export const ROUNDED = process.env.EXPO_OS === 'ios' ? 'ui-rounded' : 'Nunito';
