// The version is the release's, which `scripts/version.ts` keeps in package.json.
const { version } = require('./package.json');

// The app's ID in both stores (Scott, 2026-12-09, #1013). A store never lets
// a published app change it.
const APP_ID = 'dev.skint007.wikistow';

module.exports = {
  expo: {
    name: 'WikiStow',
    slug: 'wikistow',
    version,
    orientation: 'portrait',
    icon: './assets/icon.png',
    userInterfaceStyle: 'light',
    ios: {
      bundleIdentifier: APP_ID,
      supportsTablet: true,
    },
    android: {
      package: APP_ID,
      adaptiveIcon: {
        backgroundColor: '#E6F4FE',
        foregroundImage: './assets/android-icon-foreground.png',
        backgroundImage: './assets/android-icon-background.png',
        monochromeImage: './assets/android-icon-monochrome.png',
      },
      predictiveBackGestureEnabled: false,
    },
  },
};
