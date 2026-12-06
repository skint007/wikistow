// Password reset links (#946). Better Auth makes them, and keeps each as a
// row in `verifications` under `reset-password:<token>`. The server stores
// only the token's SHA-256 hash there, as it does for its own links
// (link-tokens.ts), so a copy of the database can't reset a password.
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
