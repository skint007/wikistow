import { expect, it } from 'vite-plus/test';
import { FolderId, newId, PageId, SpaceId, type Favourite } from '../src/index.ts';
import { listedNodes, placeBefore, stepBefore } from '../src/listed-nodes.ts';

const SPACE = newId(SpaceId);
const page = (id = newId(PageId), spaceId = SPACE): Favourite => ({ kind: 'page', id, spaceId });

it('lists what the trees have, in order, and tells what is gone from what isn’t known', () => {
  const [open, gone, slow, failed] = [page(), page(), newId(SpaceId), newId(SpaceId)];
  const folder: Favourite = { kind: 'folder', id: newId(FolderId), spaceId: SPACE };
  const tree = { space: 'Home', pages: [{ id: open.id }], folders: [{ id: folder.id }] };
  const entries = [folder, gone, page(undefined, slow), page(undefined, failed), open];
  const trees = new Map([
    [SPACE, { tree, loading: false, sure: true }],
    [slow, { tree: undefined, loading: true, sure: false }],
    [failed, { tree: undefined, loading: false, sure: false }],
  ]);
  const { nodes, missing } = listedNodes(entries, trees);
  expect(nodes.map(({ kind, id }) => [kind, id])).toEqual([
    ['folder', folder.id],
    ['loading', entries[2]!.id],
    ['page', open.id],
  ]);
  expect(missing).toEqual([gone]);
  // A tree being read again may not have what was just made.
  trees.set(SPACE, { tree, loading: false, sure: false });
  expect(listedNodes(entries, trees).missing).toEqual([]);
});

it('places a favourite among all of them, those not shown too', () => {
  const all = [page(), page(), page(), page()];
  const [a, b, c, d] = all.map(({ id }) => id);
  expect(placeBefore(all, d!, a!)).toBe(null);
  expect(placeBefore(all, d!, c!)).toBe(b);
  expect(placeBefore(all, a!, c!)).toBe(b);
  expect(placeBefore(all, a!, null)).toBe(d);
  // With `b` not shown.
  const shown = [all[0]!, all[2]!, all[3]!];
  expect(stepBefore(shown, a!, -1)).toBeUndefined();
  expect(stepBefore(shown, a!, 1)).toBe(d);
  expect(stepBefore(shown, c!, -1)).toBe(a);
  expect(stepBefore(shown, c!, 1)).toBe(null);
  expect(stepBefore(shown, d!, 1)).toBeUndefined();
});
