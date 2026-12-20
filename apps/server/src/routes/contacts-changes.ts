import { contactsRoutes } from '@wikistow/contracts';
import type { Database } from '@wikistow/server';
import type { Log } from '../http/logger.ts';
import type { Routes } from '../http/mount.ts';
import { mountChangeFeed } from './change-feed.ts';

/**
 * The contacts changes stream (`contactsRoutes.contactsChanges`). `changed`
 * takes an account whose contacts record has a new version, as the database
 * names it (see `listenForTreeChanges`). Soon after, every open stream of
 * that account hears of it, with nothing about what changed: its app reads
 * the record again, as when another of the person's devices turned a plugin
 * off or narrowed its page access. Nobody else hears of it. `missed` tells
 * every open stream, for changes that may have gone unheard. `close` ends
 * every stream, so the server can stop.
 */
export function mountContactsChangeRoutes(routes: Routes, { db, log }: { db: Database; log: Log }) {
  const feed = mountChangeFeed(
    routes,
    { db, log },
    {
      route: contactsRoutes.contactsChanges,
      event: () => ({ changed: true as const }),
      failed: 'contacts-changes-failed',
      key: (accountId: string) => accountId,
      // Nothing else tells an idle app of a version it missed.
      againOnFailure: true,
      audience: {
        opened: () => undefined,
        // Only the account's own streams: nothing to read beyond whose they are.
        read: (accountId, accountIds) => Promise.resolve(accountIds.includes(accountId)),
        heard: (theirs: boolean) => (theirs ? ['contacts'] : []),
      },
    },
  );
  return {
    ...feed,
    /**
     * Changes may have gone unheard, as while the database listener was
     * down: every open stream is told, and its app reads its record again.
     */
    missed: () => {
      for (const accountId of feed.accounts()) feed.changed(accountId);
    },
  };
}

export type ContactsChanges = ReturnType<typeof mountContactsChangeRoutes>;
