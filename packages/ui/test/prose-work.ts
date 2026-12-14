import { Fragment, Mark, Node, ResolvedPos, Slice, type Schema } from '@milkdown/kit/prose/model';
import { Mapping, StepMap, Transform } from '@milkdown/kit/prose/transform';

// Work counted, not timed (#1187): a test of how long something takes
// fails whenever a shared CI runner is busy, while a count of what it did
// is the same on any machine.

/** What `run` did: its calls into ProseMirror's documents, positions, marks and transforms, and the steps among them. */
export type ProseWork = { calls: number; steps: number };

/**
 * What `run` gives back, and the calls it made into ProseMirror: each
 * method and getter of its nodes (text nodes too, of `schema`), fragments,
 * slices, marks, resolved positions, transforms and mappings, and the
 * steps it took. A walk over a document calls into it at each node, so
 * the calls grow as the work does, whatever the machine.
 */
export function proseWork<T>(schema: Schema, run: () => T): { value: T } & ProseWork {
  const work: ProseWork = { calls: 0, steps: 0 };
  const text = Object.getPrototypeOf(schema.text('x')) as object;
  const kept: [object, string, PropertyDescriptor][] = [];
  const count = (target: object) => {
    for (const name of Object.getOwnPropertyNames(target)) {
      if (name === 'constructor' || name === 'prototype') continue;
      const was = Object.getOwnPropertyDescriptor(target, name);
      if (!was?.configurable) continue;
      const value: unknown = was.value;
      const step = target === Transform.prototype && name === 'step';
      if (typeof value === 'function') {
        const method = value as (...args: unknown[]) => unknown;
        kept.push([target, name, was]);
        Object.defineProperty(target, name, {
          ...was,
          value: function (this: unknown, ...args: unknown[]) {
            work.calls++;
            if (step) work.steps++;
            return method.apply(this, args);
          },
        });
      } else if (typeof was.get === 'function') {
        kept.push([target, name, was]);
        Object.defineProperty(target, name, {
          ...was,
          get(this: unknown) {
            work.calls++;
            return was.get?.call(this);
          },
        });
      }
    }
  };
  const classes = [Node, Fragment, Slice, Mark, ResolvedPos, Transform, Mapping, StepMap];
  for (const type of classes) count(type.prototype);
  count(text);
  // And their static ones, as `Fragment.fromArray` and `Mark.sameSet`.
  for (const type of [Fragment, Mark, Slice]) count(type);
  try {
    return { value: run(), ...work };
  } finally {
    for (const [target, name, was] of kept.toReversed()) Object.defineProperty(target, name, was);
  }
}
