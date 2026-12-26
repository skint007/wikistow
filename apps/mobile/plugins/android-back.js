// Which way Android hands the app a Back (#1632). By the old way it is a key
// press, which goes to the keyboard before the app. Gboard can keep the text
// field it last typed in, though that field's screen is gone, and sends each
// Back there, where Android drops it: Back then does nothing on any screen.
// The new way (`enableOnBackInvokedCallback`) goes past the keyboard.
//
// Only from Android 16: React Native takes a Back the new way there alone
// (`ReactActivity`), so on 13 to 15 any Back would close the app
// (https://github.com/react/react-native/issues/58407). Expo's own setting,
// `predictiveBackGestureEnabled`, is one answer for every version, so the
// manifest is given a value that Android looks up by its version instead.
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const NAME = 'wikistow_back_past_keyboard';

const values = (on) => `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <bool name="${NAME}">${on}</bool>
</resources>
`;

module.exports = function withAndroidBack(config) {
  const named = withAndroidManifest(config, (mod) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    app.$['android:enableOnBackInvokedCallback'] = `@bool/${NAME}`;
    return mod;
  });
  return withDangerousMod(named, [
    'android',
    (mod) => {
      const res = join(mod.modRequest.platformProjectRoot, 'app/src/main/res');
      for (const [folder, on] of [
        ['values', false],
        ['values-v36', true],
      ]) {
        mkdirSync(join(res, folder), { recursive: true });
        writeFileSync(join(res, folder, 'back.xml'), values(on));
      }
      return mod;
    },
  ]);
};
