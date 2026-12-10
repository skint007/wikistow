// The native module's shape, which React Native's codegen reads to write the
// C++ class `cpp/WikistowSodium.h` fills in. Each method is one libsodium
// call. `bound.ts` gives them the names and arguments the client library uses.
//
// Bytes cross as `Uint8Array`s, read and written in place: nothing is copied,
// so a key is never left behind in a second buffer. A method that makes bytes
// writes them into its first argument, which the caller sizes. Where
// libsodium can refuse a call, the method returns whether it went through.
import type { CodegenTypes, TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

// A `Uint8Array`. The codegen has no type for a typed array, and hands C++
// any object under this name.
type Bytes = CodegenTypes.UnsafeObject;

export interface Spec extends TurboModule {
  /** libsodium's version, such as "1.0.22". */
  version(): string;

  randombytes(out: Bytes): void;
  pwhash(
    out: Bytes,
    password: Bytes,
    salt: Bytes,
    opsLimit: number,
    memLimit: number,
    algorithm: number,
  ): boolean;

  aeadEncrypt(out: Bytes, message: Bytes, additionalData: Bytes, nonce: Bytes, key: Bytes): boolean;
  aeadDecrypt(
    out: Bytes,
    ciphertext: Bytes,
    additionalData: Bytes,
    nonce: Bytes,
    key: Bytes,
  ): boolean;

  generichash(out: Bytes, message: Bytes, key: Bytes): boolean;
  /**
   * Starts a hash over bytes that arrive in pieces and returns its number, or
   * 0 if libsodium refused. The state stays on the native side until
   * `generichashFinal`, which ends it.
   */
  generichashInit(key: Bytes, hashLength: number): number;
  generichashUpdate(state: number, chunk: Bytes): boolean;
  generichashFinal(state: number, out: Bytes): boolean;

  signKeypair(publicKey: Bytes, secretKey: Bytes): boolean;
  signSeedKeypair(publicKey: Bytes, secretKey: Bytes, seed: Bytes): boolean;
  signDetached(signature: Bytes, message: Bytes, secretKey: Bytes): boolean;
  signVerifyDetached(signature: Bytes, message: Bytes, publicKey: Bytes): boolean;
  signSecretKeyToSeed(seed: Bytes, secretKey: Bytes): boolean;

  boxKeypair(publicKey: Bytes, secretKey: Bytes): boolean;
  boxSeal(out: Bytes, message: Bytes, publicKey: Bytes): boolean;
  boxSealOpen(out: Bytes, ciphertext: Bytes, publicKey: Bytes, secretKey: Bytes): boolean;

  scalarmult(out: Bytes, scalar: Bytes, point: Bytes): boolean;
  scalarmultBase(out: Bytes, scalar: Bytes): boolean;
  isValidPoint(point: Bytes): boolean;
  /** The subkey's number is 64 bits, passed as its low and high 32. */
  kdfDeriveFromKey(out: Bytes, idLow: number, idHigh: number, context: Bytes, key: Bytes): boolean;
}

export default TurboModuleRegistry.getEnforcing<Spec>('WikistowSodium');
