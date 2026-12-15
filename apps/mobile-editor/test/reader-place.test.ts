import { describe, expect, it } from 'vite-plus/test';
import {
  goneTo,
  isPlace,
  pathTop,
  placeAt,
  placeTop,
  type Block,
  type Marked,
} from '../src/reader-place';

// A page: its title, a heading, a part (a query table, say) and another heading.
const page: Marked[] = [
  { id: 'intro', top: 0, heading: true },
  { id: 'heading-plan', top: 400, heading: true },
  { id: 'wl1-part-0', top: 600, heading: false },
  { id: 'heading-dates', top: 1200, heading: true },
];

/** `marked`, as `placeTop` finds it: the top of the element with an ID, and no block. */
const finder = (
  marked: readonly Marked[],
  block: (block: Block) => number | null = () => null,
) => ({
  id: (id: string) => marked.find((each) => each.id === id)?.top ?? null,
  block,
});

describe('placeAt', () => {
  it('names the element nearest above the window, and the heading above it', () => {
    expect(placeAt(700, page)).toEqual({
      near: { id: 'wl1-part-0', offset: 100 },
      heading: { id: 'heading-plan', offset: 300 },
      block: null,
      top: 700,
    });
  });

  it('names an element whose top is the window’s', () => {
    expect(placeAt(1200, page).near).toEqual({ id: 'heading-dates', offset: 0 });
  });

  it('names nothing above the first element', () => {
    expect(placeAt(10, [{ id: 'a', top: 50, heading: true }])).toEqual({
      near: null,
      heading: null,
      block: null,
      top: 10,
    });
  });
});

describe('placeTop', () => {
  it('keeps the person below the same element as what is above it grows', () => {
    const place = placeAt(700, page);
    // A diagram above it drew: everything from the part on moved down 300.
    const drawn = page.map((each) => (each.top >= 600 ? { ...each, top: each.top + 300 } : each));
    expect(placeTop(place, finder(drawn))).toBe(1000);
  });

  it('falls back to the heading in a page drawn again from newer text, whose parts are new', () => {
    const place = placeAt(700, page);
    const redrawn: Marked[] = [
      { id: 'intro', top: 0, heading: true },
      { id: 'heading-plan', top: 450, heading: true },
      { id: 'wl2-part-0', top: 650, heading: false },
    ];
    expect(placeTop(place, finder(redrawn))).toBe(750);
  });

  it('falls back to where the window was, then to nothing', () => {
    expect(placeTop({ near: { id: 'gone', offset: 0 }, top: 320 }, finder(page))).toBe(320);
    expect(placeTop({ near: { id: 'gone', offset: 0 } }, finder(page))).toBeNull();
  });
});

describe('the block being read', () => {
  // The paragraph after a query table, read 40 px into it.
  const block: Block = {
    read: 'wl1',
    path: [
      { index: 3, offset: 1240 },
      { index: 2, offset: 40 },
    ],
  };

  it('keeps the paragraph being read, not the part above it, as the part fills in', () => {
    const place = placeAt(1240, page, block);
    // The table filled in: the paragraph is now at 2000, the part's top where it was.
    const top = placeTop(
      place,
      finder(page, ({ path }) => pathTop(path, (depth) => [0, 1960][depth - 1] ?? null)),
    );
    expect(top).toBe(2000);
  });

  it('goes as deep as the path still goes', () => {
    expect(pathTop(block.path, (depth) => (depth === 1 ? 0 : null))).toBe(1240);
    expect(pathTop(block.path, () => null)).toBeNull();
  });

  it('falls back to the elements with IDs in a page drawn from another read', () => {
    const place = placeAt(1240, page, block);
    expect(placeTop(place, finder(page))).toBe(1240);
  });
});

describe('goneTo', () => {
  it('goes to a heading, keeping where the page was behind it', () => {
    const was = placeAt(700, page);
    expect(goneTo(was, 'heading-dates', true)).toEqual({
      went: true,
      near: { id: 'heading-dates', offset: 0 },
      heading: { id: 'heading-dates', offset: 0 },
      top: 700,
    });
    // An anchor that isn't a heading keeps the heading the page was at.
    expect(goneTo(was, 'fn-1', false).heading).toEqual(was.heading);
    // In a page drawn again without the anchor, the place is where it was.
    expect(placeTop(goneTo(was, 'fn-1', false), finder(page))).toBe(700);
  });
});

describe('isPlace', () => {
  it('takes back only what the script makes', () => {
    expect(isPlace(placeAt(700, page))).toBe(true);
    expect(isPlace({ near: { id: 'heading-dates', offset: 0 } })).toBe(true);
    expect(isPlace(null)).toBe(false);
    expect(isPlace({ near: { id: 3, offset: 0 } })).toBe(false);
    expect(isPlace({ near: { id: 'a', offset: Number.NaN } })).toBe(false);
    expect(isPlace({ near: null, top: 'far' })).toBe(false);
    expect(isPlace({ near: null, block: { read: 'wl1', path: [{ index: 0, offset: 2 }] } })).toBe(
      true,
    );
    expect(isPlace({ near: null, block: { read: 'wl1', path: [{ index: -1, offset: 2 }] } })).toBe(
      false,
    );
  });
});
