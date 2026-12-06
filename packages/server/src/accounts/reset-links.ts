// Password reset links (#946). Better Auth makes them, and keeps each as a
// row in `verifications` under `reset-password:<token>`. The server stores
// only the token's SHA-256 hash there, as it does for its own links
// (link-tokens.ts), so a copy of the database can't reset a password. Only
// an account's newest link works, and using one ends the rest (#947).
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
 * Where a link stands among the account's links: by when it was made, then
 * by ID, so of two made in the same millisecond exactly one is newest.
 */
const position = sql`(${verifications.createdAt}, ${verifications.id})`;

/** The position of the account's newest reset link, as a row value for comparing. */
const newestPosition = (accountId: string) => sql`(
  select newest.created_at, newest.id from ${verifications} newest
  where newest.value = ${accountId}
    and (newest.identifier like ${`${RESET_LINK}%`} or newest.identifier like ${`${HASHED_RESET_LINK}%`})
  order by newest.created_at desc, newest.id desc
  limit 1
)`;

/**
 * Keep only the account's newest reset link, once a new one is stored. One
 * statement, so a link stored while it runs is never mistaken for an older
 * one; a link it misses is refused when used (`takeResetLink`).
 */
export async function keepNewestResetLink(db: Database, accountId: string): Promise<void> {
  await db
    .delete(verifications)
    .where(and(resetLinksOf(accountId), sql`${position} < ${newestPosition(accountId)}`));
}

/**
 * Before the reset link with row `id` is used: false, and the link ended, if
 * the account has a newer one; otherwise true, with the account's older links
 * ended. A link stored after the check is ordered after this reset, as if
 * asked for a moment later, and is left alone.
 */
export async function takeResetLink(db: Database, accountId: string, id: string): Promise<boolean> {
  const own = sql`(select mine.created_at, mine.id from ${verifications} mine where mine.id = ${id})`;
  const [newer] = await db
    .select({ id: verifications.id })
    .from(verifications)
    .where(and(resetLinksOf(accountId), sql`${position} > ${own}`))
    .limit(1);
  if (newer) {
    await db.delete(verifications).where(eq(verifications.id, id));
    return false;
  }
  await db.delete(verifications).where(and(resetLinksOf(accountId), sql`${position} < ${own}`));
  return true;
}
