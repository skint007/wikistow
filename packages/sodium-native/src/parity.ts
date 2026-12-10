// Holds the native calls against libsodium's own JavaScript: the same input
// to both, and the same bytes or the same refusal back. The phone app runs
// this on the device, where the native module is the real one
// (`apps/mobile/src/checks.ts`). The unit tests run it in Node against a
// stand-in, and break the stand-in one method at a time to show that each
// break is noticed.
import type sodium from 'libsodium-wrappers-sumo';
import type { BoundName } from './bound.ts';

type Sodium = typeof sodium;

/** One call, made the same way on each libsodium. */
export interface ParityCase {
  /** The bound call this case is about. */
  call: BoundName;
  name: string;
  run: (sodium: Sodium) => unknown;
}

/** Bytes that differ from place to place and from one `seed` to the next. */
function pattern(length: number, seed: number): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (index * 31 + seed * 7 + (index >> 8)) & 0xff);
}

/** A copy with one bit changed. */
function changed(bytes: Uint8Array, at = 0): Uint8Array {
  const copy = bytes.slice();
  copy[at] = (copy[at] ?? 0) ^ 1;
  return copy;
}

const HEX = '0123456789abcdef';

function hex(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += HEX.charAt(byte >> 4) + HEX.charAt(byte & 15);
  return text;
}

/** A result as text, so that two can be compared and a difference printed. */
function shown(value: unknown): string {
  if (value instanceof Uint8Array) return `bytes ${value.length} ${hex(value)}`;
  if (value !== null && typeof value === 'object') {
    const fields = Object.entries(value).map(([key, held]) => `${key}: ${shown(held)}`);
    return `{ ${fields.join(', ')} }`;
  }
  return `${typeof value} ${String(value)}`;
}

/** What a call came to: what it gave, or how it refused. */
function outcome(run: () => unknown): string {
  try {
    return `gave ${shown(run())}`;
  } catch (error) {
    return error instanceof Error ? `threw ${error.name}: ${error.message}` : 'threw something';
  }
}

const short = (text: string) => (text.length > 120 ? `${text.slice(0, 120)}…` : text);

/**
 * The cases, built from `js`, the libsodium taken as right. Nothing here asks
 * libsodium for something it stops the program over rather than refuse, such
 * as a hash of 65 bytes from `crypto_generichash_final`: see `ownProblems`.
 */
