// The images already in a space, offered again in the picker's Image tab
// (#1412), as the web's `useSpaceImages` offers them: the space's and its
// folders' own, from their metadata in the space's tree, then the pages'
// image icons the tree already opened to draw them (#1440,
// `decryptedIcon`), each image once by its bytes, up to 12, and not the one
// in use (`@wikistow/client/space-images`). Nothing is read for this: a page
// icon the tree hasn't drawn, or a page it no longer lists, isn't offered.
// Picking one copies its bytes, as if its file had been chosen again.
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
import type { PageId } from '@wikistow/contracts';
import type { ReadyImage } from './image-prep';
import type { OpenedIcon, PageIcon } from './page-icons';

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

/** What the tree already opened of a page's image icon (`decryptedIcon`), or null. */
export type DecryptedIcon = (pageId: PageId, icon: PageIcon) => OpenedIcon | null;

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

/** Where an image is: a folder's version of its metadata, or a page's icon file and audience. */
const sourceOf = (image: TreeImage) =>
  image.kind === 'folder'
    ? `folder:${image.metadata.head}`
    : `page:${image.pageId}:${image.icon.audience}:${image.icon.ref.blobHash}`;

/** Where each image `tree` offers is, to check a tap against the tree as it is now. */
export const imageSources = (tree: ImagesTree, folderIconOf: FolderIconOf): Set<string> =>
  new Set(treeImages(tree, folderIconOf).map(sourceOf));

/**
 * The images of `tree` to choose again, in its order, leaving out the one
 * in use (`current`, as the tab shows it): the folders' own, and the
 * pages' icons the tree already opened (`decrypted`).
 */
export function spaceImages(
  tree: ImagesTree,
  folderIconOf: FolderIconOf,
  current: string | null,
  decrypted: DecryptedIcon,
): Promise<SpaceImage[]> {
  const found = treeImages(tree, folderIconOf).map((image) => async () => {
    const opened = image.kind === 'folder' ? image.icon : decrypted(image.pageId, image.icon);
    if (!opened) return null;
    const { mediaType, bytes } = opened;
    return {
      image: {
        address: iconAddress({ mediaType, bytes }),
        name: image.name,
        icon: { name: iconName(mediaType), mediaType, bytes },
        source: sourceOf(image),
      },
      bytes,
    };
  });
  return distinctImages(found, addressBytes(current));
}
