// ES2023's array methods that return a changed copy, which the client
// library uses (the tree's order, `inTreeOrder`) and Hermes lacks. Each is
// added only where missing, and not enumerable, as the engine's own are. A
// typed array's `slice` is a typed array, so its copies keep their type;
// typed arrays have no `toSpliced`. Unlike the engine's, a copy of a sparse
// array keeps its holes, which no caller makes.
type Listing = { slice(): unknown[]; length: number };

function define(
  target: object,
  name: string,
  method: (this: Listing, ...args: never[]) => unknown,
) {
  if (!(name in target)) {
    Object.defineProperty(target, name, { value: method, writable: true, configurable: true });
  }
}

/** A relative index as the spec reads one (`ToIntegerOrInfinity`): NaN is 0, fractions go toward 0. */
const integer = (value: unknown) => Math.trunc(Number(value)) || 0;

/** Adds the methods to `arrays` and `typedArrays` (prototypes) where they lack them. */
export function addArrayCopies(
  arrays: object = Array.prototype,
  typedArrays: object = Object.getPrototypeOf(Int8Array.prototype) as object,
) {
  for (const prototype of [arrays, typedArrays]) {
    define(prototype, 'toSorted', function (compare?: (a: unknown, b: unknown) => number) {
      if (compare !== undefined && typeof compare !== 'function') {
        throw new TypeError('The comparison function must be a function or undefined');
      }
      return this.slice().sort(compare);
    });
    define(prototype, 'toReversed', function () {
      return this.slice().reverse();
    });
    define(prototype, 'with', function (index: unknown, value: unknown) {
      const relative = integer(index);
      const at = relative < 0 ? this.length + relative : relative;
      if (at < 0 || at >= this.length) throw new RangeError('Invalid index');
      const copy = this.slice();
      copy[at] = value;
      return copy;
    });
  }
  define(arrays, 'toSpliced', function (...args: unknown[]) {
    const copy = this.slice();
    if (args.length === 0) return copy;
    const [start, count, ...items] = args;
    // One argument removes to the end, as `splice` does; a count given as
    // undefined removes nothing.
    if (args.length === 1) copy.splice(integer(start));
    else copy.splice(integer(start), integer(count), ...items);
    return copy;
  });
}
