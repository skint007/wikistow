#include "WikistowSodium.h"

#include <sodium.h>

#include <climits>
#include <cmath>
#include <cstdint>
#include <unordered_map>
#include <utility>

namespace facebook::react {

namespace {

/** A Uint8Array's bytes, where they are. Good for as long as the array lives. */
struct Bytes {
  unsigned char *data;
  size_t size;
};

// What an empty array points at, so that libsodium is never handed null.
unsigned char kNothing[1] = {0};

// The largest whole number JavaScript counts exactly.
constexpr double kMostExact = 9007199254740992.0;

void need(jsi::Runtime &rt, bool holds, const char *otherwise) {
  if (!holds) {
    throw jsi::JSError(rt, otherwise);
  }
}

/**
 * Reads a typed array through the three properties that say where its bytes
 * are, and refuses anything whose bytes would fall outside its buffer.
 */
Bytes bytesOf(jsi::Runtime &rt, const jsi::Object &array, const char *name) {
  const std::string refusal = std::string(name) + " must be a Uint8Array";
  jsi::Value buffer = array.getProperty(rt, "buffer");
  jsi::Value offset = array.getProperty(rt, "byteOffset");
  jsi::Value length = array.getProperty(rt, "byteLength");
  need(rt, buffer.isObject() && offset.isNumber() && length.isNumber(), refusal.c_str());
  jsi::Object held = buffer.getObject(rt);
  need(rt, held.isArrayBuffer(rt), refusal.c_str());
  jsi::ArrayBuffer arrayBuffer = held.getArrayBuffer(rt);
  const double start = offset.getNumber();
  const double count = length.getNumber();
  const double whole = static_cast<double>(arrayBuffer.size(rt));
  // Written so that NaN fails each test.
  need(rt, start >= 0 && count >= 0 && start + count <= whole, refusal.c_str());
  need(rt, std::floor(start) == start && std::floor(count) == count, refusal.c_str());
  if (count == 0) {
    return {kNothing, 0};
  }
  return {arrayBuffer.data(rt) + static_cast<size_t>(start), static_cast<size_t>(count)};
}

/** A whole number from 0 to `most`, or a refusal. */
uint64_t wholeNumber(jsi::Runtime &rt, double value, double most, const char *name) {
  const std::string refusal = std::string(name) + " must be a whole number in range";
  need(rt, value >= 0 && value <= most && std::floor(value) == value, refusal.c_str());
  return static_cast<uint64_t>(value);
}

double mostSize() {
  const double most = static_cast<double>(SIZE_MAX);
  return most < kMostExact ? most : kMostExact;
}

// libsodium stops the whole app, rather than return an error, when asked for
// a hash of a length BLAKE2b doesn't have. These keep that from being reached.
bool hashLengthFits(size_t length) {
  return length >= 1 && length <= crypto_generichash_BYTES_MAX;
}

bool hashKeyFits(size_t length) {
  return length <= crypto_generichash_KEYBYTES_MAX;
}

struct WipeHashState {
  void operator()(crypto_generichash_state *state) const {
    sodium_memzero(state, sizeof *state);
    delete state;
  }
};

}  // namespace

struct WikistowSodium::Hashes {
  std::unordered_map<uint32_t, std::unique_ptr<crypto_generichash_state, WipeHashState>> begun;
  uint32_t last = 0;
};

WikistowSodium::WikistowSodium(std::shared_ptr<CallInvoker> jsInvoker)
    : NativeWikistowSodiumCxxSpec(std::move(jsInvoker)),
      // Safe to call again, and from any thread: 1 says it had already started.
      started_(sodium_init() >= 0),
      hashes_(std::make_unique<Hashes>()) {}

WikistowSodium::~WikistowSodium() = default;

void WikistowSodium::requireStarted(jsi::Runtime &rt) const {
  need(rt, started_, "libsodium could not start");
}

std::string WikistowSodium::version(jsi::Runtime &rt) {
  requireStarted(rt);
  return sodium_version_string();
}

void WikistowSodium::randombytes(jsi::Runtime &rt, jsi::Object out) {
  requireStarted(rt);
  const Bytes bytes = bytesOf(rt, out, "out");
  randombytes_buf(bytes.data, bytes.size);
}

bool WikistowSodium::pwhash(jsi::Runtime &rt, jsi::Object out, jsi::Object password,
                            jsi::Object salt, double opsLimit, double memLimit,
                            double algorithm) {
  requireStarted(rt);
  const Bytes key = bytesOf(rt, out, "out");
  const Bytes secret = bytesOf(rt, password, "password");
  const Bytes grains = bytesOf(rt, salt, "salt");
  need(rt, grains.size == crypto_pwhash_SALTBYTES, "salt has the wrong length");
  const uint64_t ops = wholeNumber(rt, opsLimit, kMostExact, "opsLimit");
  const uint64_t memory = wholeNumber(rt, memLimit, mostSize(), "memLimit");
  const uint64_t which = wholeNumber(rt, algorithm, INT_MAX, "algorithm");
  // libsodium checks the key's length and both limits itself, and returns -1.
  return crypto_pwhash(key.data, key.size, reinterpret_cast<const char *>(secret.data),
                       secret.size, grains.data, ops, static_cast<size_t>(memory),
                       static_cast<int>(which)) == 0;
}

bool WikistowSodium::aeadEncrypt(jsi::Runtime &rt, jsi::Object out, jsi::Object message,
                                 jsi::Object additionalData, jsi::Object nonce,
                                 jsi::Object key) {
  requireStarted(rt);
  const Bytes sealed = bytesOf(rt, out, "out");
  const Bytes plain = bytesOf(rt, message, "message");
  const Bytes bound = bytesOf(rt, additionalData, "additionalData");
  const Bytes once = bytesOf(rt, nonce, "nonce");
  const Bytes secret = bytesOf(rt, key, "key");
  need(rt, once.size == crypto_aead_xchacha20poly1305_ietf_NPUBBYTES,
       "nonce has the wrong length");
  need(rt, secret.size == crypto_aead_xchacha20poly1305_ietf_KEYBYTES,
       "key has the wrong length");
  need(rt,
       sealed.size >= crypto_aead_xchacha20poly1305_ietf_ABYTES &&
           sealed.size - crypto_aead_xchacha20poly1305_ietf_ABYTES == plain.size,
       "out has the wrong length");
  unsigned long long written = 0;
  const int result = crypto_aead_xchacha20poly1305_ietf_encrypt(
      sealed.data, &written, plain.data, plain.size, bound.data, bound.size, nullptr,
      once.data, secret.data);
  return result == 0 && written == sealed.size;
}

bool WikistowSodium::aeadDecrypt(jsi::Runtime &rt, jsi::Object out, jsi::Object ciphertext,
                                 jsi::Object additionalData, jsi::Object nonce,
                                 jsi::Object key) {
  requireStarted(rt);
  const Bytes plain = bytesOf(rt, out, "out");
  const Bytes sealed = bytesOf(rt, ciphertext, "ciphertext");
  const Bytes bound = bytesOf(rt, additionalData, "additionalData");
  const Bytes once = bytesOf(rt, nonce, "nonce");
  const Bytes secret = bytesOf(rt, key, "key");
  need(rt, once.size == crypto_aead_xchacha20poly1305_ietf_NPUBBYTES,
       "nonce has the wrong length");
  need(rt, secret.size == crypto_aead_xchacha20poly1305_ietf_KEYBYTES,
       "key has the wrong length");
  need(rt, sealed.size >= crypto_aead_xchacha20poly1305_ietf_ABYTES,
       "ciphertext is too short");
  need(rt, plain.size == sealed.size - crypto_aead_xchacha20poly1305_ietf_ABYTES,
       "out has the wrong length");
  unsigned long long written = 0;
  const int result = crypto_aead_xchacha20poly1305_ietf_decrypt(
      plain.data, &written, nullptr, sealed.data, sealed.size, bound.data, bound.size,
      once.data, secret.data);
  return result == 0 && written == plain.size;
}

bool WikistowSodium::generichash(jsi::Runtime &rt, jsi::Object out, jsi::Object message,
                                 jsi::Object key) {
  requireStarted(rt);
  const Bytes hash = bytesOf(rt, out, "out");
  const Bytes input = bytesOf(rt, message, "message");
  const Bytes secret = bytesOf(rt, key, "key");
  if (!hashLengthFits(hash.size) || !hashKeyFits(secret.size)) {
    return false;
  }
  return crypto_generichash(hash.data, hash.size, input.data, input.size,
                            secret.size > 0 ? secret.data : nullptr, secret.size) == 0;
}

double WikistowSodium::generichashInit(jsi::Runtime &rt, jsi::Object key, double hashLength) {
  requireStarted(rt);
  const Bytes secret = bytesOf(rt, key, "key");
  const uint64_t length = wholeNumber(rt, hashLength, mostSize(), "hashLength");
  if (!hashLengthFits(static_cast<size_t>(length)) || !hashKeyFits(secret.size)) {
    return 0;
  }
  // `new` gives the alignment libsodium declares for the state.
  std::unique_ptr<crypto_generichash_state, WipeHashState> state(new crypto_generichash_state);
  if (crypto_generichash_init(state.get(), secret.size > 0 ? secret.data : nullptr,
                              secret.size, static_cast<size_t>(length)) != 0) {
    return 0;
  }
  // Never 0, which says the call was refused, and never a number in use.
  do {
    hashes_->last += 1;
  } while (hashes_->last == 0 || hashes_->begun.count(hashes_->last) > 0);
  hashes_->begun.emplace(hashes_->last, std::move(state));
  return hashes_->last;
}

bool WikistowSodium::generichashUpdate(jsi::Runtime &rt, double state, jsi::Object chunk) {
  requireStarted(rt);
  const Bytes input = bytesOf(rt, chunk, "chunk");
  const auto found = hashes_->begun.find(
      static_cast<uint32_t>(wholeNumber(rt, state, UINT32_MAX, "state")));
  if (found == hashes_->begun.end()) {
    return false;
  }
  return crypto_generichash_update(found->second.get(), input.data, input.size) == 0;
}

bool WikistowSodium::generichashFinal(jsi::Runtime &rt, double state, jsi::Object out) {
  requireStarted(rt);
  const Bytes hash = bytesOf(rt, out, "out");
  const auto found = hashes_->begun.find(
      static_cast<uint32_t>(wholeNumber(rt, state, UINT32_MAX, "state")));
  if (found == hashes_->begun.end()) {
    return false;
  }
  // Ended whatever comes of it: a hash is finished once.
  const auto ended = std::move(found->second);
  hashes_->begun.erase(found);
  if (!hashLengthFits(hash.size)) {
    return false;
  }
  return crypto_generichash_final(ended.get(), hash.data, hash.size) == 0;
}

bool WikistowSodium::signKeypair(jsi::Runtime &rt, jsi::Object publicKey,
                                 jsi::Object secretKey) {
  requireStarted(rt);
  const Bytes open = bytesOf(rt, publicKey, "publicKey");
  const Bytes secret = bytesOf(rt, secretKey, "secretKey");
  need(rt, open.size == crypto_sign_PUBLICKEYBYTES, "publicKey has the wrong length");
  need(rt, secret.size == crypto_sign_SECRETKEYBYTES, "secretKey has the wrong length");
  return crypto_sign_keypair(open.data, secret.data) == 0;
}

bool WikistowSodium::signSeedKeypair(jsi::Runtime &rt, jsi::Object publicKey,
                                     jsi::Object secretKey, jsi::Object seed) {
  requireStarted(rt);
  const Bytes open = bytesOf(rt, publicKey, "publicKey");
  const Bytes secret = bytesOf(rt, secretKey, "secretKey");
  const Bytes from = bytesOf(rt, seed, "seed");
  need(rt, open.size == crypto_sign_PUBLICKEYBYTES, "publicKey has the wrong length");
  need(rt, secret.size == crypto_sign_SECRETKEYBYTES, "secretKey has the wrong length");
  need(rt, from.size == crypto_sign_SEEDBYTES, "seed has the wrong length");
  return crypto_sign_seed_keypair(open.data, secret.data, from.data) == 0;
}

bool WikistowSodium::signDetached(jsi::Runtime &rt, jsi::Object signature,
                                  jsi::Object message, jsi::Object secretKey) {
  requireStarted(rt);
  const Bytes signed_ = bytesOf(rt, signature, "signature");
  const Bytes input = bytesOf(rt, message, "message");
  const Bytes secret = bytesOf(rt, secretKey, "secretKey");
  need(rt, signed_.size == crypto_sign_BYTES, "signature has the wrong length");
  need(rt, secret.size == crypto_sign_SECRETKEYBYTES, "secretKey has the wrong length");
  unsigned long long written = 0;
  const int result =
      crypto_sign_detached(signed_.data, &written, input.data, input.size, secret.data);
  return result == 0 && written == crypto_sign_BYTES;
}

bool WikistowSodium::signVerifyDetached(jsi::Runtime &rt, jsi::Object signature,
                                        jsi::Object message, jsi::Object publicKey) {
  requireStarted(rt);
  const Bytes signed_ = bytesOf(rt, signature, "signature");
  const Bytes input = bytesOf(rt, message, "message");
  const Bytes open = bytesOf(rt, publicKey, "publicKey");
  need(rt, signed_.size == crypto_sign_BYTES, "signature has the wrong length");
  need(rt, open.size == crypto_sign_PUBLICKEYBYTES, "publicKey has the wrong length");
  return crypto_sign_verify_detached(signed_.data, input.data, input.size, open.data) == 0;
}

bool WikistowSodium::signSecretKeyToSeed(jsi::Runtime &rt, jsi::Object seed,
                                         jsi::Object secretKey) {
  requireStarted(rt);
  const Bytes into = bytesOf(rt, seed, "seed");
  const Bytes secret = bytesOf(rt, secretKey, "secretKey");
  need(rt, into.size == crypto_sign_SEEDBYTES, "seed has the wrong length");
  need(rt, secret.size == crypto_sign_SECRETKEYBYTES, "secretKey has the wrong length");
  return crypto_sign_ed25519_sk_to_seed(into.data, secret.data) == 0;
}

bool WikistowSodium::boxKeypair(jsi::Runtime &rt, jsi::Object publicKey,
                                jsi::Object secretKey) {
  requireStarted(rt);
  const Bytes open = bytesOf(rt, publicKey, "publicKey");
  const Bytes secret = bytesOf(rt, secretKey, "secretKey");
  need(rt, open.size == crypto_box_PUBLICKEYBYTES, "publicKey has the wrong length");
  need(rt, secret.size == crypto_box_SECRETKEYBYTES, "secretKey has the wrong length");
  return crypto_box_keypair(open.data, secret.data) == 0;
}

bool WikistowSodium::boxSeal(jsi::Runtime &rt, jsi::Object out, jsi::Object message,
                             jsi::Object publicKey) {
  requireStarted(rt);
  const Bytes sealed = bytesOf(rt, out, "out");
  const Bytes plain = bytesOf(rt, message, "message");
  const Bytes open = bytesOf(rt, publicKey, "publicKey");
  need(rt, open.size == crypto_box_PUBLICKEYBYTES, "publicKey has the wrong length");
  need(rt, sealed.size >= crypto_box_SEALBYTES && sealed.size - crypto_box_SEALBYTES == plain.size,
       "out has the wrong length");
  return crypto_box_seal(sealed.data, plain.data, plain.size, open.data) == 0;
}

bool WikistowSodium::boxSealOpen(jsi::Runtime &rt, jsi::Object out, jsi::Object ciphertext,
                                 jsi::Object publicKey, jsi::Object secretKey) {
  requireStarted(rt);
  const Bytes plain = bytesOf(rt, out, "out");
  const Bytes sealed = bytesOf(rt, ciphertext, "ciphertext");
  const Bytes open = bytesOf(rt, publicKey, "publicKey");
  const Bytes secret = bytesOf(rt, secretKey, "secretKey");
  need(rt, open.size == crypto_box_PUBLICKEYBYTES, "publicKey has the wrong length");
  need(rt, secret.size == crypto_box_SECRETKEYBYTES, "secretKey has the wrong length");
  need(rt, sealed.size >= crypto_box_SEALBYTES, "ciphertext is too short");
  need(rt, plain.size == sealed.size - crypto_box_SEALBYTES, "out has the wrong length");
  return crypto_box_seal_open(plain.data, sealed.data, sealed.size, open.data, secret.data) == 0;
}

bool WikistowSodium::scalarmult(jsi::Runtime &rt, jsi::Object out, jsi::Object scalar,
                                jsi::Object point) {
  requireStarted(rt);
  const Bytes shared = bytesOf(rt, out, "out");
  const Bytes secret = bytesOf(rt, scalar, "scalar");
  const Bytes open = bytesOf(rt, point, "point");
  need(rt, shared.size == crypto_scalarmult_BYTES, "out has the wrong length");
  need(rt, secret.size == crypto_scalarmult_SCALARBYTES, "scalar has the wrong length");
  need(rt, open.size == crypto_scalarmult_BYTES, "point has the wrong length");
  return crypto_scalarmult(shared.data, secret.data, open.data) == 0;
}

bool WikistowSodium::scalarmultBase(jsi::Runtime &rt, jsi::Object out, jsi::Object scalar) {
  requireStarted(rt);
  const Bytes open = bytesOf(rt, out, "out");
  const Bytes secret = bytesOf(rt, scalar, "scalar");
  need(rt, open.size == crypto_scalarmult_BYTES, "out has the wrong length");
  need(rt, secret.size == crypto_scalarmult_SCALARBYTES, "scalar has the wrong length");
  return crypto_scalarmult_base(open.data, secret.data) == 0;
}

bool WikistowSodium::isValidPoint(jsi::Runtime &rt, jsi::Object point) {
  requireStarted(rt);
  const Bytes bytes = bytesOf(rt, point, "point");
  need(rt, bytes.size == crypto_core_ed25519_BYTES, "point has the wrong length");
  return crypto_core_ed25519_is_valid_point(bytes.data) == 1;
}

bool WikistowSodium::kdfDeriveFromKey(jsi::Runtime &rt, jsi::Object out, double idLow,
                                      double idHigh, jsi::Object context, jsi::Object key) {
  requireStarted(rt);
  const Bytes subkey = bytesOf(rt, out, "out");
  const Bytes named = bytesOf(rt, context, "context");
  const Bytes secret = bytesOf(rt, key, "key");
  need(rt, named.size == crypto_kdf_CONTEXTBYTES, "context has the wrong length");
  need(rt, secret.size == crypto_kdf_KEYBYTES, "key has the wrong length");
  const uint64_t low = wholeNumber(rt, idLow, UINT32_MAX, "idLow");
  const uint64_t high = wholeNumber(rt, idHigh, UINT32_MAX, "idHigh");
  // libsodium checks the subkey's length itself, and returns -1.
  return crypto_kdf_derive_from_key(subkey.data, subkey.size, (high << 32) | low,
                                    reinterpret_cast<const char *>(named.data),
                                    secret.data) == 0;
}

}  // namespace facebook::react
