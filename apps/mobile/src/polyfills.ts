// What React Native's engine (Hermes) lacks and the client library needs.
// Imported first, in `index.ts`, before anything that uses them loads.
import '@formatjs/intl-segmenter/polyfill.js';
import { getRandomValues, randomUUID } from 'expo-crypto';
import { addArrayCopies } from './array-copies';

// libsodium and Yjs take their random bytes from `crypto.getRandomValues`.
if (typeof globalThis.crypto?.getRandomValues !== 'function') {
  Object.defineProperty(globalThis, 'crypto', { value: { getRandomValues }, configurable: true });
}
// Import keys each change it sends by `crypto.randomUUID` (#1273).
if (typeof globalThis.crypto.randomUUID !== 'function') {
  Object.defineProperty(globalThis.crypto, 'randomUUID', { value: randomUUID, configurable: true });
}

// The array methods that return a changed copy (`array-copies.ts`).
addArrayCopies();