export function parityCases(js: Sodium): ParityCase[] {
  const cases: ParityCase[] = [];
  const add = (call: BoundName, name: string, run: (sodium: Sodium) => unknown) =>
    cases.push({ call, name: `${call} ${name}`, run });
  // For arguments of the wrong type, which the types would otherwise refuse.
  const any = (value: unknown) => value as never;
  // For one argument more than a call is declared with.
  const loosely = (call: unknown) => call as (...args: unknown[]) => unknown;

  const sizes = [0, 1, 64, 65, 1000, 4097];
  const key = pattern(32, 1);
  const nonce = pattern(24, 2);
  const data = pattern(40, 3);

  // Random bytes: what can be compared is their shape and the refusals.
  add('randombytes_buf', 'of no bytes', (s) => s.randombytes_buf(0));
  add('randombytes_buf', 'length', (s) => s.randombytes_buf(24).length);
  add('randombytes_buf', 'as hex', (s) => s.randombytes_buf(8, 'hex').length);
  add('randombytes_buf', 'of -1 bytes', (s) => s.randombytes_buf(-1));
  add('randombytes_buf', 'of 1.5 bytes', (s) => s.randombytes_buf(1.5));
  add('randombytes_buf', 'of null', (s) => s.randombytes_buf(any(null)));
  add('randombytes_buf', 'unknown format', (s) => s.randombytes_buf(8, any('nope')));
  add('randombytes_buf', 'format not text', (s) => s.randombytes_buf(8, any(5)));
  add('crypto_aead_xchacha20poly1305_ietf_keygen', 'length', (s) => {
    return s.crypto_aead_xchacha20poly1305_ietf_keygen().length;
  });
  add('crypto_aead_xchacha20poly1305_ietf_keygen', 'as base64', (s) => {
    return s.crypto_aead_xchacha20poly1305_ietf_keygen('base64').length;
  });

  // The passphrase key, at the lowest limits so that JavaScript keeps up.
  const salt = pattern(js.crypto_pwhash_SALTBYTES, 4);
  const ops = js.crypto_pwhash_OPSLIMIT_MIN;
  const mem = js.crypto_pwhash_MEMLIMIT_MIN;
  const argon2id = js.crypto_pwhash_ALG_ARGON2ID13;
  const pwhash = (name: string, run: (sodium: Sodium) => unknown) =>
    add('crypto_pwhash', name, run);
  for (const length of [16, 32, 64]) {
    pwhash(`of ${length} bytes`, (s) => {
      return s.crypto_pwhash(length, 'correct horse', salt, ops, mem, argon2id);
    });
  }
  pwhash('password as bytes', (s) => s.crypto_pwhash(32, pattern(20, 5), salt, ops, mem, argon2id));
  pwhash('password not ASCII', (s) => s.crypto_pwhash(32, 'pässwörd 🔑', salt, ops, mem, argon2id));
  pwhash('empty password', (s) => s.crypto_pwhash(32, '', salt, ops, mem, argon2id));
  pwhash('more work', (s) => s.crypto_pwhash(32, 'correct horse', salt, 2, mem * 4, argon2id));
  pwhash('Argon2i', (s) => {
    return s.crypto_pwhash(32, 'correct horse', salt, 3, mem, s.crypto_pwhash_ALG_ARGON2I13);
  });
  pwhash('as hex', (s) => s.crypto_pwhash(32, 'correct horse', salt, ops, mem, argon2id, 'hex'));
  pwhash('salt too short', (s) => {
    return s.crypto_pwhash(32, 'correct horse', salt.subarray(1), ops, mem, argon2id);
  });
  pwhash('no salt', (s) => s.crypto_pwhash(32, 'correct horse', any(null), ops, mem, argon2id));
  pwhash('no password', (s) => s.crypto_pwhash(32, any(null), salt, ops, mem, argon2id));
  pwhash('no work', (s) => s.crypto_pwhash(32, 'correct horse', salt, 0, mem, argon2id));
  pwhash('too little memory', (s) => s.crypto_pwhash(32, 'correct horse', salt, ops, 1, argon2id));
  pwhash('unknown algorithm', (s) => s.crypto_pwhash(32, 'correct horse', salt, ops, mem, 99));
  pwhash('key too short', (s) => s.crypto_pwhash(8, 'correct horse', salt, ops, mem, argon2id));
  pwhash('key of -1 bytes', (s) => s.crypto_pwhash(-1, 'correct horse', salt, ops, mem, argon2id));
  pwhash('work of 1.5', (s) => s.crypto_pwhash(32, 'correct horse', salt, 1.5, mem, argon2id));

  // Sealing and opening.
  const encrypt = 'crypto_aead_xchacha20poly1305_ietf_encrypt';
  const decrypt = 'crypto_aead_xchacha20poly1305_ietf_decrypt';
  for (const size of sizes) {
    const message = pattern(size, 6);
    add(encrypt, `${size} bytes`, (s) => s[encrypt](message, data, null, nonce, key));
    const sealed = js[encrypt](message, data, null, nonce, key);
    add(decrypt, `${size} bytes`, (s) => s[decrypt](null, sealed, data, nonce, key));
  }
  const message = pattern(100, 7);
  const sealed = js[encrypt](message, data, null, nonce, key);
  add(encrypt, 'no additional data', (s) => s[encrypt](message, null, null, nonce, key));
  add(encrypt, 'empty additional data', (s) => {
    return s[encrypt](message, new Uint8Array(0), null, nonce, key);
  });
  add(encrypt, 'additional data as text', (s) => s[encrypt](message, 'bound to', null, nonce, key));
  add(encrypt, 'message as text', (s) => s[encrypt]('a message, ✓', data, null, nonce, key));
  add(encrypt, 'a secret nonce given', (s) => s[encrypt](message, data, 'unused', nonce, key));
  add(encrypt, 'a view into a larger buffer', (s) => {
    return s[encrypt](pattern(300, 8).subarray(100, 200), data, null, nonce, key);
  });
  add(encrypt, 'as hex', (s) => s[encrypt](message, data, null, nonce, key, 'hex'));
  add(encrypt, 'nonce too short', (s) => s[encrypt](message, data, null, nonce.subarray(1), key));
  add(encrypt, 'key too long', (s) => s[encrypt](message, data, null, nonce, pattern(33, 1)));
  add(encrypt, 'no message', (s) => s[encrypt](any(null), data, null, nonce, key));
  add(encrypt, 'no key', (s) => s[encrypt](message, data, null, nonce, any(null)));
  add(encrypt, 'message a number', (s) => s[encrypt](any(5), data, null, nonce, key));
  add(decrypt, 'no additional data', (s) => {
    return s[decrypt](null, js[encrypt](message, null, null, nonce, key), null, nonce, key);
  });
  add(decrypt, 'as text', (s) => {
    const text = js[encrypt]('a message, ✓', data, null, nonce, key);
    return s[decrypt](null, text, data, nonce, key, 'text');
  });
  add(decrypt, 'changed ciphertext', (s) => s[decrypt](null, changed(sealed), data, nonce, key));
  add(decrypt, 'changed tag', (s) => {
    return s[decrypt](null, changed(sealed, sealed.length - 1), data, nonce, key);
  });
  add(decrypt, 'changed additional data', (s) => {
    return s[decrypt](null, sealed, changed(data), nonce, key);
  });
  add(decrypt, 'missing additional data', (s) => s[decrypt](null, sealed, null, nonce, key));
  add(decrypt, 'another key', (s) => s[decrypt](null, sealed, data, nonce, changed(key)));
  add(decrypt, 'another nonce', (s) => s[decrypt](null, sealed, data, changed(nonce), key));
  add(decrypt, 'cut short', (s) => s[decrypt](null, sealed.subarray(0, 15), data, nonce, key));
  add(decrypt, 'a tag of zeros', (s) => s[decrypt](null, new Uint8Array(16), data, nonce, key));
  add(decrypt, 'nonce too long', (s) => s[decrypt](null, sealed, data, pattern(25, 2), key));
  add(decrypt, 'key too short', (s) => s[decrypt](null, sealed, data, nonce, key.subarray(1)));
  add(decrypt, 'no ciphertext', (s) => s[decrypt](null, any(null), data, nonce, key));

  // Hashing, in one call.
  const hash = (name: string, run: (sodium: Sodium) => unknown) =>
    add('crypto_generichash', name, run);
  for (const length of [1, 16, 32, 64]) {
    hash(`of ${length} bytes`, (s) => s.crypto_generichash(length, message, null));
  }
  for (const size of sizes) {
    hash(`over ${size} bytes`, (s) => s.crypto_generichash(32, pattern(size, 9), null));
  }
  hash('with a key', (s) => s.crypto_generichash(32, message, key));
  hash('with a 64-byte key', (s) => s.crypto_generichash(32, message, pattern(64, 10)));
  hash('with a key as text', (s) => s.crypto_generichash(32, message, 'a key in text'));
  hash('with an empty key', (s) => s.crypto_generichash(32, message, new Uint8Array(0)));
  hash('over text', (s) => s.crypto_generichash(32, 'hashed text, ✓', null));
  hash('as hex', (s) => s.crypto_generichash(32, message, null, 'hex'));
  hash('of no bytes', (s) => s.crypto_generichash(0, message, null));
  hash('of 65 bytes', (s) => s.crypto_generichash(65, message, null));
  hash('key too long', (s) => s.crypto_generichash(32, message, pattern(65, 10)));
  hash('length as text', (s) => s.crypto_generichash(any('32'), message, null));
  hash('no message', (s) => s.crypto_generichash(32, any(null), null));

  // Hashing bytes that arrive in pieces. Each case names the call it leans on.
  const pieces = [0, 1, 127, 128, 129, 300, 5000].map((size, index) => pattern(size, 11 + index));
  const streamed = (s: Sodium, secret: Uint8Array | null, length: number, last = length) => {
    const state = s.crypto_generichash_init(secret, length);
    for (const piece of pieces) s.crypto_generichash_update(state, piece);
    return s.crypto_generichash_final(state, last);
  };
  add('crypto_generichash_init', 'no key', (s) => streamed(s, null, 32));
  add('crypto_generichash_init', 'with a key', (s) => streamed(s, key, 32));
  add('crypto_generichash_init', 'of 64 bytes', (s) => streamed(s, null, 64));
  add('crypto_generichash_init', 'of no bytes', (s) => s.crypto_generichash_init(null, 0));
  add('crypto_generichash_init', 'of 65 bytes', (s) => s.crypto_generichash_init(null, 65));
  add('crypto_generichash_init', 'key too long', (s) => {
    return s.crypto_generichash_init(pattern(65, 10), 32);
  });
  add('crypto_generichash_init', 'length as text', (s) => {
    return s.crypto_generichash_init(null, any('32'));
  });
  add('crypto_generichash_update', 'one byte at a time', (s) => {
    const state = s.crypto_generichash_init(null, 32);
    for (const byte of pattern(300, 18)) s.crypto_generichash_update(state, Uint8Array.of(byte));
    return s.crypto_generichash_final(state, 32);
  });
  add('crypto_generichash_update', 'text', (s) => {
    const state = s.crypto_generichash_init(null, 32);
    s.crypto_generichash_update(state, 'hashed ');
    s.crypto_generichash_update(state, 'text, ✓');
    return s.crypto_generichash_final(state, 32);
  });
  add('crypto_generichash_update', 'two hashes at once', (s) => {
    const first = s.crypto_generichash_init(null, 32);
    const second = s.crypto_generichash_init(key, 32);
    for (const piece of pieces) {
      s.crypto_generichash_update(first, piece);
      s.crypto_generichash_update(second, changed(piece.length > 0 ? piece : Uint8Array.of(0)));
    }
    return [s.crypto_generichash_final(first, 32), s.crypto_generichash_final(second, 32)];
  });
  add('crypto_generichash_update', 'no piece', (s) => {
    const state = s.crypto_generichash_init(null, 32);
    try {
      return s.crypto_generichash_update(state, any(null));
    } finally {
      s.crypto_generichash_final(state, 32);
    }
  });
  add('crypto_generichash_final', 'nothing hashed', (s) => {
    return s.crypto_generichash_final(s.crypto_generichash_init(null, 32), 32);
  });
  add('crypto_generichash_final', 'longer than begun', (s) => streamed(s, null, 32, 64));
  add('crypto_generichash_final', 'shorter than begun', (s) => streamed(s, null, 64, 16));
  add('crypto_generichash_final', 'as hex', (s) => {
    return s.crypto_generichash_final(s.crypto_generichash_init(null, 32), 32, 'hex');
  });

  // Signing. Ed25519 signs the same way each time, so signatures compare.
  const seed = pattern(js.crypto_sign_SEEDBYTES, 20);
  const signer = js.crypto_sign_seed_keypair(seed);
  const signature = js.crypto_sign_detached(message, signer.privateKey);
  add('crypto_sign_keypair', 'shape', (s) => {
    const pair = s.crypto_sign_keypair();
    return [pair.publicKey.length, pair.privateKey.length, pair.keyType, Object.keys(pair)];
  });
  add('crypto_sign_keypair', 'as hex', (s) => {
    const pair = s.crypto_sign_keypair('hex');
    return [pair.publicKey.length, pair.privateKey.length, pair.keyType];
  });
  add('crypto_sign_seed_keypair', 'from a seed', (s) => s.crypto_sign_seed_keypair(seed));
  add('crypto_sign_seed_keypair', 'as base64', (s) => s.crypto_sign_seed_keypair(seed, 'base64'));
  add('crypto_sign_seed_keypair', 'seed too short', (s) => {
    return s.crypto_sign_seed_keypair(seed.subarray(1));
  });
  add('crypto_sign_seed_keypair', 'no seed', (s) => s.crypto_sign_seed_keypair(any(null)));
  for (const size of sizes) {
    add('crypto_sign_detached', `${size} bytes`, (s) => {
      return s.crypto_sign_detached(pattern(size, 21), signer.privateKey);
    });
  }
  add('crypto_sign_detached', 'text', (s) =>
    s.crypto_sign_detached('signed, ✓', signer.privateKey),
  );
  add('crypto_sign_detached', 'as hex', (s) => {
    return s.crypto_sign_detached(message, signer.privateKey, 'hex');
  });
  add('crypto_sign_detached', 'key too short', (s) => {
    return s.crypto_sign_detached(message, signer.privateKey.subarray(1));
  });
  add('crypto_sign_detached', 'the public key as the key', (s) => {
    return s.crypto_sign_detached(message, signer.publicKey);
  });
  const verify = (name: string, run: (sodium: Sodium) => unknown) =>
    add('crypto_sign_verify_detached', name, run);
  verify('right', (s) => s.crypto_sign_verify_detached(signature, message, signer.publicKey));
  verify('text', (s) => {
    const signed = js.crypto_sign_detached('signed, ✓', signer.privateKey);
    return s.crypto_sign_verify_detached(signed, 'signed, ✓', signer.publicKey);
  });
  verify('empty message', (s) => {
    const signed = js.crypto_sign_detached(new Uint8Array(0), signer.privateKey);
    return s.crypto_sign_verify_detached(signed, new Uint8Array(0), signer.publicKey);
  });
  verify('changed message', (s) => {
    return s.crypto_sign_verify_detached(signature, changed(message), signer.publicKey);
  });
  verify('changed signature', (s) => {
    return s.crypto_sign_verify_detached(changed(signature), message, signer.publicKey);
  });
  verify('changed end of signature', (s) => {
    return s.crypto_sign_verify_detached(changed(signature, 63), message, signer.publicKey);
  });
  verify("another person's key", (s) => {
    const other = js.crypto_sign_seed_keypair(pattern(32, 22)).publicKey;
    return s.crypto_sign_verify_detached(signature, message, other);
  });
  verify('a key of zeros', (s) => {
    return s.crypto_sign_verify_detached(signature, message, new Uint8Array(32));
  });
  verify('signature too short', (s) => {
    return s.crypto_sign_verify_detached(signature.subarray(1), message, signer.publicKey);
  });
  verify('key too long', (s) => {
    return s.crypto_sign_verify_detached(signature, message, pattern(33, 22));
  });
  verify('no message', (s) => {
    return s.crypto_sign_verify_detached(signature, any(null), signer.publicKey);
  });
  add('crypto_sign_ed25519_sk_to_seed', 'back to the seed', (s) => {
    return s.crypto_sign_ed25519_sk_to_seed(signer.privateKey);
  });
  add('crypto_sign_ed25519_sk_to_seed', 'as hex', (s) => {
    return s.crypto_sign_ed25519_sk_to_seed(signer.privateKey, 'hex');
  });
  add('crypto_sign_ed25519_sk_to_seed', 'key too short', (s) => {
    return s.crypto_sign_ed25519_sk_to_seed(signer.privateKey.subarray(1));
  });

  // Sealing to a person. A seal is different each time, so what compares is
  // its length here, and whether each libsodium opens the other's below.
  const reader = js.crypto_box_seed_keypair(pattern(32, 23));
  const other = js.crypto_box_seed_keypair(pattern(32, 24));
  const letter = js.crypto_box_seal(message, reader.publicKey);
  add('crypto_box_keypair', 'shape', (s) => {
    const pair = s.crypto_box_keypair();
    return [pair.publicKey.length, pair.privateKey.length, pair.keyType, Object.keys(pair)];
  });
  // 32 bytes is a content key, which is what the client library seals.
  for (const size of [32, ...sizes]) {
    add('crypto_box_seal', `${size} bytes`, (s) => {
      const sealed = s.crypto_box_seal(pattern(size, 25), reader.publicKey);
      // Opened by JavaScript either way, so what compares is the message.
      return js.crypto_box_seal_open(sealed, reader.publicKey, reader.privateKey);
    });
  }
  add('crypto_box_seal', 'text, as hex', (s) => {
    return s.crypto_box_seal('sealed, ✓', reader.publicKey, 'hex').length;
  });
  add('crypto_box_seal', 'key too short', (s) => {
    return s.crypto_box_seal(message, reader.publicKey.subarray(1));
  });
  add('crypto_box_seal', 'no message', (s) => s.crypto_box_seal(any(null), reader.publicKey));
  const open = (name: string, run: (sodium: Sodium) => unknown) =>
    add('crypto_box_seal_open', name, run);
  open('right', (s) => s.crypto_box_seal_open(letter, reader.publicKey, reader.privateKey));
  open('empty message', (s) => {
    const empty = js.crypto_box_seal(new Uint8Array(0), reader.publicKey);
    return s.crypto_box_seal_open(empty, reader.publicKey, reader.privateKey);
  });
  open('as text', (s) => {
    const text = js.crypto_box_seal('sealed, ✓', reader.publicKey);
    return s.crypto_box_seal_open(text, reader.publicKey, reader.privateKey, 'text');
  });
  open("another person's keys", (s) => {
    return s.crypto_box_seal_open(letter, other.publicKey, other.privateKey);
  });
  open('keys of two people', (s) => {
    return s.crypto_box_seal_open(letter, reader.publicKey, other.privateKey);
  });
  open('changed', (s) => {
    return s.crypto_box_seal_open(changed(letter, 60), reader.publicKey, reader.privateKey);
  });
  open('cut short', (s) => {
    return s.crypto_box_seal_open(letter.subarray(0, 47), reader.publicKey, reader.privateKey);
  });
  open('zeros', (s) => {
    return s.crypto_box_seal_open(new Uint8Array(48), reader.publicKey, reader.privateKey);
  });
  open('secret key too short', (s) => {
    return s.crypto_box_seal_open(letter, reader.publicKey, reader.privateKey.subarray(1));
  });

  // Curve arithmetic.
  add('crypto_scalarmult', 'two people', (s) => {
    return s.crypto_scalarmult(reader.privateKey, other.publicKey);
  });
  add('crypto_scalarmult', 'the other way', (s) => {
    return s.crypto_scalarmult(other.privateKey, reader.publicKey);
  });
  add('crypto_scalarmult', 'as hex', (s) => {
    return s.crypto_scalarmult(reader.privateKey, other.publicKey, 'hex');
  });
  add('crypto_scalarmult', 'a point of zeros', (s) => {
    return s.crypto_scalarmult(reader.privateKey, new Uint8Array(32));
  });
  add('crypto_scalarmult', 'a point of low order', (s) => {
    return s.crypto_scalarmult(reader.privateKey, Uint8Array.of(1, ...new Uint8Array(31)));
  });
  add('crypto_scalarmult', 'key too short', (s) => {
    return s.crypto_scalarmult(reader.privateKey.subarray(1), other.publicKey);
  });
  add('crypto_scalarmult', 'point too long', (s) => {
    return s.crypto_scalarmult(reader.privateKey, pattern(33, 26));
  });
  add('crypto_scalarmult_base', 'the public key', (s) => {
    return s.crypto_scalarmult_base(reader.privateKey);
  });
  add('crypto_scalarmult_base', 'of zeros', (s) => s.crypto_scalarmult_base(new Uint8Array(32)));
  add('crypto_scalarmult_base', 'key too short', (s) => {
    return s.crypto_scalarmult_base(reader.privateKey.subarray(1));
  });
  const point = (name: string, bytes: unknown) =>
    add('crypto_core_ed25519_is_valid_point', name, (s) => {
      return s.crypto_core_ed25519_is_valid_point(any(bytes));
    });
  point('a signing key', signer.publicKey);
  point('another signing key', js.crypto_sign_seed_keypair(pattern(32, 22)).publicKey);
  point('zeros', new Uint8Array(32));
  point('the identity', Uint8Array.of(1, ...new Uint8Array(31)));
  point('all ones', new Uint8Array(32).fill(0xff));
  point(
    'a point of low order',
    js.from_hex('26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05'),
  );
  for (const seedOf of [27, 28, 29, 30]) point(`bytes ${seedOf}`, pattern(32, seedOf));
  point('too short', pattern(31, 27));
  point('nothing', null);

  // An output format on calls that give no bytes: checked by three of them
  // all the same, and not by the fourth.
  add('crypto_generichash_init', 'unknown format', (s) => {
    return loosely(s.crypto_generichash_init)(null, 32, 'nope');
  });
  add('crypto_generichash_init', 'format not text', (s) => {
    return loosely(s.crypto_generichash_init)(null, 32, 5);
  });
  add('crypto_generichash_update', 'unknown format', (s) => {
    const state = s.crypto_generichash_init(null, 32);
    try {
      return loosely(s.crypto_generichash_update)(state, 'a piece', 'nope');
    } finally {
      s.crypto_generichash_final(state, 32);
    }
  });
  add('crypto_core_ed25519_is_valid_point', 'unknown format', (s) => {
    return loosely(s.crypto_core_ed25519_is_valid_point)(signer.publicKey, 'nope');
  });
  add('crypto_sign_verify_detached', 'unknown format', (s) => {
    return loosely(s.crypto_sign_verify_detached)(signature, message, signer.publicKey, 'nope');
  });

  // Key derivation.
  const derive = (name: string, run: (sodium: Sodium) => unknown) =>
    add('crypto_kdf_derive_from_key', name, run);
  for (const length of [16, 32, 64]) {
    derive(`of ${length} bytes`, (s) => s.crypto_kdf_derive_from_key(length, 1, 'wsrecov1', key));
  }
  for (const id of [0, 2, 2 ** 31 - 1]) {
    derive(`subkey ${id}`, (s) => s.crypto_kdf_derive_from_key(32, id, 'wsrecov1', key));
  }
  for (const id of ['3', '4294967296', '1099511627776', '18446744073709551615']) {
    derive(`subkey ${id}n`, (s) => {
      return s.crypto_kdf_derive_from_key(32, BigInt(id), 'wsrecov1', key);
    });
  }
  derive('another context', (s) => s.crypto_kdf_derive_from_key(32, 1, 'another1', key));
  derive('a context not ASCII', (s) => s.crypto_kdf_derive_from_key(32, 1, 'éééé', key));
  derive('as hex', (s) => s.crypto_kdf_derive_from_key(32, 1, 'wsrecov1', key, 'hex'));
  derive('context too short', (s) => s.crypto_kdf_derive_from_key(32, 1, 'short', key));
  derive('context as bytes', (s) => {
    return s.crypto_kdf_derive_from_key(32, 1, any(pattern(8, 31)), key);
  });
  derive('key too short', (s) => {
    return s.crypto_kdf_derive_from_key(32, 1, 'wsrecov1', key.subarray(1));
  });
  derive('subkey -1', (s) => s.crypto_kdf_derive_from_key(32, -1, 'wsrecov1', key));
  derive('subkey 1.5', (s) => s.crypto_kdf_derive_from_key(32, 1.5, 'wsrecov1', key));
  derive('subkey 2^31', (s) => s.crypto_kdf_derive_from_key(32, 2 ** 31, 'wsrecov1', key));
  derive('subkey 2^64', (s) => {
    return s.crypto_kdf_derive_from_key(32, BigInt('18446744073709551616'), 'wsrecov1', key);
  });
  derive('subkey -1n', (s) => s.crypto_kdf_derive_from_key(32, BigInt(-1), 'wsrecov1', key));
  derive('length as text', (s) => s.crypto_kdf_derive_from_key(any('32'), 1, 'wsrecov1', key));

  return cases;
}

