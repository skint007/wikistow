// The sealer of an app from before #1693, which sealed with keys wiped
// meanwhile too, for tests of what it left on a device (#1720).
import { canonical } from '../../src/encoding.ts';
import type { PrivateIdentity } from '../../src/identity.ts';
import { sodium } from '../../src/sodium.ts';

type DeviceSeal = typeof import('../../src/device-seal.ts');

/** `real`, `src/device-seal.ts`, for `vi.mock`: while `released.on`, sealing as that app did. */
export function releasedSealer(real: DeviceSeal, released: { on: boolean }): DeviceSeal {
  const seal: DeviceSeal['sealOnDevice'] = (identity, keyDomain, ad, plaintext) => {
    const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
    const key = sodium.crypto_generichash(32, canonical(keyDomain, []), identity.boxSecretKey);
    const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
      plaintext,
      ad,
      null,
      nonce,
      key,
    );
    return new Uint8Array([...nonce, ...ciphertext]);
  };
  return {
    ...real,
    requireKeys: (identity: PrivateIdentity) => {
      if (!released.on) real.requireKeys(identity);
    },
    sealOnDevice: (...args) => (released.on ? seal(...args) : real.sealOnDevice(...args)),
    // It knew nothing of what it lost.
    openSealedWiped: (...args) => (released.on ? null : real.openSealedWiped(...args)),
  };
}
