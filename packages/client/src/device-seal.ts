import { canonical, toBase64, utf8 } from './encoding.ts';
import type { PrivateIdentity } from './identity.ts';
import { sodium } from './sodium.ts';

// What the desktop app keeps between launches (#3), sealed in the pages so
// its main process only ever holds bytes it can't read or quietly change.
// The key comes from this person's identity, so only their unlocked vault
// opens them; `ad` binds them to what they belong to, such as the server
// and the account. The bytes are a nonce, then the ciphertext.

/** The keys asked for were overwritten, as by a lock or leaving the unlock page. */
export class KeysWiped extends Error {
  constructor() {
    super('The vault locked: its keys were wiped');
    this.name = 'KeysWiped';
  }
}

/**
 * Throws (`KeysWiped`) once `identity`'s keys were overwritten with zeroes.
 * They are in one go, so what follows in the same step, waiting for nothing,
 * has the keys whole.
 */
export function requireKeys(identity: PrivateIdentity): void {
  if (identity.boxSecretKey.every((byte) => byte === 0)) throw new KeysWiped();
}

const deviceKey = ({ boxSecretKey }: Pick<PrivateIdentity, 'boxSecretKey'>, keyDomain: string) =>
  sodium.crypto_generichash(32, canonical(keyDomain, []), boxSecretKey);

/**
 * A tag for `text` under the key `keyDomain` names for this person: the same
 * text always gives the same tag, and without their unlocked vault nobody
 * can tell which text it is. So a choice kept on the device in the clear
 * can name page content, such as a property's name, without holding it.
 */
export const deviceTag = (
  identity: Pick<PrivateIdentity, 'boxSecretKey'>,
  keyDomain: string,
  text: string,
): string => toBase64(sodium.crypto_generichash(16, utf8(text), deviceKey(identity, keyDomain)));

/**
 * `plaintext` sealed under the key `keyDomain` names for this person, bound
 * to `ad`. Throws (`KeysWiped`) once their keys were wiped: sealed so, they
 * could never open it again, and anyone else could (#1693).
 */
export function sealOnDevice(
  identity: PrivateIdentity,
  keyDomain: string,
  ad: Uint8Array,
  plaintext: Uint8Array,
): Uint8Array {
  requireKeys(identity);
  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    plaintext,
    ad,
    null,
    nonce,
    deviceKey(identity, keyDomain),
  );
  const sealed = new Uint8Array(nonce.length + ciphertext.length);
  sealed.set(nonce);
  sealed.set(ciphertext, nonce.length);
  return sealed;
}

/**
 * What `sealOnDevice` sealed, or null if it was sealed for someone or
 * something else, or is damaged, or once this person's keys were wiped.
 */
export function openOnDevice(
  identity: PrivateIdentity,
  keyDomain: string,
  ad: Uint8Array,
  sealed: Uint8Array,
): Uint8Array | null {
  try {
    requireKeys(identity);
  } catch {
    return null;
  }
  return openWith(deviceKey(identity, keyDomain), ad, sealed);
}

/** Keys as a lock leaves them. */
export const WIPED: Pick<PrivateIdentity, 'boxSecretKey'> = { boxSecretKey: new Uint8Array(32) };

/**
 * What an app from before #1693 sealed after the keys were wiped, or null if
 * `sealed` isn't that. Only for giving a person back what they made
 * (`bringBackWiped`): unlike what `openOnDevice` opens, nothing shows that
 * it is as they left it, so nothing may act on it before they look it over.
 */
export const openSealedWiped = (
  keyDomain: string,
  ad: Uint8Array,
  sealed: Uint8Array,
): Uint8Array | null => openWith(deviceKey(WIPED, keyDomain), ad, sealed);

function openWith(key: Uint8Array, ad: Uint8Array, sealed: Uint8Array): Uint8Array | null {
  const split = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
  try {
    return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      sealed.subarray(split),
      ad,
      sealed.subarray(0, split),
      key,
    );
  } catch {
    return null;
  }
}
