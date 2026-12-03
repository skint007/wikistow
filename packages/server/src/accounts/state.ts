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
 * feeds, live sessions).
 */
export async function liveSessionIds(
  db: Database,
  sessionIds: readonly string[],
): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set();
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        inArray(sessions.id, [...sessionIds]),
        gt(sessions.expiresAt, new Date()),
        isNull(users.suspendedAt),
      ),
    );
  return new Set(rows.map((row) => row.id));
}
