// What React Native's engine (Hermes) lacks and the client library needs.
// Imported first, in `index.ts`, before anything that uses them loads.
import '@formatjs/intl-segmenter/polyfill.js';
import { getRandomValues } from 'expo-crypto';

// libsodium and Yjs take their random bytes from `crypto.getRandomValues`.
if (typeof globalThis.crypto?.getRandomValues !== 'function') {
  Object.defineProperty(globalThis, 'crypto', { value: { getRandomValues }, configurable: true });
}

// ES2023's array methods that return a changed copy, which the client
// library uses (the tree's order, `inTreeOrder`) and Hermes lacks. Each is
// added only where missing, and not enumerable, as the engine's own are. A
// typed array's `slice` is a typed array, so its copies keep their type.
type Listing = { slice(): unknown[] };

function define(
  target: object,
  name: string,
  method: (this: Listing, ...args: never[]) => unknown,
) {
  if (!(name in target)) {
    Object.defineProperty(target, name, { value: method, writable: true, configurable: true });
  }
}

const typedArray = Object.getPrototypeOf(Int8Array.prototype) as object;
for (const prototype of [Array.prototype, typedArray]) {
  define(prototype, 'toSorted', function (compare?: (a: unknown, b: unknown) => number) {
    return this.slice().sort(compare);
  });
  define(prototype, 'toReversed', function () {
    return this.slice().reverse();
  });
  define(prototype, 'with', function (index: number, value: unknown) {
    const copy = this.slice();
    const at = Math.trunc(index) + (index < 0 ? copy.length : 0);
    if (!(at >= 0 && at < copy.length)) throw new RangeError('Invalid index');
    copy[at] = value;
    return copy;
  });
}
define(Array.prototype, 'toSpliced', function (start: number, count?: number, ...items: unknown[]) {
  const copy = this.slice();
  if (count === undefined && items.length === 0 && arguments.length < 2) copy.splice(start);
  else copy.splice(start, count ?? 0, ...items);
  return copy;
});
