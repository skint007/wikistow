// Takes the place of `packages/client/src/sodium.ts` in the app
// (`metro.config.js`). That file waits for libsodium with a top-level
// `await`, which Hermes can't parse. Here nothing waits: the app awaits
// `ready` itself (`checks.ts`) before it loads the client library.
//
// Hermes has no WebAssembly, so libsodium's own package runs as its
// plain-JavaScript copy: the same bytes as everywhere else, but far slower
// (the passphrase key takes over half a minute). So the calls the client
// library makes go to libsodium compiled into the app instead
// (`@wikistow/sodium-native`), and the JavaScript copy keeps the rest: the
// conversions, the constants, and what only tests call.
import { nativeSodium } from '@wikistow/sodium-native';
import js from 'libsodium-wrappers-sumo';

/** libsodium's JavaScript copy alone, which the native calls are checked against. */
export { js };

/**
 * What the client library calls. Empty until `ready` resolves: libsodium's
 * package has nothing on it before then either, and the object the client
 * library imported has to be the one that is filled.
 */
export const sodium = {} as typeof js;

/** Resolves once `sodium` can be called. */
export const ready: Promise<void> = js.ready.then(() => {
  Object.assign(sodium, nativeSodium(js));
});
