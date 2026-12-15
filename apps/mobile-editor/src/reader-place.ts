// Where the person is in the phone reader's page (#1322): kept by the
// reader's own script as they read, and put back after anything changes
// the page under them, the page drawn afresh included. Kept apart from the
// script, with nothing of the document in it, so it runs in Node's tests.

/**
 * A place in the page, each part tried in turn until one is in the page:
 * - `block`, the element being read at the top of the window, by its path
 *   from the body, each step with how far below that element's top the
 *   window's top is: only in a page drawn from the same read (`read`), as
 *   after the space's tree resolved its links, whose blocks are the same;
 * - `near`, the element with an ID nearest above the window's top, and how
 *   far below its top the window's top is;
 * - `heading`, the nearest heading above it, whose ID a page drawn again
 *   from newer text still has where a part's doesn't;
 * - `top`, the window's own offset, for a page that has none of them.
 * A place made from a heading alone (a link's, or the contents') has
 * `near`, and the offset it landed at once there.
 */
export type Place = {
  /** Sent to `near` by a link or the contents, rather than read to: a closed section holding it opens. */
  went?: boolean;
  block?: Block | null;
  near: Anchor | null;
  heading?: Anchor | null;
  top?: number;
};

/** An element by its ID, and how far below its top the window's top is. */
export type Anchor = { id: string; offset: number };

/** The element being read, by its path from the body: each step a child's index, and the offset in it. */
export type Block = { read: string; path: Step[] };
export type Step = { index: number; offset: number };

/** An element of the page with an ID, where it is: its top, from the top of the page. */
export type Marked = { id: string; top: number; heading: boolean };

/**
 * The place at the heading or anchor `id`, as a link or the contents goes
 * to it, from `was`: where the page was before stays behind it, for a page
 * drawn again without that element. `heading` for an element that is one.
 */
export const goneTo = (was: Place | null, id: string, heading: boolean): Place => ({
  went: true,
  near: { id, offset: 0 },
  heading: heading ? { id, offset: 0 } : (was?.heading ?? null),
  ...(was?.top !== undefined && { top: was.top }),
});

/**
 * Where the window is, `y` from the top of the page, among `marked`, the
 * page's elements with an ID in the order the page has them: the last of
 * them whose top is at or above it, and the last such heading; and the
 * element being read there (`block`).
 */
export function placeAt(y: number, marked: readonly Marked[], block: Block | null = null): Place {
  let near: Marked | null = null;
  let heading: Marked | null = null;
  for (const each of marked) {
    // Below the window's top: an element after it is too, as the page
    // flows down, though one placed apart (a float) may not be.
    if (each.top > y + 0.5) continue;
    if (!near || each.top >= near.top) near = each;
    if (each.heading && (!heading || each.top >= heading.top)) heading = each;
  }
  const anchor = (each: Marked | null): Anchor | null =>
    each && { id: each.id, offset: Math.max(0, y - each.top) };
  return { block, near: anchor(near), heading: anchor(heading), top: Math.max(0, y) };
}

/** How a place's parts are found in the page: each top from the top of the page, null for none. */
export type Finder = {
  /** The element `id` names. */
  id: (id: string) => number | null;
  /** The block, where the page is drawn from its read: its top plus its offset, as deep as the path goes. */
  block: (block: Block) => number | null;
};

/**
 * Where the window's top goes for `place`, from the top of the page: at
 * the block being read, where the page has it; else below its element as
 * before; else below its heading; else where it was; null where none of
 * them is in the page now.
 */
export function placeTop(place: Place, find: Finder): number | null {
  if (place.block) {
    const top = find.block(place.block);
    if (top !== null) return top;
  }
  for (const anchor of [place.near, place.heading]) {
    if (!anchor) continue;
    const top = find.id(anchor.id);
    if (top !== null) return top + anchor.offset;
  }
  return place.top ?? null;
}

/**
 * Where the steps of a block's path lead: the deepest one still in the
 * page, its top plus its offset. `at` gives the top of the element at the
 * path's first `depth` steps, null where it isn't.
 */
export function pathTop(
  path: readonly Step[],
  at: (depth: number) => number | null,
): number | null {
  let found: number | null = null;
  for (let depth = 1; depth <= path.length; depth += 1) {
    const top = at(depth);
    if (top === null) break;
    found = top + path[depth - 1]!.offset;
  }
  return found;
}

/** Whether `value` is a place, as the app hands one back to the page. */
export function isPlace(value: unknown): value is Place {
  if (typeof value !== 'object' || value === null) return false;
  const { near, heading, top, block, went } = value as Record<string, unknown>;
  const anchor = (each: unknown) =>
    each === null ||
    each === undefined ||
    (typeof each === 'object' &&
      typeof (each as Anchor).id === 'string' &&
      Number.isFinite((each as Anchor).offset));
  const steps = (each: unknown) =>
    each === null ||
    each === undefined ||
    (typeof each === 'object' &&
      typeof (each as Block).read === 'string' &&
      Array.isArray((each as Block).path) &&
      (each as Block).path.every(
        (step) =>
          typeof step === 'object' &&
          step !== null &&
          Number.isInteger(step.index) &&
          step.index >= 0 &&
          Number.isFinite(step.offset),
      ));
  return (
    (went === undefined || typeof went === 'boolean') &&
    anchor(near) &&
    anchor(heading) &&
    steps(block) &&
    (top === undefined || Number.isFinite(top as number))
  );
}
