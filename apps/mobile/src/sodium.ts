// Takes the place of `packages/client/src/sodium.ts` in the app
// (`metro.config.js`). That file waits for libsodium with a top-level
// `await`, which Hermes can't parse. Here nothing waits: the app awaits
// `ready` itself (`checks.ts`) before it loads the client library.
//
// Hermes has no WebAssembly, so libsodium runs as its plain-JavaScript copy:
// the same bytes as everywhere else, but far slower (the passphrase key takes
// over half a minute). The app's own binding to libsodium replaces the slow
// calls (#1013), and this file is where it goes in.
import sodium from 'libsodium-wrappers-sumo';

/** Resolves once `sodium` can be called. */
export const ready: Promise<void> = sodium.ready;

export { sodium };
