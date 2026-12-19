import { describe, expect, it } from 'vite-plus/test';
import { ICON_NAMESPACE, SYMBOL_NAMESPACE, type NodeMetadata } from '@wikistow/client';
import type { SpaceId } from '@wikistow/contracts';
import {
  confirmsDelete,
  edited,
  editsAt,
  lookChanges,
  lookOf,
  shownLook,
  moved,
  orderOffers,
  personalFirst,
  spaceOffers,
  whoLoses,
} from '../src/spaces.ts';

const metadata = (fields: Partial<NodeMetadata> = {}): NodeMetadata => ({
  format: { major: 1, minor: 0 },
  name: 'Garden',
  extensions: {},
  ...fields,
});

describe('a space’s place in the list', () => {
  it('offers Move up and Move down as the rail does, never above the home space', () => {
    const actions = (index: number, homeFirst: boolean | null = true) =>
      orderOffers({ index, count: 4, homeFirst, offline: false }).map((o) => o.action);
    expect(actions(0)).toEqual([]);
    expect(actions(1)).toEqual(['moveDown']);
    expect(actions(2)).toEqual(['moveUp', 'moveDown']);
    expect(actions(3)).toEqual(['moveUp']);
    // With no home space first, the first space moves too.
    expect(actions(0, false)).toEqual(['moveDown']);
    expect(actions(1, false)).toEqual(['moveUp', 'moveDown']);
    // Not known yet: the first place stays as it is.
    expect(actions(0, null)).toEqual([]);
    expect(actions(1, null)).toEqual(['moveDown']);
  });

  it('holds them offline, as they need the server', () => {
    expect(orderOffers({ index: 2, count: 3, homeFirst: true, offline: true })).toEqual([
      { action: 'moveUp', held: 'needsConnection' },
    ]);
  });

  it('moves a space to sit before the one at its new place', () => {
    expect(moved(['h', 'a', 'b', 'c'], 2, 1)).toEqual(['h', 'b', 'a', 'c']);
    expect(moved(['h', 'a', 'b', 'c'], 1, 3)).toEqual(['h', 'b', 'a', 'c']);
    expect(moved(['h', 'a', 'b', 'c'], 2, 4)).toEqual(['h', 'a', 'c', 'b']);
  });
});

describe('the space’s own actions', () => {
  const offers = (fields: Partial<Parameters<typeof spaceOffers>[0]> = {}) =>
    spaceOffers({
      owner: true,
      named: true,
      homeId: 'home' as SpaceId,
      spaceId: 's1' as SpaceId,
      offline: false,
      ...fields,
    }).map((o) => o.action);

  it('offers Name and look…, the space’s moves and Delete space… to an owner who has confirmed who added them', () => {
    expect(offers()).toEqual(['look', 'moveInto', 'copyInto', 'delete']);
    expect(offers({ owner: false })).toEqual([]);
  });

  it('never deletes the home space, nor any until the home space is known', () => {
    expect(offers({ homeId: 's1' as SpaceId })).toEqual(['look', 'moveInto', 'copyInto']);
    expect(offers({ homeId: undefined })).toEqual(['look', 'moveInto', 'copyInto']);
    expect(offers({ homeId: null })).toEqual(['look', 'moveInto', 'copyInto', 'delete']);
  });

  it('offers no Name and look…, nor the space’s moves, where the name doesn’t open', () => {
    expect(offers({ named: false })).toEqual(['delete']);
  });

  it('holds them all offline', () => {
    expect(
      spaceOffers({
        owner: true,
        named: true,
        homeId: null,
        spaceId: 's1' as SpaceId,
        offline: true,
      }).every((o) => o.held === 'needsConnection'),
    ).toBe(true);
  });
});

