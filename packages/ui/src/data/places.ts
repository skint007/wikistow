// Every place the person can make pages, for whatever asks where one goes:
// a clip from the browser, and daily notes.
import type { QueryClient } from '@tanstack/react-query';
import type { ClientContext, SpaceId } from '@wikistow/client';
import { clipPlaces, type ClipPlace } from '../clip/clip-places';
import { sharedWithMeQuery, spacesQuery, treeQuery } from './queries';

/** Where the person can make pages now, and the spaces whose trees couldn't be read, as offline. */
export type Places = { places: ClipPlace[]; unread: ReadonlySet<string> };

/** How long a space's tree loaded for this is taken as current. */
const TREES_FRESH_MS = 30_000;

/**
 * Every place the person can make pages, from the trees of the spaces they
 * can write in, and those whose trees couldn't be read, as offline.
 */
export async function loadPlaces(queryClient: QueryClient, ctx: ClientContext): Promise<Places> {
  const fresh = { staleTime: TREES_FRESH_MS };
  const [spaces, shared] = await Promise.all([
    queryClient.fetchQuery({ ...spacesQuery(ctx), ...fresh }),
    queryClient.fetchQuery({ ...sharedWithMeQuery(ctx), ...fresh }).catch(() => []),
  ]);
  const ids = new Set<SpaceId>([
    ...spaces.filter((space) => space.role !== 'reader').map((space) => space.id),
    ...shared.filter((item) => item.role !== 'reader').map((item) => item.share.spaceId),
  ]);
  const unread = new Set<string>();
  const trees = await Promise.all(
    [...ids].map((spaceId) =>
      queryClient
        .fetchQuery({ ...treeQuery(ctx, spaceId), ...fresh })
        .then((tree) => ({ spaceId, tree }))
        .catch(() => {
          unread.add(spaceId);
          return null;
        }),
    ),
  );
  return { places: clipPlaces(trees.filter((tree) => tree !== null)), unread };
}
