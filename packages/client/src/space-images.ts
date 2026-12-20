// The images already in a space, to choose again in the picker's Image tab
// (the web's `packages/ui/src/page/cover/space-images.ts`, the phone's
// `apps/mobile/src/space-images.ts`): which ones a tree offers, in its
// order, and each image once, by its bytes, up to `SPACE_IMAGES_MOST`.
// How each one's bytes are had is the app's: the web takes only what its
// sidebar decrypted, the phone reads them. Nothing here needs libsodium.
import type { PageId } from '@wikistow/contracts';
import type { NodeMetadata } from './metadata.ts';
import type { PageIcon } from './operations/pages.ts';
import type { LoadedMetadata } from './operations/records.ts';
import { ICON_MEDIA_TYPES, type FolderIcon, type IconMediaType } from './pictures.ts';

/** How many images the picker offers again. */
export const SPACE_IMAGES_MOST = 12;

/** What of a space's tree its images come from. */
export type ImagesTree = {
  space: { metadata: LoadedMetadata | null } | null;
  folders: readonly { metadata: LoadedMetadata | null }[];
  pages: readonly { id: PageId; title: string | null; icon: PageIcon | null }[];
};

/** An image the tree has: a folder's or the space's own, kept in its metadata, or a page's image icon. */
export type TreeImage =
  | { kind: 'folder'; name: string | null; metadata: LoadedMetadata; icon: FolderIcon }
  | { kind: 'page'; name: string | null; pageId: PageId; icon: PageIcon; mediaType: IconMediaType };

const iconType = (type: string): type is IconMediaType =>
  ICON_MEDIA_TYPES.some((known) => known === type);

/**
 * The images of the space, then its folders, then its pages, in the tree's
 * order: a folder's or the space's that opened and holds one
 * (`folderIconOf`), and a page's image icon of a type an icon may be.
 */
export function treeImages(
  tree: ImagesTree,
  folderIconOf: (metadata: NodeMetadata) => FolderIcon | null,
): TreeImage[] {
  const images: TreeImage[] = [];
  for (const { metadata } of [...(tree.space ? [tree.space] : []), ...tree.folders]) {
    const opened = metadata?.opened.kind === 'current' ? metadata.opened.metadata : null;
    const icon = opened && folderIconOf(opened);
    if (metadata && opened && icon) {
      images.push({ kind: 'folder', name: opened.name, metadata, icon });
    }
  }
  for (const page of tree.pages) {
    const mediaType = page.icon?.ref.mediaType;
    if (page.icon && mediaType && iconType(mediaType)) {
      images.push({ kind: 'page', name: page.title, pageId: page.id, icon: page.icon, mediaType });
    }
  }
  return images;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, at) => byte === b[at]);

/**
 * The images `found`, in its order, each with the same bytes once and
 * none with the bytes of the one in use (`current`), up to `most`. Each is
 * had only when its turn comes, and one that can't be had (null) is passed
 * over. It stops looking once `wanted` turns false.
 */
export async function distinctImages<T>(
  found: Iterable<() => Promise<{ image: T; bytes: Uint8Array } | null>>,
  current: Uint8Array | null,
  { most = SPACE_IMAGES_MOST, wanted = () => true }: { most?: number; wanted?: () => boolean } = {},
): Promise<T[]> {
  const seen: Uint8Array[] = current ? [current] : [];
  const images: T[] = [];
  for (const find of found) {
    if (images.length >= most || !wanted()) break;
    const had = await find();
    if (!had || seen.some((bytes) => sameBytes(bytes, had.bytes))) continue;
    seen.push(had.bytes);
    images.push(had.image);
  }
  return images;
}
