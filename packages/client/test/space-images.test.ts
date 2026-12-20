import { describe, expect, it } from 'vite-plus/test';
import type { PageId } from '@wikistow/contracts';
import type { NodeMetadata } from '../src/metadata.ts';
import type { AttachmentRef } from '../src/payload.ts';
import type { LoadedMetadata } from '../src/operations/records.ts';
import type { FolderIcon } from '../src/pictures.ts';
import { distinctImages, SPACE_IMAGES_MOST, treeImages } from '../src/space-images.ts';

const loaded = (name: string, picture: number | null): LoadedMetadata =>
  ({
    head: name,
    opened: {
      kind: 'current',
      metadata: { name, extensions: picture === null ? {} : { picture } },
    },
  }) as unknown as LoadedMetadata;

const unopened = { head: 'x', opened: { kind: 'unreadable' } } as unknown as LoadedMetadata;

// A folder's image, by a number standing in for its bytes.
const folderIconOf = (metadata: NodeMetadata): FolderIcon | null => {
  const picture = (metadata.extensions as { picture?: number }).picture;
  return picture === undefined
    ? null
    : { mediaType: 'image/webp', bytes: new Uint8Array([picture]) };
};

const pageIcon = (mediaType: string) => ({
  ref: { id: `a-${mediaType}`, mediaType } as unknown as AttachmentRef,
  audience: 'draft' as const,
});

describe('the images a space offers again', () => {
  it('lists the space’s, then its folders’, then its pages’ image icons, in the tree’s order', () => {
    const images = treeImages(
      {
        space: { metadata: loaded('Home', 1) },
        folders: [
          { metadata: loaded('Garden', 2) },
          { metadata: loaded('Plain', null) },
          { metadata: unopened },
          { metadata: null },
        ],
        pages: [
          { id: 'p1' as PageId, title: 'Seeds', icon: pageIcon('image/png') },
          { id: 'p2' as PageId, title: 'No icon', icon: null },
          // Not a type an icon may be.
          { id: 'p3' as PageId, title: 'Vector', icon: pageIcon('image/svg+xml') },
        ],
      },
      folderIconOf,
    );
    expect(images.map((image) => [image.kind, image.name])).toEqual([
      ['folder', 'Home'],
      ['folder', 'Garden'],
      ['page', 'Seeds'],
    ]);
  });

  it('offers each image once by its bytes, not the one in use, and passes over those it can’t have', async () => {
    const had: string[] = [];
    const find = (name: string, bytes: number[] | null) => async () => {
      had.push(name);
      return bytes ? { image: name, bytes: new Uint8Array(bytes) } : null;
    };
    const images = await distinctImages(
      [find('a', [1, 2]), find('b', [1, 2]), find('gone', null), find('c', [3]), find('d', [1])],
      new Uint8Array([3]),
    );
    expect(images).toEqual(['a', 'd']);
    expect(had).toEqual(['a', 'b', 'gone', 'c', 'd']);
  });

  it('stops looking at the most it offers, or once it isn’t wanted', async () => {
    let asked = 0;
    const found = Array.from({ length: 20 }, (_, at) => async () => {
      asked += 1;
      return { image: at, bytes: new Uint8Array([at]) };
    });
    expect(await distinctImages(found, null)).toHaveLength(SPACE_IMAGES_MOST);
    expect(asked).toBe(SPACE_IMAGES_MOST);
    asked = 0;
    let wanted = true;
    const stopping = found.map((get, at) => async () => {
      if (at === 2) wanted = false;
      return get();
    });
    expect(await distinctImages(stopping, null, { wanted: () => wanted })).toEqual([0, 1, 2]);
    expect(asked).toBe(3);
  });
});
