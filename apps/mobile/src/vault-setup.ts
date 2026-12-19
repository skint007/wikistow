// Setting up a vault on the phone (#1299), as the web's setup page does
// (`packages/ui/src/routes/_app/vault/setup.tsx`): the vault is made here,
// held while its recovery key is saved, then registered. Once registered,
// nothing of it stays on the setup screen: the vault key alone is copied out
// to open it the way an unlock does (`open` in `unlock.ts`). Its first
// space, Personal, is made by Pages, as for any account with none
// (`personalFirst`). Nothing here names the phone, so it runs in Node's tests.
import type { PreparedVault } from '@wikistow/client';
import { zeroVault } from './unlock';

/**
 * A vault made on the phone and not yet registered. Kept until registration
 * succeeds, so a retry sends the same vault and the recovery key shown stays
 * the one.
 */
export class HeldSetup {
  #prepared: PreparedVault | null;

  constructor(prepared: PreparedVault) {
    this.#prepared = prepared;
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
