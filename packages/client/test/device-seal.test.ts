// What a device seals for one person (`device-seal.ts`), once their keys were
// overwritten, as a lock does.
import { expect, it } from 'vite-plus/test';
import { openOnDevice, sealOnDevice } from '../src/device-seal.ts';
import { canonical } from '../src/encoding.ts';
import { sodium } from '../src/sodium.ts';
import { generateIdentity, IdentityId, newId, utf8 } from '../src/index.ts';

it('neither seals nor opens with keys that were wiped (#1693)', () => {
  const identity = generateIdentity({ kind: 'human', id: newId(IdentityId) });
  const ad = utf8('ad');
  const text = utf8('Typed offline');
  const sealed = sealOnDevice(identity, 'test-key/v1', ad, text);
  expect(openOnDevice(identity, 'test-key/v1', ad, sealed)).toEqual(text);
  identity.boxSecretKey.fill(0);
  expect(() => sealOnDevice(identity, 'test-key/v1', ad, text)).toThrow('wiped');
  expect(openOnDevice(identity, 'test-key/v1', ad, sealed)).toBeNull();
  // Nor what an app from before this sealed with such keys, which anyone could have.
  const key = sodium.crypto_generichash(32, canonical('test-key/v1', []), new Uint8Array(32));
  const nonce = new Uint8Array(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const body = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(text, ad, null, nonce, key);
  expect(openOnDevice(identity, 'test-key/v1', ad, new Uint8Array([...nonce, ...body]))).toBeNull();
});