const same = (a: Uint8Array, b: Uint8Array) => hex(a) === hex(b);
const allZero = (bytes: Uint8Array) => bytes.every((byte) => byte === 0);

/**
 * Whether bytes could have come from a random source: not the same as
 * `other`, and with few zeros among them. Of 32 random bytes, more than 8
 * zeros turn up less than once in 10^13 tries, so bytes that were mostly
 * never written don't pass.
 */
function looksRandom(bytes: Uint8Array, other: Uint8Array): boolean {
  const zeros = bytes.filter((byte) => byte === 0).length;
  return zeros * 4 <= bytes.length && !same(bytes, other);
}

/**
 * What can't be compared call for call: that random bytes are random, that
 * keys made by one libsodium work in the other, and that each opens what the
 * other sealed.
 */
function crossProblems(js: Sodium, bound: Sodium): string[] {
  const problems: string[] = [];
  const expect = (holds: boolean, what: string) => {
    if (!holds) problems.push(what);
  };

  const first = bound.randombytes_buf(32);
  const second = bound.randombytes_buf(32);
  expect(
    looksRandom(first, second) && looksRandom(second, first),
    'randombytes_buf gave zeros, or the same twice',
  );
  const keyOne = bound.crypto_aead_xchacha20poly1305_ietf_keygen();
  const keyTwo = bound.crypto_aead_xchacha20poly1305_ietf_keygen();
  expect(
    looksRandom(keyOne, keyTwo) && looksRandom(keyTwo, keyOne),
    'crypto_aead_xchacha20poly1305_ietf_keygen gave zeros, or the same key twice',
  );

  const message = pattern(200, 40);
  const signer = bound.crypto_sign_keypair();
  const again = bound.crypto_sign_keypair();
  expect(!same(signer.privateKey, again.privateKey), 'crypto_sign_keypair gave the same key twice');
  const seed = js.crypto_sign_ed25519_sk_to_seed(signer.privateKey);
  expect(
    !allZero(seed) && same(js.crypto_sign_seed_keypair(seed).publicKey, signer.publicKey),
    "crypto_sign_keypair's public key is not its secret key's",
  );
  expect(
    js.crypto_sign_verify_detached(
      js.crypto_sign_detached(message, signer.privateKey),
      message,
      signer.publicKey,
    ),
    "crypto_sign_keypair's keys don't sign and verify in JavaScript",
  );

  const reader = bound.crypto_box_keypair();
  const another = bound.crypto_box_keypair();
  expect(
    !same(reader.privateKey, another.privateKey),
    'crypto_box_keypair gave the same key twice',
  );
  expect(
    !allZero(reader.privateKey) &&
      same(js.crypto_scalarmult_base(reader.privateKey), reader.publicKey),
    "crypto_box_keypair's public key is not its secret key's",
  );

  const sealedNatively = bound.crypto_box_seal(message, reader.publicKey);
  expect(
    !same(sealedNatively, bound.crypto_box_seal(message, reader.publicKey)),
    'crypto_box_seal sealed the same way twice',
  );
  expect(
    outcome(() => js.crypto_box_seal_open(sealedNatively, reader.publicKey, reader.privateKey)) ===
      `gave ${shown(message)}`,
    "JavaScript can't open what crypto_box_seal sealed",
  );
  const sealedInJs = js.crypto_box_seal(message, reader.publicKey);
  expect(
    outcome(() => bound.crypto_box_seal_open(sealedInJs, reader.publicKey, reader.privateKey)) ===
      `gave ${shown(message)}`,
    "crypto_box_seal_open can't open what JavaScript sealed",
  );
  return problems;
}

