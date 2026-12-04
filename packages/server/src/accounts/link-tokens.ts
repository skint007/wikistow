// Single-use link tokens (#870): the account setup and email change links a
// mailbox gets, and the code a desktop sign-in hands its app. Each token is
// 256 random bits, shown or sent once; only its SHA-256 hash is stored, with
// a value and an expiry. Minting one prunes that kind's expired links, and
// taking one deletes it, so it works once. Invitations use the same token
// and hash (`newToken`), in their own table.
import { and, eq, like, lte, sql } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import type { Database } from '../db/client.ts';
import { desktopHandoffs, verifications } from '../db/schema/index.ts';

type Encoding = 'hex' | 'base64url';

/** SHA-256 of a token, as stored: hex, but base64url for desktop codes. */
export const hashToken = (token: string, encoding: Encoding = 'hex'): string =>
  createHash('sha256').update(token).digest(encoding);

/** A new token, 256 random bits as base64url, and the hash of it to store. */
export function newToken(encoding: Encoding = 'hex'): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashToken(token, encoding) };
}

/** What each kind of link keeps beside its hash. */
type Values = {
  /** The account to finish. */
  'account-setup': string;
  /** `<accountId> <email>`: the account and its new address. */
  'email-change': string;
  /** The app's challenge, and who approved the sign-in from which session. */
  'desktop-handoff': { challenge: string; userId: string; sessionId: string };
};
type Kind = keyof Values;

/** What taking a link gives back: its value, and for a desktop code when it was approved. */
type Taken = {
  'account-setup': string;
  'email-change': string;
  'desktop-handoff': Values['desktop-handoff'] & { approvedAt: Date };
};

/** How long a link lasts. */
export type LinkTtl = { hours: number } | { minutes: number };

const until = (ttl: LinkTtl) =>
  'hours' in ttl
    ? sql`now() + make_interval(hours => ${ttl.hours})`
    : sql`now() + make_interval(mins => ${ttl.minutes})`;

// Setup and email change links are rows in `verifications`, beside Better
// Auth's own, told apart by `<kind>:<hex hash>` so neither kind of link can
// be used as another.
const identifier = (kind: Kind, tokenHash: string) => `${kind}:${tokenHash}`;

/** Store a new link of `kind` holding `value`, and answer its token. */
export async function mintLink<K extends Kind>(
  tx: Database,
  kind: K,
  value: Values[K],
  ttl: LinkTtl,
): Promise<string> {
  const expiresAt = until(ttl);
  if (kind === 'desktop-handoff') {
    const { challenge, userId, sessionId } = value as Values['desktop-handoff'];
    const { token, tokenHash } = newToken('base64url');
    await tx.delete(desktopHandoffs).where(lte(desktopHandoffs.expiresAt, sql`now()`));
    await tx
      .insert(desktopHandoffs)
      .values({ codeHash: tokenHash, challenge, userId, sessionId, expiresAt });
    return token;
  }
  const { token, tokenHash } = newToken();
  await tx
    .delete(verifications)
    .where(
      and(like(verifications.identifier, `${kind}:%`), lte(verifications.expiresAt, sql`now()`)),
    );
  await tx
    .insert(verifications)
    .values({ identifier: identifier(kind, tokenHash), value: value as string, expiresAt });
  return token;
}

/**
 * Take the link of `kind` that `token` names: deleted, so it works once,
 * even when it has expired. Its value, or null if there is no such link or
 * it expired. Inside a transaction that rolls back, the link stays.
 */
export async function takeLink<K extends Kind>(
  tx: Database,
  kind: K,
  token: string,
): Promise<Taken[K] | null> {
  if (kind === 'desktop-handoff') {
    const [row] = await tx
      .delete(desktopHandoffs)
      .where(eq(desktopHandoffs.codeHash, hashToken(token, 'base64url')))
      .returning({
        challenge: desktopHandoffs.challenge,
        userId: desktopHandoffs.userId,
        sessionId: desktopHandoffs.sessionId,
        approvedAt: desktopHandoffs.approvedAt,
        live: sql<boolean>`${desktopHandoffs.expiresAt} > now()`,
      });
    if (!row?.live) return null;
    const { challenge, userId, sessionId, approvedAt } = row;
    return { challenge, userId, sessionId, approvedAt } as Taken[K];
  }
  const [row] = await tx
    .delete(verifications)
    .where(eq(verifications.identifier, identifier(kind, hashToken(token))))
    .returning({
      value: verifications.value,
      live: sql<boolean>`${verifications.expiresAt} > now()`,
    });
  return row?.live ? (row.value as Taken[K]) : null;
}
