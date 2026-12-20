import {
  folderIconOf,
  ICON_NAMESPACE,
  type ClientContext,
  type SpaceId,
  type spaceOperations,
} from '@wikistow/client';
import { distinctImages, treeImages, type ImagesTree } from '@wikistow/client/space-images';
import { queryOptions, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { treeQuery } from '../../data/queries';
import { PLAIN, useClient, vaultStore } from '../../vault/store';
import { decryptedQuery } from '../attachments';
import { iconFile, type IconFile } from './icon-image';

/**
 * The query for a `blob:` URL of a folder's or space's image, or null for
 * none. Made once for each version of its metadata, not on each tree load,
 * and kept until the vault locks. It needs no network: the image came with
 * the metadata.
 */
export const folderIconQuery = (loaded: spaceOperations.LoadedMetadata | null | undefined) => {
  const metadata = loaded?.opened.kind === 'current' ? loaded.opened.metadata : null;
  return queryOptions({
    // A version's metadata never changes, so its ID is enough.
    queryKey: [PLAIN, 'folder-icon', loaded?.head],
    enabled: metadata?.extensions[ICON_NAMESPACE] != null,
    staleTime: Infinity,
    gcTime: Infinity,
    networkMode: 'always',
    retry: false,
    queryFn: () => {
      const icon = metadata && folderIconOf(metadata);
      return icon ? vaultStore.objectUrl(icon.bytes, icon.mediaType, vaultStore.epoch()) : null;
    },
  });
};

/** An image already in the space, to use again: shown from `url`, kept as `icon`. */
export type SpaceImage = { url: string; name: string | null; icon: IconFile };

async function spaceImages(
  ctx: ClientContext,
  queryClient: QueryClient,
  spaceId: SpaceId,
  tree: ImagesTree,
  current: string | null,
): Promise<SpaceImage[]> {
  // Each image found, with a folder's URL made only when its turn comes.
  const found = treeImages(tree, folderIconOf).flatMap((image) => {
    if (image.kind === 'folder') {
      const { icon, metadata, name } = image;
      return [
        async () => {
          const url = await queryClient.fetchQuery(folderIconQuery(metadata));
          return url
            ? {
                image: { url, name, icon: iconFile(icon.mediaType, icon.bytes) },
                bytes: icon.bytes,
              }
            : null;
        },
      ];
    }
    const { ref, audience } = image.icon;
    // Only what the sidebar already decrypted: nothing is downloaded for this.
    const url = queryClient.getQueryData(
      decryptedQuery({ ctx, page: { spaceId, pageId: image.pageId }, audience }, ref).queryKey,
    );
    const blob = url && vaultStore.blobOf(url);
    if (!url || !blob) return [];
    return [
      async () => {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        return { image: { url, name: image.name, icon: iconFile(image.mediaType, bytes) }, bytes };
      },
    ];
  });
  const inUse = current && vaultStore.blobOf(current);
  return distinctImages(found, inUse ? new Uint8Array(await inUse.arrayBuffer()) : null);
}

/**
 * The images of the space, its folders and its pages, to choose again in
 * the picker's Image tab: those this app already holds, in the order of the
 * tree, each image once, and not the one in use (`current`). It downloads
 * nothing: a folder's image came with the tree, and a page's is offered
 * only once its sidebar row has decrypted it.
 */
export function useSpaceImages(spaceId: SpaceId, current: string | null) {
  const ctx = useClient();
  const queryClient = useQueryClient();
  // The tree the sidebar holds, never fetched again for this.
  const { data: tree, dataUpdatedAt } = useQuery({ ...treeQuery(ctx, spaceId), enabled: false });
  return useQuery({
    queryKey: [PLAIN, 'space-images', spaceId, current, dataUpdatedAt],
    enabled: tree !== undefined,
    // Worked out again on each opening, for page images decrypted since.
    gcTime: 0,
    networkMode: 'always',
    retry: false,
    queryFn: () => (tree ? spaceImages(ctx, queryClient, spaceId, tree, current) : []),
  }).data;
}