/**
 * Where the native calls are meant to differ from libsodium's JavaScript.
 * There, asking a finished or unknown hash for more, or for a length BLAKE2b
 * doesn't have, stops the program or reads freed memory, and a subkey of a
 * wrong length comes back as whatever was in memory. Here each is refused.
 */
function ownProblems(bound: Sodium): string[] {
  const problems: string[] = [];
  const refuses = (what: string, run: () => unknown) => {
    const came = outcome(run);
    if (came !== 'threw Error: invalid usage') problems.push(`${what}: ${short(came)}`);
  };
  const key = pattern(32, 1);
  const begun = () => bound.crypto_generichash_init(null, 32);

  refuses('crypto_generichash_final of no bytes', () => bound.crypto_generichash_final(begun(), 0));
  refuses('crypto_generichash_final of 65 bytes', () => {
    return bound.crypto_generichash_final(begun(), 65);
  });
  const finished = begun();
  bound.crypto_generichash_final(finished, 32);
  refuses('crypto_generichash_update after the end', () => {
    return bound.crypto_generichash_update(finished, pattern(10, 2));
  });
  refuses('crypto_generichash_final twice', () => bound.crypto_generichash_final(finished, 32));
  refuses('crypto_generichash_update of a hash never begun', () => {
    return bound.crypto_generichash_update(0 as never, pattern(10, 2));
  });
  refuses('crypto_kdf_derive_from_key of 8 bytes', () => {
    return bound.crypto_kdf_derive_from_key(8, 1, 'wsrecov1', key);
  });
  refuses('crypto_kdf_derive_from_key of 65 bytes', () => {
    return bound.crypto_kdf_derive_from_key(65, 1, 'wsrecov1', key);
  });
  return problems;
}

/**
 * Every way `bound` was found to differ from `js`, and how many calls were
 * compared. No problems means every case came to the same thing on both.
 */
export function sodiumProblems(
  js: Sodium,
  bound: Sodium,
): { compared: number; problems: string[] } {
  const problems: string[] = [];
  const cases = parityCases(js);
  for (const { name, run } of cases) {
    const expected = outcome(() => run(js));
    const found = outcome(() => run(bound));
    if (found !== expected) {
      problems.push(`${name}: native ${short(found)}, JavaScript ${short(expected)}`);
    }
  }
  try {
    problems.push(...crossProblems(js, bound), ...ownProblems(bound));
  } catch (error) {
    problems.push(`stopped: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { compared: cases.length, problems };
}
