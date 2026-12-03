import { structureRoutes } from '@wikistow/contracts';
import { treesSeenBy, type Database } from '@wikistow/server';
import type { Log } from '../http/logger.ts';
import type { Routes } from '../http/mount.ts';
import { mountChangeFeed } from './change-feed.ts';

/**
 * The tree changes stream (`structureRoutes.treeChanges`). `changed` takes
 * a space whose tree changed, as the database names it
 * (`listenForTreeChanges`). Soon after, every open stream whose person
 * sees some of that space, or did until this change, hears of it, with the
 * others that changed meanwhile. A space told of recently gathers longer.
 * `close` ends every stream, so the server can stop.
 *
 * Each stream keeps the spaces its person sees some of, as of the last
 * change to each, so someone a change shuts out still hears of it, and
 * their sidebar drops what they lost. A space also joins it as its changes
 * start gathering, if they see it then, so access given and taken away
 * before anyone hears of either still counts.
 */
export function mountTreeChangeRoutes(routes: Routes, { db, log }: { db: Database; log: Log }) {
  return mountChangeFeed<typeof structureRoutes.treeChanges, string, Set<string>>(
    routes,
    { db, log },
    {
      route: structureRoutes.treeChanges,
      event: (spaceIds) => ({ spaceIds }),
      failed: 'tree-changes-failed',
      key: (spaceId) => spaceId,
      slowWhenBusy: true,
      audience: {
        opened: (accountId) => treesSeenBy(db, accountId),
        // Notes the space in the streams of everyone who sees it now. The
        // notice comes after the change commits, so this sees access the
        // change gave. Only those who haven't noted it already are asked.
        async gathering(spaceId, streams) {
          const unsure = new Set<string>();
          for (const stream of streams) {
            if (!stream.state.has(spaceId)) unsure.add(stream.accountId);
          }
          await Promise.all(
            [...unsure].map(async (accountId) => {
              if (!(await treesSeenBy(db, accountId, [spaceId])).has(spaceId)) return;
              for (const stream of streams) {
                if (stream.accountId === accountId) stream.state.add(spaceId);
              }
            }),
          );
        },
        // Each person's streams hear of the spaces they see, or saw.
        async heard(accountId, spaceIds) {
          const seen = await treesSeenBy(db, accountId, spaceIds);
          return (was) => {
            const told = spaceIds.filter((id) => seen.has(id) || was.has(id));
            for (const id of spaceIds) {
              if (seen.has(id)) was.add(id);
              else was.delete(id);
            }
            return told;
          };
        },
      },
    },
  );
}

export type TreeChanges = ReturnType<typeof mountTreeChangeRoutes>;