describe('Name and look…', () => {
  const symbol = { [SYMBOL_NAMESPACE]: { format: 1, name: 'leaf' } };
  const image = { [ICON_NAMESPACE]: { format: 1, mediaType: 'image/png', data: 'AAAA' } };

  it('starts from the space as it is: its emoji, icon and image', () => {
    expect(lookOf(metadata({ emoji: '🌱', extensions: { ...symbol, ...image } }))).toEqual({
      name: 'Garden',
      emoji: '🌱',
      symbol: 'leaf',
      image: true,
    });
    expect(lookOf(metadata())).toEqual({ name: 'Garden', emoji: null, symbol: null, image: false });
  });

  it('saves only what changed', () => {
    const current = metadata({ emoji: '🌱' });
    expect(lookChanges(current, {})).toBeNull();
    expect(lookChanges(current, { name: 'Garden', emoji: '🌱' })).toBeNull();
    expect(lookChanges(current, { name: '  Plot ' })).toEqual({ name: 'Plot' });
    expect(lookChanges(current, { emoji: '🌻' })).toEqual({ emoji: '🌻' });
    expect(lookChanges(current, { emoji: null })).toEqual({ emoji: null });
  });

  it('saves nothing for an empty name', () => {
    expect(lookChanges(metadata(), { name: '   ', emoji: '🌻' })).toBeNull();
  });

  it('writes an icon chosen, and drops the icon or image where they go', () => {
    const current = metadata({
      emoji: '🌱',
      extensions: { ...symbol, ...image, other: { kept: true } },
    });
    expect(lookChanges(current, { name: 'Plot' })).toEqual({ name: 'Plot' });
    expect(lookChanges(current, { symbol: 'sprout', image: false })).toEqual({
      extensions: {
        [SYMBOL_NAMESPACE]: { format: 1, name: 'sprout' },
        [ICON_NAMESPACE]: null,
      },
    });
    // An emoji chosen, even the same one, shows in place of the icon and image.
    expect(lookChanges(current, { emoji: '🌱', symbol: null, image: false })).toEqual({
      extensions: { [SYMBOL_NAMESPACE]: null, [ICON_NAMESPACE]: null },
    });
    expect(lookChanges(current, { emoji: null, symbol: null, image: false })).toEqual({
      emoji: null,
      extensions: { [SYMBOL_NAMESPACE]: null, [ICON_NAMESPACE]: null },
    });
  });

  it('keeps what another owner changed while the form was open', () => {
    const opened = metadata({ emoji: '🌱' });
    // Renamed here, then another owner chose an icon and an image.
    const edits = edited(opened, null, { ...shownLook(opened, null), name: 'Plot' }, 'm1');
    expect(edits).toEqual({ name: 'Plot' });
    const now = metadata({ emoji: '🌱', extensions: { ...symbol, ...image } });
    expect(editsAt(edits, 'm2')).toEqual({ edits, dropped: false });
    expect(shownLook(now, edits)).toEqual({
      name: 'Plot',
      emoji: '🌱',
      symbol: 'leaf',
      image: true,
    });
    expect(lookChanges(now, edits)).toEqual({ name: 'Plot' });
    // An emoji chosen afterwards drops what shows now.
    const more = edited(
      now,
      edits,
      { ...shownLook(now, edits), emoji: '🌻', symbol: null, image: false },
      'm2',
    );
    expect(more.head).toBe('m2');
    expect(lookChanges(now, more)).toEqual({
      name: 'Plot',
      emoji: '🌻',
      extensions: { [SYMBOL_NAMESPACE]: null, [ICON_NAMESPACE]: null },
    });
  });

  it('drops a picture chosen on a version another owner changed since, keeping the name', () => {
    const opened = metadata({ extensions: image });
    const edits = edited(
      opened,
      null,
      { ...shownLook(opened, null), name: 'Plot', symbol: 'sprout', image: false },
      'm1',
    );
    expect(edits.head).toBe('m1');
    expect(editsAt(edits, 'm1')).toEqual({ edits, dropped: false });
    expect(editsAt(edits, 'm2')).toEqual({ edits: { name: 'Plot' }, dropped: true });
    const pictureOnly = edited(opened, null, { ...shownLook(opened, null), emoji: '🌻' }, 'm1');
    expect(editsAt(pictureOnly, 'm2')).toEqual({ edits: null, dropped: true });
    // A picture changed again keeps the version it was first chosen on.
    expect(
      edited(opened, pictureOnly, { ...shownLook(opened, pictureOnly), emoji: '🌼' }, 'm3').head,
    ).toBe('m1');
  });
});

