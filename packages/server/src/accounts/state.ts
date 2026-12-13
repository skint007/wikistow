import { and, eq, gt, inArray, isNull } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { sessions, users } from '../db/schema/index.ts';

/** Read fresh from the database on every check; never trust a cached session. */
export async function accountState(
  db: Database,
  accountId: string,
): Promise<'active' | 'suspended' | 'missing'> {
  const [row] = await db
    .select({ suspendedAt: users.suspendedAt })
    .from(users)
    .where(eq(users.id, accountId));
  if (!row) return 'missing';
  return row.suspendedAt ? 'suspended' : 'active';
}

/**
 * Which of `sessionIds` are still signed in: not signed out, revoked or
 * expired, for an account that isn't suspended. A stream that outlives its
 * session asks this to know when to end (the tree and comment change
 * feeds, live sessions). Asked in reads of `SESSIONS_PER_READ`, well
 * inside what one statement may bind.
 */
export async function liveSessionIds(
  db: Database,
  sessionIds: readonly string[],
): Promise<Set<string>> {
  const live = new Set<string>();
  const now = new Date();
  for (let at = 0; at < sessionIds.length; at += SESSIONS_PER_READ) {
    const rows = await db
      .select({ id: sessions.id })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(
        and(
          inArray(sessions.id, sessionIds.slice(at, at + SESSIONS_PER_READ)),
          gt(sessions.expiresAt, now),
          isNull(users.suspendedAt),
        ),
      );
    for (const row of rows) live.add(row.id);
  }
  return live;
}

const SESSIONS_PER_READ = 5000;
