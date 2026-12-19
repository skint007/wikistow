import { useQueries } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import type { Moved } from '../reader';
// Types only: PagesTab reads this module, and a cycle shows a warning over the tabs.
import type { PagesTools } from './PagesTab';

/**
 * Where each of `away`, old page IDs in `spaceId`, went: those a move took
 * into another space this person can open (`movedTo`), as the web's
 * `useMovedPages`. One question for each, all at once, each answer shown as
 * it comes, so one slow answer holds back no other link; a page asked about
 * again is answered from what was found, until the space's changes say to
 * ask again (`['moves']`). Asked online only. A new map only when an
 * answer changes, so nothing is drawn again for nothing.
 */
export function useMovedPlaces(tools: PagesTools, spaceId: string, away: readonly string[]): Moved {
  const { ctx, connection, library } = tools;
  const online = connection.get().online && !ctx.unconfirmed;
  // A plain record, which the query library keeps the same while its
  // answers are, then a map made only when that changes.
  const combine = useCallback(
    (answers: readonly { data?: { spaceId: string; pageId: string } | null | undefined }[]) => {
      const found: Record<string, { spaceId: string; pageId: string }> = {};
      away.forEach((id, at) => {
        const place = answers[at]?.data;
        if (place) found[id] = place;
      });
      return found;
    },
    [away],
  );
  const found = useQueries({
    queries: away.map((nodeId) => ({
      queryKey: ['moves', spaceId, nodeId],
      queryFn: async () => {
        const place = await library.movedTo(ctx, { spaceId: spaceId as never, nodeId });
        return place?.kind === 'page' ? { spaceId: place.spaceId, pageId: place.nodeId } : null;
      },
      enabled: online,
      retry: false,
      // Moves are rare: a page shown again doesn't ask again at once.
      staleTime: 5 * 60_000,
    })),
    combine,
  });
  return useMemo(() => new Map(Object.entries(found)), [found]);
}
