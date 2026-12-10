// What React Native's engine (Hermes) lacks and the client library needs.
// Imported first, in `index.ts`, before anything that uses them loads.
import '@formatjs/intl-segmenter/polyfill.js';
import { getRandomValues } from 'expo-crypto';

// libsodium and Yjs take their random bytes from `crypto.getRandomValues`.
if (typeof globalThis.crypto?.getRandomValues !== 'function') {
  Object.defineProperty(globalThis, 'crypto', { value: { getRandomValues }, configurable: true });
}
