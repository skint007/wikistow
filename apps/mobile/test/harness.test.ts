// The app's stand-in for the test runner must agree with the real one on
// every matcher the vector tests use, or a wrong byte could pass on a phone.
// Each case runs through both, and they must give the same verdict.
import { describe, expect, it } from 'vite-plus/test';
import { describe as group, expect as claim, it as test, runTests } from '../src/harness.ts';

type Matchers = {
  toBe(expected: unknown): void;
  toEqual(expected: unknown): void;
  toMatchObject(expected: unknown): void;
  toBeNull(): void;
  toHaveLength(length: number): void;
  toBeGreaterThan(floor: number): void;
  toThrow(expected?: unknown): void;
};
type Claims = Matchers & { not: Matchers };
type Library = {
  (actual: unknown, message?: string): Claims;
  objectContaining(expected: Record<string, unknown>): unknown;
};

const coded = (code: string) => () => {
  throw Object.assign(new Error('refused'), { code });
};

// Throws an error that says more than its code, as the client's refusals do.
const detailed = () => {
  throw Object.assign(new Error('refused'), { code: 'stale', detail: { version: 2, by: 'bob' } });
};

// An array whose first slot was never filled, as a decoder that skipped an entry would leave it.
const withHole = (): number[] => Object.assign(new Array<number>(2), { 1: 7 });

