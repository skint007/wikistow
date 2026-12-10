// Gives the native module's calls the names, arguments, results and refusals
// of `libsodium-wrappers-sumo`, so that the client library calls either
// without knowing which. Nothing here loads the native module: it is handed
// in, and the tests hand in a stand-in.
//
// Each call checks its arguments as libsodium's wrapper does, in the same
// order and with the same words, so a wrong argument is refused the same way
// on a phone as in a browser. `parity.ts` holds the two side by side.
import type sodium from 'libsodium-wrappers-sumo';

type Sodium = typeof sodium;

/**
 * The native module, as `NativeWikistowSodium.ts` declares it, with its bytes
 * named for what they are. A method that makes bytes writes them into `out`.
 */
export interface Native {
  version(): string;
  randombytes(out: Uint8Array): void;
  pwhash(
    out: Uint8Array,
    password: Uint8Array,
    salt: Uint8Array,
    opsLimit: number,
    memLimit: number,
    algorithm: number,
  ): boolean;
  aeadEncrypt(
    out: Uint8Array,
    message: Uint8Array,
    additionalData: Uint8Array,
    nonce: Uint8Array,
    key: Uint8Array,
  ): boolean;
  aeadDecrypt(
    out: Uint8Array,
    ciphertext: Uint8Array,
    additionalData: Uint8Array,
    nonce: Uint8Array,
    key: Uint8Array,
  ): boolean;
  generichash(out: Uint8Array, message: Uint8Array, key: Uint8Array): boolean;
  generichashInit(key: Uint8Array, hashLength: number): number;
  generichashUpdate(state: number, chunk: Uint8Array): boolean;
  generichashFinal(state: number, out: Uint8Array): boolean;
  signKeypair(publicKey: Uint8Array, secretKey: Uint8Array): boolean;
  signSeedKeypair(publicKey: Uint8Array, secretKey: Uint8Array, seed: Uint8Array): boolean;
  signDetached(signature: Uint8Array, message: Uint8Array, secretKey: Uint8Array): boolean;
  signVerifyDetached(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean;
  signSecretKeyToSeed(seed: Uint8Array, secretKey: Uint8Array): boolean;
  boxKeypair(publicKey: Uint8Array, secretKey: Uint8Array): boolean;
  boxSeal(out: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean;
  boxSealOpen(
    out: Uint8Array,
    ciphertext: Uint8Array,
    publicKey: Uint8Array,
    secretKey: Uint8Array,
  ): boolean;
  scalarmult(out: Uint8Array, scalar: Uint8Array, point: Uint8Array): boolean;
  scalarmultBase(out: Uint8Array, scalar: Uint8Array): boolean;
  isValidPoint(point: Uint8Array): boolean;
  kdfDeriveFromKey(
    out: Uint8Array,
    idLow: number,
    idHigh: number,
    context: Uint8Array,
    key: Uint8Array,
  ): boolean;
}

/** The libsodium calls that go to the native module. Everything else stays JavaScript. */
export const BOUND = [
  'randombytes_buf',
  'crypto_pwhash',
  'crypto_aead_xchacha20poly1305_ietf_keygen',
  'crypto_aead_xchacha20poly1305_ietf_encrypt',
  'crypto_aead_xchacha20poly1305_ietf_decrypt',
  'crypto_generichash',
  'crypto_generichash_init',
  'crypto_generichash_update',
  'crypto_generichash_final',
  'crypto_sign_keypair',
  'crypto_sign_seed_keypair',
  'crypto_sign_detached',
  'crypto_sign_verify_detached',
  'crypto_sign_ed25519_sk_to_seed',
  'crypto_box_keypair',
  'crypto_box_seal',
  'crypto_box_seal_open',
  'crypto_scalarmult',
  'crypto_scalarmult_base',
  'crypto_core_ed25519_is_valid_point',
  'crypto_kdf_derive_from_key',
] as const satisfies readonly (keyof Sodium)[];

export type BoundName = (typeof BOUND)[number];

const NONE = new Uint8Array(0);
const utf8 = new TextEncoder();

// libsodium's wrapper throws a TypeError for an argument it won't take and an
// Error for a call libsodium refused.
function wrongArgument(message: string): never {
  throw new TypeError(message);
}

function refused(message: string): never {
  throw new Error(message);
}

function given(value: unknown, name: string): void {
  if (value == null) wrongArgument(`${name} cannot be null or undefined`);
}

/** Bytes as given, or a string's UTF-8. */
function bytes(value: unknown, name: string): Uint8Array {
  given(value, name);
  if (value instanceof Uint8Array) return value;
  if (typeof value === 'string') return utf8.encode(value);
  return wrongArgument(`unsupported input type for ${name}`);
}

function bytesOrNone(value: unknown, name: string): Uint8Array {
  return value == null ? NONE : bytes(value, name);
}

function sized(value: unknown, name: string, length: number): Uint8Array {
  const found = bytes(value, name);
  if (found.length !== length) wrongArgument(`invalid ${name} length`);
  return found;
}

function atLeast(value: unknown, name: string, length: number): Uint8Array {
  const found = bytes(value, name);
  if (found.length < length) wrongArgument(`${name} is too short`);
  return found;
}

/** A whole number from 0 to 2^31 - 1, which is what libsodium's wrapper takes. */
function count(value: unknown, name: string): number {
  given(value, name);
  if (typeof value !== 'number' || (value | 0) !== value || value < 0) {
    wrongArgument(`${name} must be an unsigned integer`);
  }
  return value;
}

const FORMATS = ['uint8array', 'text', 'hex', 'base64'];

function checkFormat(format: unknown): void {
  if (!format) return;
  if (typeof format !== 'string') {
    wrongArgument('When defined, the output format must be a string');
  }
  if (!FORMATS.includes(format)) refused(`${format} is not a supported output format`);
}

/**
 * The JavaScript libsodium with the calls in `BOUND` answered by `native`.
 * `js` still does everything else, and turns results into text when a call
 * asks for hex or base64.
 */
export function withNative(js: Sodium, native: Native): Sodium {
  const format = (result: Uint8Array, wanted: unknown): Uint8Array | string => {
    if (!wanted || wanted === 'uint8array') return result;
    if (wanted === 'text') return js.to_string(result);
    if (wanted === 'hex') return js.to_hex(result);
    return js.to_base64(result, js.base64_variants.URLSAFE_NO_PADDING);
  };

  const keyPair = (
    publicKey: Uint8Array,
    privateKey: Uint8Array,
    keyType: string,
    wanted: unknown,
  ) => ({
    publicKey: format(publicKey, wanted),
    privateKey: format(privateKey, wanted),
    keyType,
  });

  const AEAD_TAG = js.crypto_aead_xchacha20poly1305_ietf_ABYTES;
  const AEAD_NONCE = js.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
  const AEAD_KEY = js.crypto_aead_xchacha20poly1305_ietf_KEYBYTES;

  const calls: Record<BoundName, (...args: never[]) => unknown> = {
    randombytes_buf(length: unknown, wanted?: unknown) {
      checkFormat(wanted);
      const out = new Uint8Array(count(length, 'length'));
      native.randombytes(out);
      return format(out, wanted);
    },

    crypto_pwhash(
      keyLength: unknown,
      password: unknown,
      salt: unknown,
      opsLimit: unknown,
      memLimit: unknown,
      algorithm: unknown,
      wanted?: unknown,
    ) {
      checkFormat(wanted);
      const out = new Uint8Array(count(keyLength, 'keyLength'));
      const secret = bytes(password, 'password');
      const grains = sized(salt, 'salt', js.crypto_pwhash_SALTBYTES);
      const ops = count(opsLimit, 'opsLimit');
      const memory = count(memLimit, 'memLimit');
      const which = count(algorithm, 'algorithm');
      if (!native.pwhash(out, secret, grains, ops, memory, which)) refused('invalid usage');
      return format(out, wanted);
    },

    crypto_aead_xchacha20poly1305_ietf_keygen(wanted?: unknown) {
      checkFormat(wanted);
      const out = new Uint8Array(AEAD_KEY);
      native.randombytes(out);
      return format(out, wanted);
    },

    crypto_aead_xchacha20poly1305_ietf_encrypt(
      message: unknown,
      additionalData: unknown,
      secretNonce: unknown,
      publicNonce: unknown,
      key: unknown,
      wanted?: unknown,
    ) {
      checkFormat(wanted);
      const plain = bytes(message, 'message');
      const bound = bytesOrNone(additionalData, 'additional_data');
      // Never used by this cipher, but read, as libsodium's wrapper reads it.
      bytesOrNone(secretNonce, 'secret_nonce');
      const nonce = sized(publicNonce, 'public_nonce', AEAD_NONCE);
      const secret = sized(key, 'key', AEAD_KEY);
      const out = new Uint8Array(plain.length + AEAD_TAG);
      if (!native.aeadEncrypt(out, plain, bound, nonce, secret)) refused('invalid usage');
      return format(out, wanted);
    },

    crypto_aead_xchacha20poly1305_ietf_decrypt(
      secretNonce: unknown,
      ciphertext: unknown,
      additionalData: unknown,
      publicNonce: unknown,
      key: unknown,
      wanted?: unknown,
    ) {
      checkFormat(wanted);
      bytesOrNone(secretNonce, 'secret_nonce');
      const sealed = atLeast(ciphertext, 'ciphertext', AEAD_TAG);
      const bound = bytesOrNone(additionalData, 'additional_data');
      const nonce = sized(publicNonce, 'public_nonce', AEAD_NONCE);
      const secret = sized(key, 'key', AEAD_KEY);
      const out = new Uint8Array(sealed.length - AEAD_TAG);
      if (!native.aeadDecrypt(out, sealed, bound, nonce, secret)) {
        refused('ciphertext cannot be decrypted using that key');
      }
      return format(out, wanted);
    },

    crypto_generichash(hashLength: unknown, message: unknown, key?: unknown, wanted?: unknown) {
      checkFormat(wanted);
      const out = new Uint8Array(count(hashLength, 'hash_length'));
      const input = bytes(message, 'message');
      const secret = bytesOrNone(key, 'key');
      if (!native.generichash(out, input, secret)) refused('invalid usage');
      return format(out, wanted);
    },

    // The state is a number here as it is in libsodium's wrapper: there an
    // address, here the native module's own count of hashes begun.
    crypto_generichash_init(key: unknown, hashLength: unknown, wanted?: unknown) {
      // Never used, but checked, as libsodium's wrapper checks it.
      checkFormat(wanted);
      const secret = bytesOrNone(key, 'key');
      const state = native.generichashInit(secret, count(hashLength, 'hash_length'));
      if (state === 0) refused('invalid usage');
      return state;
    },

    crypto_generichash_update(state: unknown, chunk: unknown, wanted?: unknown) {
      checkFormat(wanted);
      given(state, 'state_address');
      const input = bytes(chunk, 'message_chunk');
      if (typeof state !== 'number' || !native.generichashUpdate(state, input)) {
        refused('invalid usage');
      }
    },

    crypto_generichash_final(state: unknown, hashLength: unknown, wanted?: unknown) {
      checkFormat(wanted);
      given(state, 'state_address');
      const out = new Uint8Array(count(hashLength, 'hash_length'));
      if (typeof state !== 'number' || !native.generichashFinal(state, out)) {
        refused('invalid usage');
      }
      return format(out, wanted);
    },

    crypto_sign_keypair(wanted?: unknown) {
      checkFormat(wanted);
      const publicKey = new Uint8Array(js.crypto_sign_PUBLICKEYBYTES);
      const privateKey = new Uint8Array(js.crypto_sign_SECRETKEYBYTES);
      if (!native.signKeypair(publicKey, privateKey)) refused('internal error');
      return keyPair(publicKey, privateKey, 'ed25519', wanted);
    },

    crypto_sign_seed_keypair(seed: unknown, wanted?: unknown) {
      checkFormat(wanted);
      const from = sized(seed, 'seed', js.crypto_sign_SEEDBYTES);
      const publicKey = new Uint8Array(js.crypto_sign_PUBLICKEYBYTES);
      const privateKey = new Uint8Array(js.crypto_sign_SECRETKEYBYTES);
      if (!native.signSeedKeypair(publicKey, privateKey, from)) refused('invalid usage');
      return keyPair(publicKey, privateKey, 'ed25519', wanted);
    },

    crypto_sign_detached(message: unknown, privateKey: unknown, wanted?: unknown) {
      checkFormat(wanted);
      const input = bytes(message, 'message');
      const secret = sized(privateKey, 'privateKey', js.crypto_sign_SECRETKEYBYTES);
      const out = new Uint8Array(js.crypto_sign_BYTES);
      if (!native.signDetached(out, input, secret)) refused('invalid usage');
      return format(out, wanted);
    },

    crypto_sign_verify_detached(signature: unknown, message: unknown, publicKey: unknown) {
      const signed = sized(signature, 'signature', js.crypto_sign_BYTES);
      const input = bytes(message, 'message');
      const open = sized(publicKey, 'publicKey', js.crypto_sign_PUBLICKEYBYTES);
      return native.signVerifyDetached(signed, input, open);
    },

    crypto_sign_ed25519_sk_to_seed(privateKey: unknown, wanted?: unknown) {
      checkFormat(wanted);
      const secret = sized(privateKey, 'privateKey', js.crypto_sign_SECRETKEYBYTES);
      const out = new Uint8Array(js.crypto_sign_SEEDBYTES);
      if (!native.signSecretKeyToSeed(out, secret)) refused('invalid key');
      return format(out, wanted);
    },

    crypto_box_keypair(wanted?: unknown) {
      checkFormat(wanted);
      const publicKey = new Uint8Array(js.crypto_box_PUBLICKEYBYTES);
      const privateKey = new Uint8Array(js.crypto_box_SECRETKEYBYTES);
      if (!native.boxKeypair(publicKey, privateKey)) refused('internal error');
      return keyPair(publicKey, privateKey, 'x25519', wanted);
    },

    crypto_box_seal(message: unknown, publicKey: unknown, wanted?: unknown) {
      checkFormat(wanted);
      const plain = bytes(message, 'message');
      const open = sized(publicKey, 'publicKey', js.crypto_box_PUBLICKEYBYTES);
      const out = new Uint8Array(plain.length + js.crypto_box_SEALBYTES);
      if (!native.boxSeal(out, plain, open)) refused('invalid usage');
      return format(out, wanted);
    },

    crypto_box_seal_open(
      ciphertext: unknown,
      publicKey: unknown,
      privateKey: unknown,
      wanted?: unknown,
    ) {
      checkFormat(wanted);
      const sealed = atLeast(ciphertext, 'ciphertext', js.crypto_box_SEALBYTES);
      const open = sized(publicKey, 'publicKey', js.crypto_box_PUBLICKEYBYTES);
      const secret = sized(privateKey, 'privateKey', js.crypto_box_SECRETKEYBYTES);
      const out = new Uint8Array(sealed.length - js.crypto_box_SEALBYTES);
      if (!native.boxSealOpen(out, sealed, open, secret)) {
        refused('incorrect key pair for the given ciphertext');
      }
      return format(out, wanted);
    },

    crypto_scalarmult(privateKey: unknown, publicKey: unknown, wanted?: unknown) {
      checkFormat(wanted);
      const secret = sized(privateKey, 'privateKey', js.crypto_scalarmult_SCALARBYTES);
      const open = sized(publicKey, 'publicKey', js.crypto_scalarmult_BYTES);
      const out = new Uint8Array(js.crypto_scalarmult_BYTES);
      if (!native.scalarmult(out, secret, open)) refused('weak public key');
      return format(out, wanted);
    },

    crypto_scalarmult_base(privateKey: unknown, wanted?: unknown) {
      checkFormat(wanted);
      const secret = sized(privateKey, 'privateKey', js.crypto_scalarmult_SCALARBYTES);
      const out = new Uint8Array(js.crypto_scalarmult_BYTES);
      if (!native.scalarmultBase(out, secret)) refused('unknown error');
      return format(out, wanted);
    },

    crypto_core_ed25519_is_valid_point(point: unknown, wanted?: unknown) {
      checkFormat(wanted);
      return native.isValidPoint(sized(point, 'repr', js.crypto_core_ed25519_BYTES));
    },

    crypto_kdf_derive_from_key(
      subkeyLength: unknown,
      subkeyId: unknown,
      context: unknown,
      key: unknown,
      wanted?: unknown,
    ) {
      checkFormat(wanted);
      const out = new Uint8Array(count(subkeyLength, 'subkey_len'));
      given(subkeyId, 'subkey_id');
      // 64 bits, which a JavaScript number can't hold: low and high halves.
      let low = 0;
      let high = 0;
      if (typeof subkeyId === 'bigint' && subkeyId >= BigInt(0)) {
        const upper = subkeyId >> BigInt(32);
        if (upper > BigInt(0xffff_ffff)) wrongArgument('subkey_id cannot be more than 64 bits');
        high = Number(upper);
        low = Number(subkeyId & BigInt(0xffff_ffff));
      } else if (typeof subkeyId === 'number' && (subkeyId | 0) === subkeyId && subkeyId >= 0) {
        low = subkeyId;
      } else {
        wrongArgument('subkey_id must be an unsigned integer or bigint');
      }
      if (typeof context !== 'string') wrongArgument('ctx must be a string');
      const named = sized(context, 'ctx', js.crypto_kdf_CONTEXTBYTES);
      const secret = sized(key, 'key', js.crypto_kdf_KEYBYTES);
      // libsodium's wrapper returns whatever was in memory when libsodium
      // refuses the subkey's length. Refusing here is the one difference.
      if (!native.kdfDeriveFromKey(out, low, high, named, secret)) refused('invalid usage');
      return format(out, wanted);
    },
  };

  // The casts say what the parity tests check: each of these is called as
  // libsodium's own is, and answers as it does.
  return { ...js, ...(calls as unknown as Pick<Sodium, BoundName>) };
}
