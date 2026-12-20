// A page's image icon as the Pages tab's tree draws it (#1440), as the
// web's sidebar does: read and opened once for each version's file and
// audience, and kept with the open vault's other reads, which a lock drops
// with the query client. The picker's In this space offers only what the
// tree already decrypted here (`decryptedIcon`), with no read of its own.
// Nothing here names the phone, so it runs in Node's tests.
import type { AttachmentRef } from '@wikistow/client';
import { ICON_MAX_BYTES, ICON_MEDIA_TYPES, type IconMediaType } from '@wikistow/client/pictures';
import type { ImagesTree } from '@wikistow/client/space-images';
import type { Audience, PageId, SpaceId } from '@wikistow/contracts';
import type { QueryClient } from '@tanstack/react-query';

/**
 * The largest page icon the tree reads. The web makes them within 16 KB;
 * a larger one, made elsewhere, shows the emoji rather than fill the tree's
 * downloads.
 */
export const PAGE_ICON_MOST = 4 * ICON_MAX_BYTES;

/** A page's image icon as its version names it: the file, and the audience to read it for. */
export type PageIcon = NonNullable<ImagesTree['pages'][number]['icon']>;

/** A page's image icon, opened: its bytes, and their type, one an icon may be. */
export type OpenedIcon = { mediaType: IconMediaType; bytes: Uint8Array };

const iconType = (type: string): type is IconMediaType =>
  ICON_MEDIA_TYPES.some((known) => known === type);

/** Whether the tree draws `icon`: one of the types an icon may be, and not too large. */
export const drawsIcon = (icon: PageIcon | null): icon is PageIcon =>
  icon !== null && iconType(icon.ref.mediaType) && icon.ref.size <= PAGE_ICON_MOST;

/** The cache's key for a page's icon: its page, and the version's file and audience it came from. */
export const pageIconKey = (spaceId: SpaceId, pageId: PageId, icon: PageIcon) =>
  ['page-icon', spaceId, pageId, icon.audience, icon.ref.id, icon.ref.blobHash] as const;

/** How the tree reads one: the client library's `readAttachment`, for the version's audience. */
export type ReadIcon = (
  page: { spaceId: SpaceId; pageId: PageId },
  audience: Audience,
  ref: AttachmentRef,
) => Promise<Uint8Array>;

/** The query the tree draws a page's icon from, once for each key (`pageIconKey`). */
export const pageIconOptions = (
  read: ReadIcon,
  spaceId: SpaceId,
  pageId: PageId,
  icon: PageIcon,
) => ({
  queryKey: pageIconKey(spaceId, pageId, icon),
  queryFn: async (): Promise<OpenedIcon> => {
    const bytes = await read({ spaceId, pageId }, icon.audience, icon.ref);
    // As large as it said, at most: a file larger than its record isn't drawn.
    if (bytes.length > PAGE_ICON_MOST) throw new Error('A page icon larger than the tree draws');
    return { mediaType: icon.ref.mediaType as IconMediaType, bytes };
  },
  // One version's file never changes: once read, never again until the vault
  // locks, not even as the app comes back to the front, which refreshes the
  // tabs' other reads. One that failed is tried again then.
  staleTime: (query: { state: { data: unknown } }) =>
    query.state.data === undefined ? 0 : ('static' as const),
  gcTime: Number.POSITIVE_INFINITY,
  retry: false,
});

/** What the tree already opened of `icon`, or null: never read for the asking. */
export const decryptedIcon = (
  queries: Pick<QueryClient, 'getQueryData'>,
  spaceId: SpaceId,
  pageId: PageId,
  icon: PageIcon,
): OpenedIcon | null => {
  const opened = drawsIcon(icon)
    ? queries.getQueryData<OpenedIcon>(pageIconKey(spaceId, pageId, icon))
    : undefined;
  // Within what a folder's or space's image may keep, as well as a page's.
  return opened && opened.bytes.length <= ICON_MAX_BYTES ? opened : null;
};
