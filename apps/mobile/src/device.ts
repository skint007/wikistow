// What the phone itself gives the app: its secure store, its browser, its
// random bytes and its language. Everything else in `src` takes these as
// arguments, so it runs in Node's tests without a phone.
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import type { SecretText } from './session';
import type { SignInTools } from './sign-in';
import { js, sodium } from './sodium';

// The Keychain on iOS, and a key in the Android Keystore that encrypts the
// value on Android. Not copied to another phone with a backup: a session is
// this phone's own.
const KEPT_ON_THIS_PHONE = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
} as const;

function secretText(key: string): SecretText {
  return {
    read: () => SecureStore.getItemAsync(key, KEPT_ON_THIS_PHONE),
    write: (text) => SecureStore.setItemAsync(key, text, KEPT_ON_THIS_PHONE),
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

/** Closes the sign-in browser, as when the person gives up from the app. */
export const closeBrowser = (): void => {
  WebBrowser.dismissAuthSession();
};

/** The phone's language, as BCP 47, such as `de-AT`. */
export const phoneLanguage = (): string => Intl.DateTimeFormat().resolvedOptions().locale;
