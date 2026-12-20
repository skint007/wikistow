import { queueOperations } from '@wikistow/client';
import type { SpaceId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { goneSince, placeChanges, placesOf, type PlacesTree } from '../src/made-places.ts';

// The New tab's places, from the trees as loaded and a read of the queue
// (#1292): folders made on this phone where the queue has them now.
type Entry = queueOperations.QueueEntry;

const spaceId = 's1' as SpaceId;
const named = (name: string) => ({ format: { major: 1, minor: 0 }, name, extensions: {} });
const loaded = (name: string) => ({
  head: `m-${name}`,
  opened: { kind: 'current', metadata: named(name) },
  region: { kind: 'owner' },
});
const serverFolder = (id: string, parentId: string | null) => ({
  id,
  parentId,
  permissionVersion: 1,
  position: null,
  metadata: loaded(`Folder ${id}`),
});
const trees = (...folders: ReturnType<typeof serverFolder>[]): PlacesTree[] => [
  {
    spaceId,
    tree: {
      space: {
        id: spaceId,
        role: 'owner',
        canPublish: true,
        permissionVersion: 1,
        metadata: loaded('Home'),
      },
      shares: [],
      folders,
      agentActivity: null,
    } as unknown as PlacesTree['tree'],
    served: true,
  },
];

let at = 0;
const folder = (
  id: string,
  parentId: string | null,
  {
    failure = null,
    tried,
    name = `Folder ${id}`,
  }: Partial<{
    failure: Entry['failure'];
    tried: boolean;
    name: string;
  }> = {},
): Entry =>
  ({
    kind: 'folder',
    id,
    spaceId,
    parentId,
    metadata: named(name),
    head: `m-${id}`,
    ...(tried && { tried }),
    failure,
    at: ++at,
  }) as unknown as Entry;
const move = (id: string, parentId: string | null, failure: Entry['failure'] = null): Entry =>
  ({
    kind: 'move',
    id,
    node: 'folder',
    spaceId,
    name: id,
    parentId,
    failure,
    at: ++at,
  }) as unknown as Entry;
const deleted = (id: string): Entry =>
  ({ kind: 'delete', id, node: 'folder', spaceId, name: id, failure: null, at: ++at }) as Entry;

const GONE = { kind: 'gone' } as const;

const shown = (from: PlacesTree[], entries: Entry[], made = true, held = new Set<string>()) =>
  placesOf(queueOperations.withQueued, from, entries, { made, held: () => held }).map(
    (place) => `${place.path.join(' / ')}${place.made ? ' *' : ''}${place.held ? ' (held)' : ''}`,
  );
const rename = (id: string, name: string): Entry =>
  ({
    kind: 'rename',
    id,
    spaceId,
    base: { head: `m-${id}`, metadata: named(`Folder ${id}`), region: { kind: 'owner' } },
    changes: { name },
    sending: null,
    failure: null,
    at: ++at,
  }) as unknown as Entry;

describe('placesOf', () => {
  it('offers folders made here, marked, in what is made here or on the server', () => {
    const entries = [folder('a', null), folder('b', 'a'), folder('c', 's')];
    expect(shown(trees(serverFolder('s', null)), entries)).toEqual([
      'Home',
      'Home / Folder a *',
      'Home / Folder a / Folder b *',
      'Home / Folder s',
      'Home / Folder s / Folder c *',
    ]);
  });

  it('offers none made here for a copy or a share, but follows the other changes', () => {
    const entries = [folder('a', null), folder('b', 's'), move('s', 't')];
    expect(shown(trees(serverFolder('s', null), serverFolder('t', null)), entries, false)).toEqual([
      'Home',
      'Home / Folder t',
      'Home / Folder t / Folder s',
    ]);
  });

  it('names and places one by its entry as the read has it: renamed or moved since', () => {
    const from = trees(serverFolder('s', null));
    expect(shown(from, [folder('a', null, { name: 'Renamed' })])).toEqual([
      'Home',
      'Home / Folder s',
      'Home / Renamed *',
    ]);
    expect(shown(from, [folder('a', 's', { name: 'Renamed' })])).toEqual([
      'Home',
      'Home / Folder s',
      'Home / Folder s / Renamed *',
    ]);
  });

  it('places one whose request may have landed where its move waiting puts it', () => {
    const from = trees(serverFolder('s', null));
    const made = folder('a', null, { tried: true });
    expect(shown(from, [made, folder('b', 'a'), move('a', 's')])).toEqual([
      'Home',
      'Home / Folder s',
      'Home / Folder s / Folder a *',
      'Home / Folder s / Folder a / Folder b *',
    ]);
    // A move that stopped, or one back where it is made: where its entry has it.
    expect(shown(from, [made, move('a', 's', GONE)])).toEqual([
      'Home',
      'Home / Folder a *',
      'Home / Folder s',
    ]);
    expect(shown(from, [made, move('a', null)])).toEqual([
      'Home',
      'Home / Folder a *',
      'Home / Folder s',
    ]);
  });

  it('leaves out one whose creation stopped, and all in it, made here or moved there', () => {
    const entries = [folder('a', null, { failure: GONE }), folder('b', 'a'), move('s', 'b')];
    expect(shown(trees(serverFolder('s', null), serverFolder('t', 's')), entries)).toEqual([
      'Home',
    ]);
  });

  it('leaves out one deleted here, and one discarded, as its entry is gone', () => {
    const from = trees();
    expect(shown(from, [folder('a', null, { tried: true }), deleted('a')])).toEqual(['Home']);
    expect(shown(from, [])).toEqual(['Home']);
  });

  it('marks nothing the server lists already, as one renamed while it went', () => {
    // Its answer lost, then renamed: the name it is sent with, unmarked.
    const entries = [folder('s', null, { tried: true, name: 'Renamed' })];
    expect(shown(trees(serverFolder('s', null)), entries)).toEqual(['Home', 'Home / Renamed']);
  });

  it('places one whose request may have landed at the top, moved there', () => {
    const entries = [folder('a', 's', { tried: true }), move('a', null)];
    expect(shown(trees(serverFolder('s', null)), entries)).toEqual([
      'Home',
      'Home / Folder a *',
      'Home / Folder s',
    ]);
  });

  it('leaves out what changes sent since the trees loaded put in a loop', () => {
    // B was in A; B moved to the top, M made in B, A moved into M. Once B's
    // move is sent, the trees not loaded since still have B in A.
    const from = trees(serverFolder('a', null), serverFolder('b', 'a'));
    expect(shown(from, [folder('m', 'b'), move('a', 'm')])).toEqual(['Home']);
  });

  it('leaves out what is in a folder the server lists whose own entry stopped', () => {
    const entries = [folder('s', null, { failure: GONE, name: 'Renamed' }), folder('m', 's')];
    expect(shown(trees(serverFolder('s', null), serverFolder('t', null)), entries)).toEqual([
      'Home',
      'Home / Folder t',
    ]);
  });

  it('marks as held what is in a folder whose change went since the trees loaded', () => {
    // A renamed here, and sent: the trees still have its old name.
    const from = trees(serverFolder('a', null), serverFolder('t', null));
    expect(shown(from, [folder('m', 'a')], true, new Set(['a']))).toEqual([
      'Home',
      'Home / Folder a (held)',
      'Home / Folder a / Folder m * (held)',
      'Home / Folder t',
    ]);
  });

  it('holds back one moved into a folder the trees don’t have yet, and all in it', () => {
    // S moved into B, made here and sent since: the trees not loaded again lack B.
    const from = trees(serverFolder('s', null));
    expect(shown(from, [move('s', 'b'), folder('m', 's')])).toEqual([
      'Home',
      'Home / Folder s (held)',
      'Home / Folder s / Folder m * (held)',
    ]);
  });

  it('offers one made in a space whose tree is the space alone', () => {
    expect(shown(trees(), [folder('a', null)])).toEqual(['Home', 'Home / Folder a *']);
  });
});

describe('goneSince', () => {
  it('names the folders whose place change is gone from the newest read', () => {
    const before = placeChanges([rename('a', 'New'), folder('m', 'a'), move('b', null)]);
    const now = placeChanges([folder('m', 'a'), rename('b', 'Other')]);
    expect([...goneSince([before], now)].toSorted()).toEqual(['a', 'b']);
  });

  it('counts each kind apart, and nothing for the rest of the queue', () => {
    const page = { kind: 'page', id: 'p', spaceId, newPage: null } as unknown as Entry;
    expect([...placeChanges([page, deleted('d')])]).toEqual(['delete:d']);
    expect(goneSince([placeChanges([page])], new Set()).size).toBe(0);
  });
});
