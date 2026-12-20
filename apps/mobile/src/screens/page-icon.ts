// A page's image icon in the Pages tab's tree (#1440), read through the
// tree's own cache (`page-icons.ts`), so the picker's In this space can
// offer what the tree drew without a read of its own.
import { useQuery } from '@tanstack/react-query';
import { iconAddress } from '@wikistow/client/pictures';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { drawsIcon, pageIconOptions, type PageIcon } from '../page-icons';
import { useSyncExternalStore } from 'react';
import { hearsSignOut } from '../hears-sign-out';
import { live, type PagesTools } from './PagesTab';

/** The address of `icon` as the tree draws it, once read; null before, or for one it doesn't draw. */
export function usePageIcon(
  tools: PagesTools,
  spaceId: SpaceId,
  pageId: PageId | null,
  icon: PageIcon | null,
): string | null {
  const drawn = pageId !== null && drawsIcon(icon) ? icon : null;
  const { library, ctx } = tools;
  // Offline, only one kept on the phone or waiting in its queue, as the
  // reader's images: one that isn't waits for the connection.
  const online = useSyncExternalStore(tools.connection.subscribe, () => live(tools));
  const kept = drawn !== null && !!ctx.keptContent?.hasBlob(drawn.ref.blobHash);
  const queued = useQuery({
    queryKey: ['page-icon-queued', drawn?.ref.blobHash ?? ''],
    queryFn: async () =>
      drawn !== null &&
      ((await ctx.keptContent?.queue.held([drawn.ref]).catch(() => [])) ?? []).length > 0,
    enabled: drawn !== null && !online && !kept,
    staleTime: 0,
  });
  const here = drawn !== null && (online || kept || queued.data === true);
  const query = useQuery({
    ...pageIconOptions(
      // The server's word that the session ended signs the account out, as the tree's own read does.
      (page, audience, ref) =>
        hearsSignOut(tools.signedOut, () => library.readAttachment(ctx, page, audience, ref))(),
      spaceId,
      (pageId ?? '') as PageId,
      // Not read while there is none to draw: the key is the query's only use then.
      drawn ?? NO_ICON,
    ),
    enabled: here,
  });
  return drawn && query.data ? iconAddress(query.data) : null;
}

const NO_ICON = {
  ref: { id: '', blobHash: '', mediaType: '', size: 0, name: '' },
  audience: 'draft',
} as unknown as PageIcon;
