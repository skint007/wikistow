// The version is the release's, which `scripts/version.ts` keeps in package.json.
const { version } = require('./package.json');

// The app's ID in both stores (Scott, 2026-12-09, #1013). A store never lets
// a published app change it.
const APP_ID = 'dev.skint007.wikistow';

// The languages WikiStow ships in, which are the ones the app has a catalog
// for (src/locales). test/words.test.ts holds the catalogs to this list.
const LANGUAGES = require('../../packages/ui/src/locales/languages.json')
  .filter((language) => language.shipped)
  .map((language) => language.code);

// iOS shows it in English whatever the phone's language: the app has no
// translated InfoPlist strings yet.
const FACE_ID = 'WikiStow uses Face ID to unlock your vault.';
const PHOTOS = 'WikiStow uses the photo you choose as your avatar.';

module.exports = {
  expo: {
    name: 'WikiStow',
    slug: 'wikistow',
    // The browser hands a sign-in back by a `wikistow://` link (src/sign-in.ts),
    // and `wikistow://checks` opens the checks (docs/mobile.md).
    scheme: 'wikistow',
    plugins: [
      // Back on Android, past the keyboard where React Native can take it so
      // (#1632). It decides what `predictiveBackGestureEnabled` otherwise would.
      './plugins/android-back',
      'expo-web-browser',
      // iOS asks the person before an app first uses Face ID, with this line.
      // The vault key is kept behind it (src/unlock.ts).
      ['expo-secure-store', { faceIDPermission: FACE_ID }],
      ['expo-local-authentication', { faceIDPermission: FACE_ID }],
      // An avatar is chosen from the phone's photos (#1263), with the
      // system's own picker, which needs no access to the rest of them. The
      // camera and microphone the module could ask for are kept out.
      [
        'expo-image-picker',
        { photosPermission: PHOTOS, cameraPermission: false, microphonePermission: false },
      ],
      // The app's face on Android (#1500, `src/native/index.tsx`): Nunito, the
      // web's, at each weight the app's styles ask for. Static faces, cut
      // from Google Fonts' variable Nunito: Android 7 can't set a variable
      // font's weight, and draws that one at its lightest. iOS draws SF
      // Rounded, which it has.
      [
        'expo-font',
        {
          android: {
            fonts: [
              {
                fontFamily: 'Nunito',
                fontDefinitions: [
                  { path: './assets/fonts/Nunito-Regular.ttf', weight: 400 },
                  { path: './assets/fonts/Nunito-Medium.ttf', weight: 500 },
                  { path: './assets/fonts/Nunito-SemiBold.ttf', weight: 600 },
                  { path: './assets/fonts/Nunito-Bold.ttf', weight: 700 },
                  { path: './assets/fonts/Nunito-ExtraBold.ttf', weight: 800 },
                ],
              },
            ],
          },
        },
      ],
    ],
    version,
    orientation: 'portrait',
    // The web's W on its orange (`apps/web/public/favicon.svg`). iOS draws its
    // own from layers, below; this is for what asks for a flat one.
    icon: './assets/icon.png',
    // The palette follows the account's choice, or the phone's light or dark
    // for System (#1263, src/theme.ts).
    userInterfaceStyle: 'automatic',
    ios: {
      bundleIdentifier: APP_ID,
      // An Icon Composer document (docs/mobile.md): iOS puts its own light and
      // glass on the W, and makes the dark, tinted and clear ones from it.
      icon: './assets/AppIcon.icon',
      infoPlist: {
        // The languages the app has (src/locales). iOS gives an app the
        // person's language only if the app lists it here, and English
        // otherwise, whatever the app's own catalogs hold.
        CFBundleLocalizations: LANGUAGES,
        // The status bar follows the palette shown, not the phone's light
        // or dark: App.tsx sets the windows' style to the palette's
        // (`Appearance.setColorScheme`), and expo-status-bar sets the bar's
        // (a plugin theme's too, SignedInTabs.tsx). Both reach the bar only
        // when no screen decides it: with screens deciding, iOS 27 drops the
        // app-wide style, and react-native-screens' "auto" reads the phone's.
        UIViewControllerBasedStatusBarAppearance: false,
      },
      supportsTablet: true,
    },
    android: {
      package: APP_ID,
      adaptiveIcon: {
        backgroundColor: '#C8461A',
        foregroundImage: './assets/android-icon-foreground.png',
        backgroundImage: './assets/android-icon-background.png',
        monochromeImage: './assets/android-icon-monochrome.png',
      },
      // Share to WikiStow (#1046): text and links, and images, one or many,
      // which the app's own module reads (modules/wikistow-share).
      intentFilters: [
        {
          action: 'SEND',
          category: ['DEFAULT'],
          data: [{ mimeType: 'text/plain' }, { mimeType: 'image/*' }],
        },
        {
          action: 'SEND_MULTIPLE',
          category: ['DEFAULT'],
          data: [{ mimeType: 'image/*' }],
        },
      ],
    },
  },
};
