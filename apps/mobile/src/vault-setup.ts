// Setting up a vault on the phone (#1299), as the web's setup page does
// (`packages/ui/src/routes/_app/vault/setup.tsx`): the vault is made here,
// held while its recovery key is saved, then registered. Once registered,
// nothing of it stays on the setup screen: the vault key alone is copied out
// to open it the way an unlock does (`open` in `unlock.ts`), and the first
// space, Personal, is made under an ID chosen once, before anything was
// registered, so a retry never makes a second one. Nothing here names the
// phone, so it runs in Node's tests.
import type { ClientContext, PreparedVault, SpaceId } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { z } from 'zod';
import type { SecretText } from './session';
import { zeroVault } from './unlock';

/**
 * A vault made on the phone and not yet registered, with the ID its first
 * space will have. Kept until registration succeeds, so a retry sends the
 * same vault and the recovery key shown stays the one.
 */
export class HeldSetup {
  #prepared: PreparedVault | null;
  readonly spaceId: SpaceId;

  constructor(prepared: PreparedVault, spaceId: SpaceId) {
    this.#prepared = prepared;
    this.spaceId = spaceId;
  }

  /** The vault to register, until it is taken or dropped. */
  get prepared(): PreparedVault | null {
    return this.#prepared;
  }

  /** The recovery key to show, until the vault is taken or dropped. */
  get recoveryKey(): string | null {
    return this.#prepared?.recoveryKey ?? null;
  }

  /**
   * Registered: a copy of the vault key, to open the vault with, and every
   * other key zeroed and let go, the recovery key with them.
   */
  take(): Uint8Array | null {
    const prepared = this.#prepared;
    if (!prepared) return null;
    const vaultKey = prepared.vault.vaultKey.slice();
    this.drop();
    return vaultKey;
  }

  /** Zero the keys made and let them go: nothing registered them, or it no longer matters. */
  drop(): void {
    const prepared = this.#prepared;
    if (!prepared) return;
    this.#prepared = null;
    zeroVault(prepared.vault);
    prepared.identity.boxSecretKey.fill(0);
    prepared.identity.signSecretKey.fill(0);
  }
}

const Owed = z.strictObject({
  server: z.string(),
  accountId: z.string(),
  /** The identity of the vault set up: only that vault owes the space. */
  identityId: z.string(),
  spaceId: z.string(),
});
export type OwedSpace = z.infer<typeof Owed>;

const parsed = (text: string | null): OwedSpace | null => {
  if (!text) return null;
  try {
    const owed = Owed.safeParse(JSON.parse(text));
    return owed.success ? owed.data : null;
  } catch {
    return null;
  }
};

const same = (a: OwedSpace, b: OwedSpace) =>
  a.server === b.server &&
  a.accountId === b.accountId &&
  a.identityId === b.identityId &&
  a.spaceId === b.spaceId;

/**
 * The first space a vault set up on this phone still owes. Noted before the
 * vault is registered, and kept apart from anything the screen says, so it
 * outlives a lock, a restart or a failed try: each open of that vault makes
 * it until it is made. Kept in memory too, should the phone's store fail.
 */
export class FirstSpaces {
  #memory: OwedSpace | null = null;
  readonly #store: SecretText;

  constructor(store: SecretText) {
    this.#store = store;
  }

  /** Note the space a setup will owe, before its vault is registered. */
  async owe(owed: OwedSpace): Promise<void> {
    this.#memory = owed;
    await this.#store.write(JSON.stringify(owed)).catch(() => {});
  }

  /**
   * The space owed to the account's vault of `identityId`, if any. One owed
   * to another of its vaults is dropped: that vault was never registered.
   */
  async owedTo(server: string, accountId: string, identityId: string): Promise<OwedSpace | null> {
    const found = this.#memory ?? parsed(await this.#store.read().catch(() => null));
    if (!found || found.server !== server || found.accountId !== accountId) return null;
    if (found.identityId === identityId) return found;
    await this.paid(found);
    return null;
  }

  /** Made, or owed by nobody now. */
  async paid(owed: OwedSpace): Promise<void> {
    if (this.#memory && same(this.#memory, owed)) this.#memory = null;
    const stored = parsed(await this.#store.read().catch(() => null));
    if (stored && same(stored, owed)) await this.#store.clear().catch(() => {});
  }
}

/**
 * Make the space owed, named `name`, as the web's setup names Personal.
 * True once it is made: `duplicate` answers that its ID is taken, which only
 * an earlier try of this one can have done.
 */
export async function makeFirstSpace(
  ctx: ClientContext,
  owed: OwedSpace,
  create: (
    ctx: ClientContext,
    input: { name: string; emoji: string; spaceId: SpaceId },
  ) => Promise<unknown>,
  name: string,
): Promise<boolean> {
  try {
    await create(ctx, { name, emoji: '🏠', spaceId: owed.spaceId as SpaceId });
    return true;
  } catch (error) {
    return error instanceof ApiError && error.code === 'duplicate';
  }
}
