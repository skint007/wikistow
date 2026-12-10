// libsodium for the phone app, compiled from its source into the app
// (`cpp/`, `android/`, `WikistowSodium.podspec`). Importing this loads the
// native module, so it only runs inside the app.
import type sodium from 'libsodium-wrappers-sumo';
import { withNative } from './bound.ts';
import native from './NativeWikistowSodium.ts';

export { BOUND } from './bound.ts';

/** `js` with the slow calls answered by the native libsodium (`BOUND`). */
export const nativeSodium = (js: typeof sodium): typeof sodium => withNative(js, native);

/** The native libsodium's version, such as "1.0.22". */
export const nativeVersion = (): string => native.version();
