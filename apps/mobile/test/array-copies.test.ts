import { describe, expect, it } from 'vite-plus/test';
import { addArrayCopies } from '../src/array-copies.ts';

const NAMES = ['toSorted', 'toReversed', 'with', 'toSpliced'] as const;
const typed = Object.getPrototypeOf(Int8Array.prototype) as Record<string, unknown>;
const arrays = Array.prototype as unknown as Record<string, unknown>;

// Each call, run on what it's given, as the client library might make it.
const CASES: [string, () => unknown][] = [
  // oxlint-disable-next-line require-array-sort-compare -- the default order is what's tested
  ['toSorted', () => [3, 1, 2].toSorted()],
  ['toSorted by', () => ['b', 'a', 'c'].toSorted((a, b) => b.localeCompare(a))],
  ['toSorted typed', () => Array.from(new Uint8Array([3, 1, 2]).toSorted())],
  ['toReversed', () => [1, 2, 3].toReversed()],
  ['with', () => [1, 2, 3].with(1, 9)],
  ['with from the end', () => [1, 2, 3].with(-1, 9)],
  ['with NaN', () => [1, 2, 3].with(Number.NaN, 9)],
  ['with a fraction', () => [1, 2, 3].with(-0.5, 9)],
  ['with past the end', () => [1, 2, 3].with(3, 9)],
  ['toSorted by a non-function', () => [1].toSorted('no' as never)],
  ['with typed', () => Array.from(new Uint8Array([1, 2, 3]).with(0, 7))],
  // The library's types insist on a start; the spec allows none.
  ['toSpliced none', () => ([1, 2] as unknown as { toSpliced(): number[] }).toSpliced()],
  ['toSpliced start', () => [1, 2, 3].toSpliced(1)],
  ['toSpliced undefined count', () => [1, 2, 3].toSpliced(1, undefined)],
  ['toSpliced insert', () => [1, 2, 3].toSpliced(1, 1, 8, 9)],
  ['toSpliced from the end', () => [1, 2, 3].toSpliced(-1, 1)],
];

/** Each case's answer, or the error's type, as the methods in place give it. */
function answers() {
  return CASES.map(([name, run]) => {
    try {
      return [name, run()];
    } catch (error) {
      return [name, (error as Error).constructor.name];
    }
  });
}

describe('addArrayCopies', () => {
  it('answers as the engine’s own methods do, and leaves the original alone', () => {
    const engines = answers();
    const owned = NAMES.map((name) => [name, arrays[name], typed[name]] as const);
    try {
      for (const name of NAMES) {
        delete arrays[name];
        delete typed[name];
      }
      addArrayCopies();
      expect(answers()).toEqual(engines);
    } finally {
      for (const [name, array, typedArray] of owned) {
        Object.defineProperty(arrays, name, { value: array, writable: true, configurable: true });
        if (typedArray)
          Object.defineProperty(typed, name, {
            value: typedArray,
            writable: true,
            configurable: true,
          });
      }
    }
    const original = [3, 1, 2];
    // oxlint-disable-next-line require-array-sort-compare -- only that it copies
    original.toSorted();
    expect(original).toEqual([3, 1, 2]);
  });

  it('keeps an engine’s own method where it has one', () => {
    const own = arrays.toSorted;
    addArrayCopies();
    expect(arrays.toSorted).toBe(own);
    expect(Object.keys(Array.prototype)).toEqual([]);
  });
});
