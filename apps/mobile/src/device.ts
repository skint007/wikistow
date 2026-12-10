// What the phone itself gives the app: its secure store, its browser, its
// random bytes and its language. Everything else in `src` takes these as
// arguments, so it runs in Node's tests without a phone.
import * as Linking from 'expo-linking';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import { AppState, Platform } from 'react-native';
import type { SecretText } from './session';
import type { SignInTools } from './sign-in';
import { js, sodium } from './sodium';

// The Keychain on iOS, and a key in the Android Keystore that encrypts the
// value on Android. Not copied to another phone with a backup: a session is
// this phone's own.
const KEPT_ON_THIS_PHONE = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
} as const;

/**
 * Fails if what the secure store holds hasn't reached the phone's storage.
 *
 * Android's store keeps its values in one file and writes the whole file on
 * each change. `expo-secure-store` 58 doesn't look at whether a value's write
 * got there, so a full phone would keep a value only until the app closed.
 * It does look when it removes one. So a marker is set and removed: removing
 * it writes the file again, with the value just written in it, and says how
 * that went. The Keychain on iOS says so itself.
 */
async function written(key: string): Promise<void> {
  if (Platform.OS !== 'android') return;
  const marker = `${key}.written`;
  await SecureStore.setItemAsync(marker, '1', KEPT_ON_THIS_PHONE);
  await SecureStore.deleteItemAsync(marker, KEPT_ON_THIS_PHONE);
}

function secretText(key: string): SecretText {
  return {
    read: () => SecureStore.getItemAsync(key, KEPT_ON_THIS_PHONE),
    write: async (text) => {
      await SecureStore.setItemAsync(key, text, KEPT_ON_THIS_PHONE);
      await written(key);
    },
    clear: () => SecureStore.deleteItemAsync(key, KEPT_ON_THIS_PHONE),
  };
}

/** Where the session is kept (`session.ts`). */
export const sessionSecret = secretText('wikistow.session');

/** `fetch` that sends none of the phone's cookies. Call after `sodium.ts`'s `ready`. */
export const send: typeof fetch = (input, init) => fetch(input, { ...init, credentials: 'omit' });

export const signInTools: SignInTools = {
  send,
  randomBytes: (length) => sodium.randombytes_buf(length),
  // Once a sign-in, over 43 bytes: libsodium's JavaScript is quick enough.
  sha256: (bytes) => js.crypto_hash_sha256(bytes),
  // The system's own sign-in browser: a sheet over the app on iOS, a tab of
  // the person's browser on Android. It shares that browser's cookies and
  // passkeys, and ends when a page opens the app's link.
  async browse(url, returnLink) {
    const result = await WebBrowser.openAuthSessionAsync(url, returnLink);
    return result.type === 'success' ? result.url : null;
  },
};

/**
 * Closes the sign-in browser, if the phone lets an app do that: iOS does,
 * Android doesn't. `signIn` stops waiting for it either way.
 */
export const closeBrowser = (): void => {
  try {
    WebBrowser.dismissAuthSession();
  } catch {
    // Android: the tab stays until the person closes it.
  }
};

/** The link the app was opened by, if it was opened by one. */
export const openedBy = (): Promise<string | null> => Linking.getInitialURL();

/** Calls `listener` with each link that reaches the app while it runs. Answers how to stop. */
export function onLink(listener: (link: string) => void): () => void {
  const listening = Linking.addEventListener('url', ({ url }) => listener(url));
  return () => listening.remove();
}

/** Calls `listener` each time the person comes back to the app. Answers how to stop. */
export function onReturn(listener: () => void): () => void {
  const listening = AppState.addEventListener('change', (state) => {
    if (state === 'active') listener();
  });
  return () => listening.remove();
}

/**
 * The phone's language, as BCP 47, such as `de-AT`. On iOS this is the
 * person's first language among those the app says it has
 * (`CFBundleLocalizations` in `app.config.js`), so a language missing from
 * that list shows English however complete its catalog is.
 */
export const phoneLanguage = (): string => Intl.DateTimeFormat().resolvedOptions().locale;
