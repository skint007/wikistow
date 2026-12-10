// Stands in for `vite-plus/test` inside the app (`metro.config.js`), so the
// client's own vector tests run on the phone's engine as they are. It has
// only the matchers those tests use. `test/harness.test.ts` checks it against
// the real ones in Node: a matcher too lax here would pass a wrong byte.

type Run = () => unknown;
type Test = { name: string; run: Run };

const tests: Test[] = [];
const path: string[] = [];

export function describe(name: string, body: () => void): void {
  path.push(name);
  try {
    body();
  } finally {
    path.pop();
  }
}

export function it(name: string, run: Run): void {
  tests.push({ name: [...path, name].join(' > '), run });
}

export type Outcome = { name: string; failure: string | null; ms: number };

/** Runs every test registered so far, in order, and forgets them. */
export async function runTests(): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  for (const { name, run } of tests.splice(0)) {
    const started = Date.now();
    let failure: string | null = null;
    try {
      await run();
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    outcomes.push({ name, failure, ms: Date.now() - started });
  }
  return outcomes;
}

const CONTAINING = Symbol('objectContaining');
type Containing = { [CONTAINING]: Record<string, unknown> };
const isContaining = (value: unknown): value is Containing =>
  typeof value === 'object' && value !== null && CONTAINING in value;

const isBytes = (value: unknown): value is ArrayBufferView =>
  ArrayBuffer.isView(value) && !(value instanceof DataView);

const isPlain = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * `toEqual`'s equality: the same shape and values, where a property holding
 * `undefined` counts as absent. With `subset`, `actual` may hold more
 * properties than `expected` (`toMatchObject`, `objectContaining`).
 */
function equals(actual: unknown, expected: unknown, subset: boolean): boolean {
  if (isContaining(expected)) return equals(actual, expected[CONTAINING], true);
  if (Object.is(actual, expected)) return true;
  if (typeof actual !== 'object' || typeof expected !== 'object') return false;
  if (actual === null || expected === null) return false;
  if (isBytes(actual) || isBytes(expected)) {
    if (!isBytes(actual) || !isBytes(expected)) return false;
    if (actual.constructor !== expected.constructor) return false;
    const a = new Uint8Array(actual.buffer, actual.byteOffset, actual.byteLength);
    const b = new Uint8Array(expected.buffer, expected.byteOffset, expected.byteLength);
    return a.length === b.length && a.every((byte, index) => byte === b[index]);
  }
  if (Array.isArray(actual) || Array.isArray(expected)) {
    if (!Array.isArray(actual) || !Array.isArray(expected)) return false;
    return (
      actual.length === expected.length &&
      actual.every((item, index) => equals(item, expected[index], subset))
    );
  }
  // Maps and sets by their entries, with keys and members compared as a map
  // looks them up: the vectors key theirs by strings.
  if (actual instanceof Map || expected instanceof Map) {
    if (!(actual instanceof Map) || !(expected instanceof Map)) return false;
    if (actual.size !== expected.size) return false;
    return [...expected].every(
      ([key, value]) => actual.has(key) && equals(actual.get(key), value, subset),
    );
  }
  if (actual instanceof Set || expected instanceof Set) {
    if (!(actual instanceof Set) || !(expected instanceof Set)) return false;
    return actual.size === expected.size && [...expected].every((member) => actual.has(member));
  }
  // An error, as `objectContaining` meets it in `toThrow`, is read by its properties.
  const readable = (value: object) => isPlain(value) || value instanceof Error;
  if (!readable(actual) || !readable(expected)) return false;
  const left = actual as Record<string, unknown>;
  const right = expected as Record<string, unknown>;
  const defined = (value: Record<string, unknown>) =>
    Object.keys(value).filter((key) => value[key] !== undefined);
  if (!subset && defined(left).length !== defined(right).length) return false;
  return defined(right).every((key) => equals(left[key], right[key], subset));
}

const show = (value: unknown): string => {
  if (isBytes(value)) return `${value.constructor.name}(${value.byteLength})`;
  if (value instanceof Map) return `Map(${value.size})`;
  if (value instanceof Set) return `Set(${value.size})`;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};

class Expectation {
  readonly #actual: unknown;
  readonly #message: string | undefined;
  readonly #negated: boolean;

  constructor(actual: unknown, message: string | undefined, negated: boolean) {
    this.#actual = actual;
    this.#message = message;
    this.#negated = negated;
  }

  get not(): Expectation {
    return new Expectation(this.#actual, this.#message, !this.#negated);
  }

  #check(passed: boolean, what: string): void {
    if (passed !== this.#negated) return;
    const prefix = this.#message ? `${this.#message}: ` : '';
    throw new Error(
      `${prefix}expected ${show(this.#actual)} ${this.#negated ? 'not ' : ''}${what}`,
    );
  }

  toBe(expected: unknown): void {
    this.#check(Object.is(this.#actual, expected), `to be ${show(expected)}`);
  }

  toEqual(expected: unknown): void {
    this.#check(equals(this.#actual, expected, false), `to equal ${show(expected)}`);
  }

  toMatchObject(expected: unknown): void {
    this.#check(equals(this.#actual, expected, true), `to match ${show(expected)}`);
  }

  toBeNull(): void {
    this.#check(this.#actual === null, 'to be null');
  }

  toHaveLength(length: number): void {
    const actual = (this.#actual as { length?: unknown } | null)?.length;
    this.#check(actual === length, `to have length ${length}`);
  }

  toBeGreaterThan(floor: number): void {
    this.#check(typeof this.#actual === 'number' && this.#actual > floor, `to be above ${floor}`);
  }

  toThrow(expected?: unknown): void {
    if (typeof this.#actual !== 'function') throw new Error('toThrow needs a function');
    let thrown: { error: unknown } | null = null;
    try {
      (this.#actual as () => unknown)();
    } catch (error) {
      thrown = { error };
    }
    const matched =
      thrown !== null && (expected === undefined || equals(thrown.error, expected, false));
    this.#check(matched, expected === undefined ? 'to throw' : `to throw ${show(expected)}`);
  }
}

export const expect = Object.assign(
  (actual: unknown, message?: string) => new Expectation(actual, message, false),
  {
    objectContaining: (expected: Record<string, unknown>): Containing => ({
      [CONTAINING]: expected,
    }),
  },
);
