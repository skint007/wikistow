// The images already in a space, offered again in the picker's Image tab
// (#1412), as the web's `useSpaceImages` offers them: the space's and its
// folders' own, from their metadata in the space's tree, each image once by
// its bytes, up to 12, and not the one in use (`@wikistow/client/space-images`).
// The web also offers the pages' image icons its sidebar decrypted already.
// The phone's tree doesn't draw page icons, and reading them for this kept
// failing review on access, so the phone offers only what its tree itself
// draws. Picking one copies its bytes, as if its file had been chosen again.
// Nothing here names the phone, so it runs in Node's tests.
import {
  iconAddress,
  iconName,
  type FolderIcon,
  type IconMediaType,
} from '@wikistow/client/pictures';
import {
  distinctImages,
  treeImages,
  type ImagesTree,
  type TreeImage,
} from '@wikistow/client/space-images';
import type { NodeMetadata } from '@wikistow/client';
import type { ReadyImage } from './image-prep';

/**
 * An image already in the space: shown from `address`, kept as `icon`,
 * found where `source` says, by which a tap checks it is still there.
 */
export type SpaceImage = {
  address: string;
  name: string | null;
  icon: ReadyImage<IconMediaType>;
  source: string;
};

/** A folder's or space's own image from its metadata (`folderIconOf`). */
export type FolderIconOf = (metadata: NodeMetadata) => FolderIcon | null;

type FolderImage = Extract<TreeImage, { kind: 'folder' }>;

/** The bytes of a `data:` address in base64, as the phone shows its images; null for any other. */
export function addressBytes(address: string | null): Uint8Array | null {
  const match = address && /^data:[^;,]*;base64,(.*)$/.exec(address);
  if (!match?.[1]) return null;
  try {
    return Uint8Array.from(atob(match[1]), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The space's and its folders' images in `tree`, in its order. */
const folderImages = (tree: ImagesTree, folderIconOf: FolderIconOf): FolderImage[] =>
  treeImages({ ...tree, pages: [] }, folderIconOf).filter(
    (image): image is FolderImage => image.kind === 'folder',
  );

/** Where an image is: its folder's version of its metadata. */
const sourceOf = (image: FolderImage) => `folder:${image.metadata.head}`;

/** Where each image `tree` offers is, to check a tap against the tree as it is now. */
export const imageSources = (tree: ImagesTree, folderIconOf: FolderIconOf): Set<string> =>
  new Set(folderImages(tree, folderIconOf).map(sourceOf));

/**
 * The images of `tree` to choose again, in its order, leaving out the one
 * in use (`current`, as the tab shows it).
 */
export function spaceImages(
  tree: ImagesTree,
  folderIconOf: FolderIconOf,
  current: string | null,
): Promise<SpaceImage[]> {
  const found = folderImages(tree, folderIconOf).map((image) => async () => {
    const { mediaType, bytes } = image.icon;
    return {
      image: {
        address: iconAddress(image.icon),
        name: image.name,
        icon: { name: iconName(mediaType), mediaType, bytes },
        source: sourceOf(image),
      },
      bytes,
    };
  });
  return distinctImages(found, addressBytes(current));
}
