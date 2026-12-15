// Where the person is in the phone reader's page (#1322): kept by the
// reader's own script as they read, and put back after anything changes
// the page under them, the page drawn afresh included. Kept apart from the
// script, with nothing of the document in it, so it runs in Node's tests.

/**
 * A place in the page: the element with an ID nearest above the top of the
 * window (`near`), and how far below its top the window's top is; the
 * nearest heading above it too (`heading`), whose ID a page drawn again
 * from newer text still has where a part's doesn't; and the window's own
 * offset (`top`), for a page that has neither. A place made from a heading
 * alone (a link's, or the contents') has only `near`.
 */
export type Place = {
  near: Anchor | null;
  heading?: Anchor | null;
  top?: number;
};

/** An element by its ID, and how far below its top the window's top is. */
export type Anchor = { id: string; offset: number };

/** An element of the page with an ID, where it is: its top, from the top of the page. */
export type Marked = { id: string; top: number; heading: boolean };

/**
 * The place at the heading or anchor `id`, as a link or the contents goes
 * to it, from `was`: where the page was before stays behind it, for a page
 * drawn again without that element. `heading` for an element that is one.
 */
export const goneTo = (was: Place | null, id: string, heading: boolean): Place => ({
  near: { id, offset: 0 },
  heading: heading ? { id, offset: 0 } : (was?.heading ?? null),
  ...(was?.top !== undefined && { top: was.top }),
});

/**
 * Where the window is, `y` from the top of the page, among `marked`, the
 * page's elements with an ID in the order the page has them: the last of
 * them whose top is at or above it, and the last such heading.
 */
export function placeAt(y: number, marked: readonly Marked[]): Place {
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
  return { near: anchor(near), heading: anchor(heading), top: Math.max(0, y) };
}

/**
 * Where the window's top goes for `place`, from the top of the page:
 * below its element as before, else below its heading, else where it was;
 * null where none of them is in the page now. `find` gives the top of the
 * element with an ID, null for none.
 */
export function placeTop(place: Place, find: (id: string) => number | null): number | null {
  for (const anchor of [place.near, place.heading]) {
    if (!anchor) continue;
    const top = find(anchor.id);
    if (top !== null) return top + anchor.offset;
  }
  return place.top ?? null;
}

/** Whether `value` is a place, as the app hands one back to the page. */
export function isPlace(value: unknown): value is Place {
  if (typeof value !== 'object' || value === null) return false;
  const { near, heading, top } = value as Record<string, unknown>;
  const anchor = (each: unknown) =>
    each === null ||
    each === undefined ||
    (typeof each === 'object' &&
      typeof (each as Anchor).id === 'string' &&
      Number.isFinite((each as Anchor).offset));
  return anchor(near) && anchor(heading) && (top === undefined || Number.isFinite(top as number));
}
