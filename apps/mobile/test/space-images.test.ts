import { describe, expect, it } from 'vite-plus/test';
import { iconAddress, type FolderIcon } from '@wikistow/client/pictures';
import type { ImagesTree } from '@wikistow/client/space-images';
import { addressBytes, imageSources, spaceImages } from '../src/space-images.ts';

type Metadata = NonNullable<ImagesTree['folders'][number]['metadata']>;
type Page = ImagesTree['pages'][number];

const folder = (name: string, picture: number[] | null) => ({
  metadata: {
    head: name,
    opened: { kind: 'current', metadata: { name, extensions: { picture } } },
  } as unknown as Metadata,
});

const page = (id: string, audience = 'draft'): Page =>
  ({
    id,
    title: id,
    icon: {
      ref: { id: `a-${id}`, blobHash: `h-${id}`, mediaType: 'image/png', size: 3 },
      audience,
    },
  }) as unknown as Page;

/** None of the pages' icons drawn by the tree yet. */
const noneDrawn = () => null;

const folderIconOf = ({
  extensions,
}: {
  extensions: Record<string, unknown>;
}): FolderIcon | null => {
  const picture = extensions['picture'] as number[] | null;
  return picture ? { mediaType: 'image/webp', bytes: new Uint8Array(picture) } : null;
};

describe('the images In this space offers', () => {
  it('offers the space’s and folders’ images once each by their bytes, and not the one in use', async () => {
    const tree: ImagesTree = {
      space: folder('Home', [1, 1]),
      folders: [
        folder('Garden', [2]),
        folder('Plain', null),
        folder('Beds', [1, 1]),
        folder('Shed', [9]),
      ],
      // Not drawn by the tree yet: not offered, and not read for this.
      pages: [page('p1')],
    };
    const current = iconAddress({ mediaType: 'image/png', bytes: new Uint8Array([9]) });
    const images = await spaceImages(tree, folderIconOf, current, noneDrawn);
    expect(images.map((image) => image.name)).toEqual(['Home', 'Garden']);
    expect(images[1]?.icon).toEqual({
      name: 'Icon.webp',
      mediaType: 'image/webp',
      bytes: new Uint8Array([2]),
    });
    expect(addressBytes(images[0]?.address ?? null)).toEqual(new Uint8Array([1, 1]));
  });

  it('names where each image is, so a tap checks it against the tree as it is now', async () => {
    const tree: ImagesTree = { space: null, folders: [folder('Garden', [2])], pages: [] };
    const images = await spaceImages(tree, folderIconOf, null, noneDrawn);
    expect(images.map((image) => image.source)).toEqual(['folder:Garden']);
    // The folder gone from the tree, as when its share is withdrawn.
    expect(imageSources({ ...tree, folders: [] }, folderIconOf).has('folder:Garden')).toBe(false);
  });

  it('offers the pages’ icons the tree drew, after the folders’, and asks for no other', async () => {
    const asked: string[] = [];
    const drawn = new Map([
      ['p1', new Uint8Array([5])],
      // The same bytes as a folder's: offered once.
      ['p3', new Uint8Array([2])],
    ]);
    const tree: ImagesTree = {
      space: null,
      folders: [folder('Garden', [2])],
      pages: [page('p1'), page('p2'), page('p3')],
    };
    const images = await spaceImages(tree, folderIconOf, null, (pageId) => {
      asked.push(pageId);
      const bytes = drawn.get(pageId);
      return bytes ? { mediaType: 'image/png', bytes } : null;
    });
    expect(images.map((image) => image.name)).toEqual(['Garden', 'p1']);
    expect(images[1]?.icon).toEqual({
      name: 'Icon.png',
      mediaType: 'image/png',
      bytes: new Uint8Array([5]),
    });
    expect(asked).toEqual(['p1', 'p2', 'p3']);
    // A tap checks the page and its icon's file and audience against the tree as it is now.
    const source = images[1]!.source;
    expect(imageSources(tree, folderIconOf).has(source)).toBe(true);
    expect(imageSources({ ...tree, pages: [page('p2')] }, folderIconOf).has(source)).toBe(false);
    expect(
      imageSources({ ...tree, pages: [page('p1', 'published')] }, folderIconOf).has(source),
    ).toBe(false);
  });

  it('reads a data: address’s bytes, and nothing else', () => {
    expect(addressBytes('data:image/png;base64,AQID')).toEqual(new Uint8Array([1, 2, 3]));
    expect(addressBytes('file:///x.png')).toBeNull();
    expect(addressBytes(null)).toBeNull();
  });
});
