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
 * off or narrowed its page access. Nobody else hears of it. `close` ends
 * every stream, so the server can stop.
 */
export function mountContactsChangeRoutes(routes: Routes, { db, log }: { db: Database; log: Log }) {
  return mountChangeFeed(
    routes,
    { db, log },
    {
      route: contactsRoutes.contactsChanges,
      event: () => ({ changed: true as const }),
      failed: 'contacts-changes-failed',
      key: (accountId: string) => accountId,
      audience: {
        opened: () => undefined,
        // Only the account's own streams: nothing to read beyond whose they are.
        read: (accountId, accountIds) => Promise.resolve(accountIds.includes(accountId)),
        heard: (theirs: boolean) => (theirs ? ['contacts'] : []),
      },
    },
  );
}

export type ContactsChanges = ReturnType<typeof mountContactsChangeRoutes>;
