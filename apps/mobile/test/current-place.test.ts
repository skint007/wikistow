import { describe, expect, it } from 'vite-plus/test';
import { keptPlace, LastPlaces, MOST_KEPT, shownPlace } from '../src/current-place.ts';
import type { PlaceRow } from '../src/pages.ts';

const row = (key: string, spaceId: string, folderId: string | null = null) =>
  ({
    key,
    spaceId,
    folderId,
    name: key,
    badge: 'K',
    image: null,
    symbol: null,
  }) as unknown as PlaceRow;

const spaces = [row('space:home', 'home'), row('space:kitchen', 'kitchen')];
const shared = [row('share:a', 'garden', 'f-veg'), row('share:b', 'club')];
const at = (spaceId: string, folderId: string | null = null) => ({ spaceId, folderId }) as never;

describe('shownPlace', () => {
  it('shows the place used last, a space or a folder shared', () => {
    expect(shownPlace(spaces, shared, at('kitchen'), true)?.key).toBe('space:kitchen');
    expect(shownPlace(spaces, shared, at('garden', 'f-veg'), true)?.key).toBe('share:a');
    // The same space at its top is another place than a folder of it.
    expect(shownPlace(spaces, shared, at('garden'), true)?.key).toBe('space:home');
  });

  it('shows the first space, or the first thing shared, with none used or it gone', () => {
    expect(shownPlace(spaces, shared, null, true)?.key).toBe('space:home');
    expect(shownPlace(spaces, shared, at('deleted'), true)?.key).toBe('space:home');
    expect(shownPlace([], shared, null, true)?.key).toBe('share:a');
    expect(shownPlace(undefined, shared, null, true)?.key).toBe('share:a');
    expect(shownPlace([], [], null, true)).toBeNull();
  });

  it('waits for both lists before showing another place than the one used last', () => {
    expect(shownPlace(spaces, undefined, at('garden', 'f-veg'), false)).toBeUndefined();
    expect(shownPlace(spaces, undefined, null, false)).toBeUndefined();
    // Found already: no need to wait.
    expect(shownPlace(spaces, undefined, at('kitchen'), false)?.key).toBe('space:kitchen');
  });
});

const note = (text: string | null = null) => {
  const held = { text };
  return {
    held,
    read: () => held.text,
    write: (next: string) => {
      held.text = next;
    },
    clear: () => {
      held.text = null;
    },
  };
};

describe('LastPlaces', () => {
  it('keeps each person’s place, read back from the file', () => {
    const file = note();
    const places = new LastPlaces(file);
    places.set('ann', at('kitchen'));
    places.set('bo', at('garden', 'f-veg'));
    const again = new LastPlaces(file);
    expect(again.get('ann')).toEqual({ spaceId: 'kitchen', folderId: null });
    expect(again.get('bo')).toEqual({ spaceId: 'garden', folderId: 'f-veg' });
    expect(again.get('cy')).toBeNull();
  });

  it('reads a file it can’t understand as nothing kept, and drops what isn’t a place', () => {
    expect(new LastPlaces(note('not json')).get('ann')).toBeNull();
    const file = note(
      JSON.stringify({
        ann: { spaceId: 'kitchen', folderId: null },
        bo: { spaceId: 5 },
        cy: { spaceId: 'x', folderId: 7 },
      }),
    );
    const places = new LastPlaces(file);
    expect(places.get('ann')).toEqual({ spaceId: 'kitchen', folderId: null });
    expect(places.get('bo')).toBeNull();
    expect(places.get('cy')).toBeNull();
  });

  it('tells listeners of a change, and only of a change', () => {
    const places = new LastPlaces(note());
    let told = 0;
    const stop = places.subscribe(() => told++);
    places.set('ann', at('kitchen'));
    places.set('ann', at('kitchen'));
    places.set('ann', at('home'));
    stop();
    places.set('ann', at('kitchen'));
    expect(told).toBe(2);
  });

  it('keeps only so many people, the oldest going first', () => {
    const file = note();
    const places = new LastPlaces(file);
    for (let at_ = 0; at_ <= MOST_KEPT; at_++) places.set(`p${at_}`, at('kitchen'));
    const again = new LastPlaces(file);
    expect(again.get('p0')).toBeNull();
    expect(again.get(`p${MOST_KEPT}`)).not.toBeNull();
  });

  it('holds a place it couldn’t write for the session', () => {
    const places = new LastPlaces({
      read: () => null,
      write: () => {
        throw new Error('full');
      },
      clear: () => {},
    });
    places.set('ann', at('kitchen'));
    expect(places.get('ann')).toEqual({ spaceId: 'kitchen', folderId: null });
  });
});

describe('keptPlace', () => {
  it('keeps the place shown while it is listed and nothing else was chosen', () => {
    const before = { remembered: at('garden', 'f-veg'), shown: at('kitchen') };
    // The share failed to load at first, so Kitchen showed; it loads now.
    expect(keptPlace(spaces, shared, at('garden', 'f-veg'), true, before)?.key).toBe(
      'space:kitchen',
    );
  });

  it('shows what was chosen since, and what is listed once the place shown is gone', () => {
    const before = { remembered: at('garden', 'f-veg'), shown: at('kitchen') };
    expect(keptPlace(spaces, shared, at('club'), true, before)?.key).toBe('share:b');
    const gone = { remembered: at('home'), shown: at('deleted') };
    expect(keptPlace(spaces, shared, at('home'), true, gone)?.key).toBe('space:home');
    expect(keptPlace(spaces, shared, at('kitchen'), true, null)?.key).toBe('space:kitchen');
  });

  it('tells no place used last from one', () => {
    const before = { remembered: null, shown: at('kitchen') };
    expect(keptPlace(spaces, shared, null, true, before)?.key).toBe('space:kitchen');
    expect(keptPlace(spaces, shared, at('home'), true, before)?.key).toBe('space:home');
  });
});
