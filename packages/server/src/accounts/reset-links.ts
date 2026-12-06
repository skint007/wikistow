// Password reset links (#946). Better Auth makes them, and keeps each as a
// row in `verifications` under `reset-password:<token>`. The server stores
// only the token's SHA-256 hash there, as it does for its own links
// (link-tokens.ts), so a copy of the database can't reset a password. Only
// an account's newest link works (#947).
import { and, eq, like, or, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { verifications } from '../db/schema/index.ts';
import { hashToken } from './link-tokens.ts';

/** How Better Auth names a reset link's row: this, then the token. */
export const RESET_LINK = 'reset-password:';

/**
 * Where a hashed reset link's row is stored instead. Better Auth also looks a
 * submitted token up as written, so links stored before hashing keep working
 * until they expire. Under `reset-password:` the stored hash would itself be
 * a token that works, so hashed rows get a name no token can produce.
 */
export const HASHED_RESET_LINK = 'reset-password-sha256:';

/**
 * The stored name for Better Auth's `reset-password:<token>`: the token's hash
 * under `HASHED_RESET_LINK`. Better Auth's `verification.storeIdentifier`
 * calls it for every identifier it writes or looks up under `RESET_LINK`.
 */
export const storedResetLink = async (identifier: string): Promise<string> =>
  `${HASHED_RESET_LINK}${hashToken(identifier.slice(RESET_LINK.length))}`;

/** The account's reset links, hashed or stored before hashing. Better Auth keeps the account in `value`. */
const resetLinksOf = (accountId: string) =>
  and(
    eq(verifications.value, accountId),
    or(
      like(verifications.identifier, `${RESET_LINK}%`),
      like(verifications.identifier, `${HASHED_RESET_LINK}%`),
    ),
  );

/**
 * End the account's reset links made before the one `token` names, so only
 * the newest works. Of two requests at once, the later one's link is kept.
 */
export async function endOlderResetLinks(
  db: Database,
  accountId: string,
  token: string,
): Promise<void> {
  const newest = await storedResetLink(`${RESET_LINK}${token}`);
  await db
    .delete(verifications)
    .where(
      and(
        resetLinksOf(accountId),
        sql`${verifications.createdAt} < (select newest.created_at from ${verifications} newest where newest.identifier = ${newest})`,
      ),
    );
}

/** End every reset link the account has, once its password is reset. */
export async function endResetLinks(db: Database, accountId: string): Promise<void> {
  await db.delete(verifications).where(resetLinksOf(accountId));
}
