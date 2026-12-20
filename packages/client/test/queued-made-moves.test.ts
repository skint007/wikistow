import { describe, expect, it } from 'vite-plus/test';
import { queueOperations, SpaceId } from '../src/index.ts';

// A folder or page made offline whose request may have landed waits for a
// move in a move entry (`OfflineQueue.move`): the tree shows it where that
// puts it, as what is made in it goes there too (#1292).
type Tree = Parameters<typeof queueOperations.withQueued>[0];
type Entry = queueOperations.QueueEntry;

const spaceId = SpaceId.parse('space');
const tree = {
  space: null,
  shares: [],
  folders: [{ id: 'there', parentId: null, permissionVersion: 1, position: null, metadata: null }],
  pages: [],
  agentActivity: null,
} as unknown as Tree;
const made = {
  kind: 'folder',
  id: 'made',
  spaceId,
  parentId: null,
  metadata: { format: { major: 1, minor: 0 }, name: 'Made', extensions: {} },
  head: 'm1',
  tried: true,
  failure: null,
  at: 1,
} as unknown as Entry;
const page = {
  kind: 'page',
  id: 'page',
  spaceId,
  newPage: { parentId: null, revisionId: 'r1' },
  basedOn: null,
  region: null,
  payload: { title: 'Page', markdown: '', extensions: {}, attachments: [] },
  version: 1,
  sending: {
    revisionId: 'r1',
    version: 1,
    payload: { title: 'Page', markdown: '', extensions: {}, attachments: [] },
    partial: false,
  },
  picks: {},
  failure: null,
  at: 2,
} as unknown as Entry;
const move = (id: string, failure: Entry['failure'] = null, at = 3) =>
  ({
    kind: 'move',
    id,
    node: id === 'page' ? 'page' : 'folder',
    spaceId,
    name: id,
    parentId: 'there',
    failure,
    at,
  }) as unknown as Entry;

const parentOf = (shown: Tree, id: string) =>
  [...shown.folders, ...shown.pages].find((node) => node.id === id)?.parentId;

describe('withQueued and a move of what was made offline', () => {
  it('shows a folder or page made offline where its move waiting puts it', () => {
    const shown = queueOperations.withQueued(tree, spaceId, [
      made,
      page,
      move('made'),
      move('page', null, 4),
    ]);
    expect(parentOf(shown, 'made')).toBe('there');
    expect(parentOf(shown, 'page')).toBe('there');
  });

  it('shows one whose move stopped where it is made', () => {
    const shown = queueOperations.withQueued(tree, spaceId, [made, move('made', { kind: 'gone' })]);
    expect(parentOf(shown, 'made')).toBeNull();
  });

  it('shows one moved to the top there', () => {
    const inThere = { ...made, parentId: 'there' } as Entry;
    const top = { ...move('made'), parentId: null } as Entry;
    expect(parentOf(queueOperations.withQueued(tree, spaceId, [inThere, top]), 'made')).toBeNull();
  });

  it('leaves out what changes put in a loop, as one sent before the tree loads again', () => {
    // `there` moved into `made`, which is made in `there`.
    const inThere = { ...made, parentId: 'there' } as Entry;
    const loop = { ...move('there'), parentId: 'made' } as Entry;
    const shown = queueOperations.withQueued(tree, spaceId, [inThere, loop]);
    expect(shown.folders.map((folder) => folder.id)).toEqual([]);
  });

  it('names one the server lists, made offline and renamed since, as its entry does', () => {
    const listed = {
      ...tree,
      folders: [
        ...tree.folders,
        {
          id: 'made',
          parentId: null,
          permissionVersion: 1,
          position: null,
          metadata: {
            head: 'm0',
            opened: { kind: 'current', metadata: { name: 'Old' } },
            region: { kind: 'owner' },
          },
        },
      ],
    } as unknown as Tree;
    const shown = queueOperations.withQueued(listed, spaceId, [made]);
    const metadata = shown.folders.find((folder) => folder.id === 'made')?.metadata;
    expect(metadata?.opened.kind === 'current' && metadata.opened.metadata.name).toBe('Made');
  });
});
