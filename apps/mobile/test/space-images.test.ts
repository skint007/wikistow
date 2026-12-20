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

const page = (id: string): Page =>
  ({
    id,
    title: id,
    icon: { ref: { id: `a-${id}`, mediaType: 'image/png', size: 3 }, audience: 'draft' },
  }) as unknown as Page;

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
      // The tree doesn't draw page icons on the phone: none is offered.
      pages: [page('p1')],
    };
    const current = iconAddress({ mediaType: 'image/png', bytes: new Uint8Array([9]) });
    const images = await spaceImages(tree, folderIconOf, current);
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
    const images = await spaceImages(tree, folderIconOf, null);
    expect(images.map((image) => image.source)).toEqual(['folder:Garden']);
    // The folder gone from the tree, as when its share is withdrawn.
    expect(imageSources({ ...tree, folders: [] }, folderIconOf).has('folder:Garden')).toBe(false);
  });

  it('reads a data: address’s bytes, and nothing else', () => {
    expect(addressBytes('data:image/png;base64,AQID')).toEqual(new Uint8Array([1, 2, 3]));
    expect(addressBytes('file:///x.png')).toBeNull();
    expect(addressBytes(null)).toBeNull();
  });
});
