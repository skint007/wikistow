// Yjs's helper library (lib0) asks for `isomorphic-webcrypto` under React
// Native, a package nothing installs any more. It only wants random bytes,
// so `metro.config.js` hands it this instead, over the engine's own source.

const source = (): Crypto => {
  const found = globalThis.crypto;
  if (typeof found?.getRandomValues !== 'function') {
    throw new Error('This engine has no crypto.getRandomValues');
  }
  return found;
};

export default {
  ensureSecure(): void {},
  get subtle(): SubtleCrypto | undefined {
    return globalThis.crypto?.subtle;
  },
  getRandomValues<T extends ArrayBufferView>(array: T): T {
    return source().getRandomValues(array as T & Uint8Array<ArrayBuffer>);
  },
};
