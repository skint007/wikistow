import { describe, expect, it } from 'vite-plus/test';
import {
  firstRoutes,
  isListed,
  LastPlaces,
  MOST_KEPT,
  placeNow,
  type PlaceList,
} from '../src/current-place.ts';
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

const loaded = (rows: PlaceRow[]): PlaceList => ({ rows, loading: false, failed: false });
const loading: PlaceList = { rows: undefined, loading: true, failed: false };
const failed: PlaceList = { rows: undefined, loading: false, failed: true };

describe('placeNow', () => {
  it('finds a space, or a folder shared, in either list', () => {
    expect(placeNow(at('kitchen'), loaded(spaces), loaded(shared))).toMatchObject({
      key: 'space:kitchen',
    });
    expect(placeNow(at('garden', 'f-veg'), loaded(spaces), loaded(shared))).toMatchObject({
      key: 'share:a',
    });
  });

  it('finds it without waiting for the other list', () => {
    expect(placeNow(at('kitchen'), loaded(spaces), loading)).toMatchObject({
      key: 'space:kitchen',
    });
    expect(placeNow(at('club'), failed, loaded(shared))).toMatchObject({ key: 'share:b' });
  });

  it('is missing once both lists have loaded without it', () => {
    expect(placeNow(at('deleted'), loaded(spaces), loaded(shared))).toBe('missing');
    // The same space at its top is another place than a folder of it.
    expect(placeNow(at('garden'), loaded(spaces), loaded(shared))).toBe('missing');
    expect(placeNow(at('kitchen'), loaded([]), loaded([]))).toBe('missing');
  });

  it('is not missing while a list loads, or where one failed', () => {
    expect(placeNow(at('garden', 'f-veg'), loaded(spaces), loading)).toBe('loading');
    expect(placeNow(at('garden', 'f-veg'), loaded(spaces), failed)).toBe('failed');
    // Loaded before, as when a space was just made, and loading or failing to load again.
    const again = { rows: spaces, loading: true, failed: false };
    expect(placeNow(at('new'), again, loaded(shared))).toBe('loading');
    const stale = { rows: spaces, loading: false, failed: true };
    expect(placeNow(at('new'), stale, loaded(shared))).toBe('failed');
  });
});

describe('isListed', () => {
  const library = {
    loadSpaces: async () => [{ id: 'kitchen' }, { id: 'garden' }] as never,
    sharedWithMe: async () =>
      [
        { share: { spaceId: 'garden' }, folderId: 'f-veg' },
        { share: { spaceId: 'club' }, folderId: null },
      ] as never,
  };

  it('finds a space, a folder shared, and a whole space shared', async () => {
    expect(await isListed(at('kitchen'), {}, library)).toBe(true);
    expect(await isListed(at('garden', 'f-veg'), {}, library)).toBe(true);
    expect(await isListed(at('club'), {}, library)).toBe(true);
  });

  it('doesn’t take a space for a folder of it whose share ended', async () => {
    expect(await isListed(at('garden', 'f-old'), {}, library)).toBe(false);
    expect(await isListed(at('deleted'), {}, library)).toBe(false);
  });

  it('says nothing where either list can’t be read', async () => {
    const down = { ...library, sharedWithMe: () => Promise.reject(new Error('down')) };
    await expect(isListed(at('deleted'), {}, down)).rejects.toThrow('down');
  });
});

describe('firstRoutes', () => {
  it('opens the place used last over the list of spaces', () => {
    expect(firstRoutes(at('garden', 'f-veg'))).toEqual([
      { name: 'Places' },
      { name: 'Space', params: { spaceId: 'garden', folderId: 'f-veg' } },
    ]);
  });

  it('opens on the list of spaces with none used', () => {
    expect(firstRoutes(null)).toEqual([{ name: 'Places' }]);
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

  it('forgets a place gone, unless another was used since', () => {
    const file = note();
    const places = new LastPlaces(file);
    places.set('ann', at('kitchen'));
    places.forget('ann', at('garden'));
    expect(places.get('ann')).toEqual({ spaceId: 'kitchen', folderId: null });
    places.forget('ann', at('kitchen'));
    expect(places.get('ann')).toBeNull();
    expect(new LastPlaces(file).get('ann')).toBeNull();
  });

  it('forgets a place anywhere in a space deleted', () => {
    const places = new LastPlaces(note());
    places.set('ann', at('garden', 'f-veg'));
    places.forget('ann', { spaceId: 'kitchen' } as never);
    expect(places.get('ann')).not.toBeNull();
    places.forget('ann', { spaceId: 'garden' } as never);
    expect(places.get('ann')).toBeNull();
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