describe('Delete space…', () => {
  it('is confirmed by the space’s name, or the word where the name doesn’t open', () => {
    expect(confirmsDelete(' Garden ', 'Garden', 'delete')).toBe(true);
    expect(confirmsDelete('garden', 'Garden', 'delete')).toBe(false);
    expect(confirmsDelete('delete', null, 'delete')).toBe(true);
    expect(confirmsDelete('delete', 'Garden', 'delete')).toBe(false);
  });

  it('lists who loses access as the web does, each once', () => {
    const person = (id: string) => ({ identity: { id } });
    const lost = whoLoses({
      self: 'me',
      owners: ['me', 'co'],
      shares: [
        {
          members: [{ identityId: 'ann' }, { identityId: 'co' }, { identityId: 'me' }],
          agents: [],
        },
        { members: [{ identityId: 'ann' }], agents: [{ personId: 'me' }] },
      ],
      groups: [
        { groupId: 'g1', shares: [{}], members: [person('bob'), person('ann')] },
        // No folders, or only agents: not listed.
        { groupId: 'g2', shares: [], members: [person('cat')] },
        { groupId: 'g3', shares: [{}], members: [person(`agent-${'a'.repeat(42)}A`)] },
      ] as unknown as Parameters<typeof whoLoses>[0]['groups'],
    });
    expect(lost.coOwners).toEqual(['co']);
    expect(lost.groups.map((g) => g.groupId)).toEqual(['g1']);
    expect(lost.members).toEqual(['ann', 'bob']);
    expect(lost.agents).toBe(false);
    expect(lost.shared).toBe(true);
  });

  it('counts other people’s agents, and says nobody loses access in a space of one’s own', () => {
    const alone = whoLoses({ self: 'me', owners: ['me'], shares: [], groups: [] });
    expect(alone.shared).toBe(false);
    const agents = whoLoses({
      self: 'me',
      owners: ['me'],
      shares: [{ members: [], agents: [{ personId: 'ann' }] }],
      groups: [],
    });
    expect(agents.agents).toBe(true);
  });
});

describe('Personal on first open', () => {
  const server = () => {
    const spaces: string[] = [];
    let made = 0;
    return {
      spaces,
      made: () => made,
      deps: (told: string[] = []) => ({
        load: async () => [...spaces],
        make: async () => {
          made += 1;
          spaces.push(`personal-${made}`);
          return `personal-${made}` as SpaceId;
        },
        made: (spaceId: SpaceId) => void told.push(spaceId),
      }),
    };
  };

  it('makes Personal once for loads at once, and lists it', async () => {
    const at = server();
    const session = {};
    const told: string[] = [];
    const [a, b] = await Promise.all([
      personalFirst(session, at.deps(told)),
      personalFirst(session, at.deps(told)),
    ]);
    expect(at.made()).toBe(1);
    expect(a).toEqual(['personal-1']);
    expect(b).toEqual(['personal-1']);
    expect(told).toEqual(['personal-1']);
  });

  it('makes nothing where there is a space', async () => {
    const at = server();
    at.spaces.push('garden');
    expect(await personalFirst({}, at.deps())).toEqual(['garden']);
    expect(at.made()).toBe(0);
  });

  it('asks afresh after a load: left with no space, Personal is made again', async () => {
    const at = server();
    const session = {};
    await personalFirst(session, at.deps());
    at.spaces.splice(0);
    expect(await personalFirst(session, at.deps())).toEqual(['personal-2']);
    expect(at.made()).toBe(2);
  });

  it('tries again on the next load after a failure', async () => {
    const at = server();
    const session = {};
    const failing = { ...at.deps(), make: () => Promise.reject(new Error('offline')) };
    await expect(personalFirst(session, failing)).rejects.toThrow('offline');
    expect(await personalFirst(session, at.deps())).toEqual(['personal-1']);
  });
});
