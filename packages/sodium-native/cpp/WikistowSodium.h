#pragma once

// The header React Native's codegen writes from `src/NativeWikistowSodium.ts`.
// iOS finds it inside the ReactCodegen pod, Android beside the app's build.
#if __has_include(<ReactCodegen/WikistowSodiumSpecJSI.h>)
#include <ReactCodegen/WikistowSodiumSpecJSI.h>
#else
#include <WikistowSodiumSpecJSI.h>
#endif

#include <memory>
#include <string>

namespace facebook::react {

/**
 * libsodium for the phone app: one method for each libsodium call the client
 * library makes that is too slow in JavaScript. See
 * `src/NativeWikistowSodium.ts` for how bytes cross.
 */
class WikistowSodium : public NativeWikistowSodiumCxxSpec<WikistowSodium> {
 public:
  explicit WikistowSodium(std::shared_ptr<CallInvoker> jsInvoker);
  ~WikistowSodium();

  std::string version(jsi::Runtime &rt);

  void randombytes(jsi::Runtime &rt, jsi::Object out);
  bool pwhash(jsi::Runtime &rt, jsi::Object out, jsi::Object password, jsi::Object salt,
              double opsLimit, double memLimit, double algorithm);

  bool aeadEncrypt(jsi::Runtime &rt, jsi::Object out, jsi::Object message,
                   jsi::Object additionalData, jsi::Object nonce, jsi::Object key);
  bool aeadDecrypt(jsi::Runtime &rt, jsi::Object out, jsi::Object ciphertext,
                   jsi::Object additionalData, jsi::Object nonce, jsi::Object key);

  bool generichash(jsi::Runtime &rt, jsi::Object out, jsi::Object message, jsi::Object key);
  double generichashInit(jsi::Runtime &rt, jsi::Object key, double hashLength);
  bool generichashUpdate(jsi::Runtime &rt, double state, jsi::Object chunk);
  bool generichashFinal(jsi::Runtime &rt, double state, jsi::Object out);

  bool signKeypair(jsi::Runtime &rt, jsi::Object publicKey, jsi::Object secretKey);
  bool signSeedKeypair(jsi::Runtime &rt, jsi::Object publicKey, jsi::Object secretKey,
                       jsi::Object seed);
  bool signDetached(jsi::Runtime &rt, jsi::Object signature, jsi::Object message,
                    jsi::Object secretKey);
  bool signVerifyDetached(jsi::Runtime &rt, jsi::Object signature, jsi::Object message,
                          jsi::Object publicKey);
  bool signSecretKeyToSeed(jsi::Runtime &rt, jsi::Object seed, jsi::Object secretKey);

  bool boxKeypair(jsi::Runtime &rt, jsi::Object publicKey, jsi::Object secretKey);
  bool boxSeal(jsi::Runtime &rt, jsi::Object out, jsi::Object message, jsi::Object publicKey);
  bool boxSealOpen(jsi::Runtime &rt, jsi::Object out, jsi::Object ciphertext,
                   jsi::Object publicKey, jsi::Object secretKey);

  bool scalarmult(jsi::Runtime &rt, jsi::Object out, jsi::Object scalar, jsi::Object point);
  bool scalarmultBase(jsi::Runtime &rt, jsi::Object out, jsi::Object scalar);
  bool isValidPoint(jsi::Runtime &rt, jsi::Object point);
  bool kdfDeriveFromKey(jsi::Runtime &rt, jsi::Object out, double idLow, double idHigh,
                        jsi::Object context, jsi::Object key);

 private:
  // False if libsodium could not start, which every call then reports.
  bool started_;
  void requireStarted(jsi::Runtime &rt) const;

  // Hashes begun and not yet finished, by the number JavaScript holds for
  // each. Declared in the .cpp, so that this header needs none of libsodium's.
  struct Hashes;
  std::unique_ptr<Hashes> hashes_;
};

}  // namespace facebook::react
