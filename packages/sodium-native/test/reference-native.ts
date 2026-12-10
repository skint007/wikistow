// A stand-in for the native module, for tests in Node, where there is none.
// It answers each native method with libsodium's own JavaScript, so what the
// tests then exercise is everything between the client library and the
// native module: `bound.ts`.
import type sodium from 'libsodium-wrappers-sumo';
import type { Native } from '../src/bound.ts';

type Sodium = typeof sodium;

/** Writes what `make` gives into `out`, and says whether libsodium went through with it. */
function fill(out: Uint8Array, make: () => Uint8Array): boolean {
  let made: Uint8Array;
  try {
    made = make();
  } catch {
    return false;
  }
  if (made.length !== out.length) throw new Error('the stand-in was handed a wrong length');
  out.set(made);
  return true;
}

const orNull = (bytes: Uint8Array) => (bytes.length > 0 ? bytes : null);

export function referenceNative(js: Sodium): Native {
  const hashes = new Map<number, ReturnType<Sodium['crypto_generichash_init']>>();
  let last = 0;

  return {
    version: () => 'reference',
    randombytes: (out) => void fill(out, () => js.randombytes_buf(out.length)),
    pwhash: (out, password, salt, opsLimit, memLimit, algorithm) =>
      fill(out, () => js.crypto_pwhash(out.length, password, salt, opsLimit, memLimit, algorithm)),
    aeadEncrypt: (out, message, additionalData, nonce, key) =>
      fill(out, () =>
        js.crypto_aead_xchacha20poly1305_ietf_encrypt(message, additionalData, null, nonce, key),
      ),
    aeadDecrypt: (out, ciphertext, additionalData, nonce, key) =>
      fill(out, () =>
        js.crypto_aead_xchacha20poly1305_ietf_decrypt(null, ciphertext, additionalData, nonce, key),
      ),
    generichash: (out, message, key) =>
      fill(out, () => js.crypto_generichash(out.length, message, orNull(key))),
    generichashInit(key, hashLength) {
      try {
        const state = js.crypto_generichash_init(orNull(key), hashLength);
        last += 1;
        hashes.set(last, state);
        return last;
      } catch {
        return 0;
      }
    },
    generichashUpdate(state, chunk) {
      const held = hashes.get(state);
      if (held === undefined) return false;
      js.crypto_generichash_update(held, chunk);
      return true;
    },
    generichashFinal(state, out) {
      const held = hashes.get(state);
      if (held === undefined) return false;
      hashes.delete(state);
      // The lengths libsodium stops the program over, which the native module
      // turns away before it gets there.
      if (out.length < 1 || out.length > 64) return false;
      return fill(out, () => js.crypto_generichash_final(held, out.length));
    },
    signKeypair(publicKey, secretKey) {
      const pair = js.crypto_sign_keypair();
      publicKey.set(pair.publicKey);
      secretKey.set(pair.privateKey);
      return true;
    },
    signSeedKeypair(publicKey, secretKey, seed) {
      const pair = js.crypto_sign_seed_keypair(seed);
      publicKey.set(pair.publicKey);
      secretKey.set(pair.privateKey);
      return true;
    },
    signDetached: (signature, message, secretKey) =>
      fill(signature, () => js.crypto_sign_detached(message, secretKey)),
    signVerifyDetached: (signature, message, publicKey) =>
      js.crypto_sign_verify_detached(signature, message, publicKey),
    signSecretKeyToSeed: (seed, secretKey) =>
      fill(seed, () => js.crypto_sign_ed25519_sk_to_seed(secretKey)),
    boxKeypair(publicKey, secretKey) {
      const pair = js.crypto_box_keypair();
      publicKey.set(pair.publicKey);
      secretKey.set(pair.privateKey);
      return true;
    },
    boxSeal: (out, message, publicKey) => fill(out, () => js.crypto_box_seal(message, publicKey)),
    boxSealOpen: (out, ciphertext, publicKey, secretKey) =>
      fill(out, () => js.crypto_box_seal_open(ciphertext, publicKey, secretKey)),
    scalarmult: (out, scalar, point) => fill(out, () => js.crypto_scalarmult(scalar, point)),
    scalarmultBase: (out, scalar) => fill(out, () => js.crypto_scalarmult_base(scalar)),
    isValidPoint: (point) => js.crypto_core_ed25519_is_valid_point(point),
    kdfDeriveFromKey(out, idLow, idHigh, context, key) {
      // The lengths libsodium refuses, where its JavaScript returns whatever
      // was in memory.
      if (out.length < 16 || out.length > 64) return false;
      const id = (BigInt(idHigh) << 32n) | BigInt(idLow);
      return fill(out, () =>
        js.crypto_kdf_derive_from_key(out.length, id, js.to_string(context), key),
      );
    },
  };
}
