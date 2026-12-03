import { commentRoutes } from '@wikistow/contracts';
import { commentChangesSeenBy, type CommentChange, type Database } from '@wikistow/server';
import type { Log } from '../http/logger.ts';
import type { Routes } from '../http/mount.ts';
import { mountChangeFeed } from './change-feed.ts';

/**
 * The comment changes stream (`commentRoutes.commentChanges`, decision 8).
 * `changed` takes a change to a comment as the database names it (see
 * `listenForTreeChanges`). Soon after, each open stream whose person can
 * read the changed comment now, by its audience and, for readers, the
 * reader history it was made in, hears of its page, with the others that
 * changed meanwhile. Nobody hears of a comment they can't read. `close`
 * ends every stream, so the server can stop.
 */
export function mountCommentChangeRoutes(routes: Routes, { db, log }: { db: Database; log: Log }) {
  return mountChangeFeed<typeof commentRoutes.commentChanges, CommentChange>(
    routes,
    { db, log },
    {
      route: commentRoutes.commentChanges,
      event: (pageIds) => ({ pageIds }),
      failed: 'comment-changes-failed',
      key: (change) => `${change.pageId} ${change.audience} ${change.readerHistoryFrom}`,
      audience: {
        async heard(accountId, changes) {
          const pageIds = [...(await commentChangesSeenBy(db, accountId, changes))];
          return () => pageIds;
        },
      },
    },
  );
}

export type CommentChanges = ReturnType<typeof mountCommentChangeRoutes>;
