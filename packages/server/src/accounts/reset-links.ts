// Password reset links (#946). Better Auth makes them, and keeps each as a
// row in `verifications` under `reset-password:<token>`. The server stores
// only the token's SHA-256 hash there, as it does for its own links
// (link-tokens.ts), so a copy of the database can't reset a password. Only
// an account's newest link works, and using one ends the rest (#947).
import { and, desc, eq, like, ne, or, sql } from 'drizzle-orm';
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

/** Serializes changes to one account's reset links. */
const lockResetLinks = (tx: Database, accountId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`wikistow:reset-links:${accountId}`}))`);

/** The account's newest reset link first; ties go by ID, so exactly one is newest. */
const newestFirst = [desc(verifications.createdAt), desc(verifications.id)];

/**
 * Keep only the account's newest reset link, once a new one is stored. A
 * request still being stored is caught when its link is used (`takeResetLink`).
 */
export async function keepNewestResetLink(db: Database, accountId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockResetLinks(tx, accountId);
    const [newest] = await tx
      .select({ id: verifications.id })
      .from(verifications)
      .where(resetLinksOf(accountId))
      .orderBy(...newestFirst)
      .limit(1);
    if (!newest) return;
    await tx
      .delete(verifications)
      .where(and(resetLinksOf(accountId), ne(verifications.id, newest.id)));
  });
}

/**
 * Before the reset link with row `id` is used: false, and the link ended, if
 * the account has a newer one; otherwise true, with every other link of the
 * account ended, so it is the last that works.
 */
export async function takeResetLink(db: Database, accountId: string, id: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockResetLinks(tx, accountId);
    const [newest] = await tx
      .select({ id: verifications.id })
      .from(verifications)
      .where(resetLinksOf(accountId))
      .orderBy(...newestFirst)
      .limit(1);
    const isNewest = newest?.id === id;
    await tx
      .delete(verifications)
      .where(
        and(
          resetLinksOf(accountId),
          isNewest ? ne(verifications.id, id) : eq(verifications.id, id),
        ),
      );
    return isNewest;
  });
}