// Each case, with whether it should hold.
const cases: [string, boolean, (expect: Library) => void][] = [
  ['toBe, same', true, (e) => e('a').toBe('a')],
  ['toBe, other', false, (e) => e('a').toBe('b')],
  ['toBe, equal objects', false, (e) => e({ a: 1 }).toBe({ a: 1 })],
  ['toEqual, bytes', true, (e) => e(new Uint8Array([1, 2])).toEqual(new Uint8Array([1, 2]))],
  [
    'toEqual, one byte off',
    false,
    (e) => e(new Uint8Array([1, 2])).toEqual(new Uint8Array([1, 3])),
  ],
  ['toEqual, shorter bytes', false, (e) => e(new Uint8Array([1, 2])).toEqual(new Uint8Array([1]))],
  ['toEqual, bytes and array', false, (e) => e(new Uint8Array([1, 2])).toEqual([1, 2])],
  ['toEqual, nested', true, (e) => e({ a: [1, { b: 'c' }] }).toEqual({ a: [1, { b: 'c' }] })],
  [
    'toEqual, nested differs',
    false,
    (e) => e({ a: [1, { b: 'c' }] }).toEqual({ a: [1, { b: 'd' }] }),
  ],
  ['toEqual, undefined is absent', true, (e) => e({ a: 1, b: undefined }).toEqual({ a: 1 })],
  ['toEqual, extra property', false, (e) => e({ a: 1, b: 2 }).toEqual({ a: 1 })],
  ['toEqual, missing property', false, (e) => e({ a: 1 }).toEqual({ a: 1, b: 2 })],
  ['toEqual, longer array', false, (e) => e([1, 2]).toEqual([1])],
  ['toEqual, null and object', false, (e) => e(null).toEqual({})],
  [
    'toEqual, maps',
    true,
    (e) =>
      e(new Map([['a', [new Int8Array([1])]]])).toEqual(new Map([['a', [new Int8Array([1])]]])),
  ],
  [
    'toEqual, a map value differs',
    false,
    (e) =>
      e(new Map([['a', [new Int8Array([1])]]])).toEqual(new Map([['a', [new Int8Array([2])]]])),
  ],
  ['toEqual, a map key differs', false, (e) => e(new Map([['a', 1]])).toEqual(new Map([['b', 1]]))],
  [
    'toEqual, a larger map',
    false,
    (e) =>
      e(
        new Map([
          ['a', 1],
          ['b', 2],
        ]),
      ).toEqual(new Map([['a', 1]])),
  ],
  ['toEqual, a map and an object', false, (e) => e(new Map([['a', 1]])).toEqual({ a: 1 })],
  ['toEqual, empty map and object', false, (e) => e(new Map()).toEqual({})],
  ['toEqual, sets', true, (e) => e(new Set(['a', 'b'])).toEqual(new Set(['b', 'a']))],
  ['toEqual, a set member differs', false, (e) => e(new Set(['a'])).toEqual(new Set(['b']))],
  [
    'toEqual, signed and unsigned bytes',
    false,
    (e) => e(new Int8Array([1])).toEqual(new Uint8Array([1])),
  ],
  ['toEqual, a slot never filled', false, (e) => e(withHole()).toEqual([5, 7])],
  ['toEqual, a slot never filled is undefined', true, (e) => e(withHole()).toEqual([undefined, 7])],
  [
    'toEqual, a slot never filled inside a map',
    false,
    (e) => e(new Map([['a', withHole()]])).toEqual(new Map([['a', [5, 7]]])),
  ],
  [
    'toMatchObject, a slot never filled',
    false,
    (e) => e({ a: withHole() }).toMatchObject({ a: [5, 7] }),
  ],
  [
    'toMatchObject, undefined asked for and absent',
    false,
    (e) => e({ a: 1 }).toMatchObject({ b: undefined }),
  ],
  [
    'toMatchObject, undefined asked for and there',
    true,
    (e) => e({ a: 1, b: undefined }).toMatchObject({ b: undefined }),
  ],
  [
    'toThrow, a nested part exactly',
    true,
    (e) => e(detailed).toThrow(e.objectContaining({ detail: { version: 2, by: 'bob' } })),
  ],
  [
    'toThrow, a nested part that holds more',
    false,
    (e) => e(detailed).toThrow(e.objectContaining({ detail: { version: 2 } })),
  ],
  [
    'toThrow, a property the error lacks',
    false,
    (e) => e(coded('x')).toThrow(e.objectContaining({ detail: undefined })),
  ],
  ['toMatchObject, subset', true, (e) => e({ a: 1, b: 2 }).toMatchObject({ a: 1 })],
  [
    'toMatchObject, nested subset',
    true,
    (e) => e({ a: { b: 1, c: 2 } }).toMatchObject({ a: { b: 1 } }),
  ],
  ['toMatchObject, differs', false, (e) => e({ a: 1, b: 2 }).toMatchObject({ a: 2 })],
  ['toMatchObject, missing', false, (e) => e({ a: 1 }).toMatchObject({ b: 1 })],
  ['toBeNull, null', true, (e) => e(null).toBeNull()],
  ['toBeNull, undefined', false, (e) => e(undefined).toBeNull()],
  ['not.toBeNull, value', true, (e) => e(0).not.toBeNull()],
  ['not.toBeNull, null', false, (e) => e(null).not.toBeNull()],
  ['toHaveLength, right', true, (e) => e([1, 2]).toHaveLength(2)],
  ['toHaveLength, wrong', false, (e) => e([1, 2]).toHaveLength(3)],
  ['toBeGreaterThan, above', true, (e) => e(2).toBeGreaterThan(1)],
  ['toBeGreaterThan, equal', false, (e) => e(1).toBeGreaterThan(1)],
  ['toThrow, throws', true, (e) => e(coded('x')).toThrow()],
  ['toThrow, returns', false, (e) => e(() => 1).toThrow()],
  ['not.toThrow, returns', true, (e) => e(() => 1).not.toThrow()],
  ['not.toThrow, throws', false, (e) => e(coded('x')).not.toThrow()],
  [
    'toThrow, the code asked for',
    true,
    (e) => e(coded('hash-mismatch')).toThrow(e.objectContaining({ code: 'hash-mismatch' })),
  ],
  [
    'toThrow, another code',
    false,
    (e) => e(coded('decrypt-failed')).toThrow(e.objectContaining({ code: 'hash-mismatch' })),
  ],
  [
    'toThrow, a code but nothing thrown',
    false,
    (e) => e(() => 1).toThrow(e.objectContaining({ code: 'hash-mismatch' })),
  ],
];

const holds = (run: () => void): boolean => {
  try {
    run();
    return true;
  } catch {
    return false;
  }
};

describe('the app’s test harness', () => {
  it.each(cases)('agrees with the real matchers: %s', (_name, expected, run) => {
    expect(holds(() => run(expect as unknown as Library))).toBe(expected);
    expect(holds(() => run(claim as Library))).toBe(expected);
  });

  it('runs each registered test once, by its full name, and reports a failure', async () => {
    group('outer', () => {
      test('passes', () => claim(1).toBe(1));
      group('inner', () => {
        test('fails', () => claim(1, 'the count').toBe(2));
        test('fails later', async () => {
          await Promise.resolve();
          claim(null).not.toBeNull();
        });
      });
    });

    const outcomes = await runTests();
    expect(outcomes.map((outcome) => outcome.name)).toEqual([
      'outer > passes',
      'outer > inner > fails',
      'outer > inner > fails later',
    ]);
    expect(outcomes[0]?.failure).toBeNull();
    expect(outcomes[1]?.failure).toBe('the count: expected 1 to be 2');
    expect(outcomes[2]?.failure).toBe('expected null not to be null');
    expect(await runTests()).toEqual([]);
  });
});
