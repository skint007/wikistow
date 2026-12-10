import sodium from 'libsodium-wrappers-sumo';
import { beforeAll, describe, expect, it } from 'vite-plus/test';
import { BOUND, withNative } from '../src/bound.ts';
import type { Native } from '../src/bound.ts';
import { parityCases, sodiumProblems } from '../src/parity.ts';
import { referenceNative } from './reference-native.ts';

beforeAll(() => sodium.ready);

describe('the native calls, over a stand-in for the native module', () => {
  it('come to what libsodium comes to, in every case', () => {
    const { compared, problems } = sodiumProblems(
      sodium,
      withNative(sodium, referenceNative(sodium)),
    );
    expect(problems).toEqual([]);
    expect(compared).toBe(parityCases(sodium).length);
  });

  it('have a case for each bound call', () => {
    const covered = new Set(parityCases(sodium).map((one) => one.call));
    expect(BOUND.filter((name) => !covered.has(name))).toEqual([]);
  });

  it('replace the bound calls and nothing else', () => {
    const bound = withNative(sodium, referenceNative(sodium));
    const replaced = Object.keys(sodium).filter(
      (name) => bound[name as keyof typeof bound] !== sodium[name as keyof typeof sodium],
    );
    expect(replaced.sort()).toEqual([...BOUND].sort());
    expect(Object.keys(bound).sort()).toEqual(Object.keys(sodium).sort());
  });
});

// The parity run is what shows the real native module right, on a device. So
// it has to notice a native method that is wrong: each test here breaks one
// method of the stand-in and expects the run to say so.
describe('a native method gone wrong is noticed', () => {
  /** The first Uint8Array among a call's arguments: where a method writes. */
  const written = (args: unknown[]) => args.find((arg) => arg instanceof Uint8Array);

  type Method = Exclude<keyof Native, 'version'>;
  type Break = (real: (...args: unknown[]) => unknown, args: unknown[]) => unknown;

  /** The stand-in with one method answered by `broken`. */
  function withBroken(method: Method, broken: Break): Native {
    const reference = referenceNative(sodium);
    const real = reference[method] as (...args: unknown[]) => unknown;
    return { ...reference, [method]: (...args: unknown[]) => broken(real, args) };
  }

  const problemsWith = (method: Method, broken: Break) =>
    sodiumProblems(sodium, withNative(sodium, withBroken(method, broken))).problems;

  /** One bit wrong in what the method wrote. */
  const oneBitOff: Break = (real, args) => {
    const result = real(...args);
    const out = written(args);
    if (out instanceof Uint8Array && out.length > 0) out[0] = (out[0] ?? 0) ^ 1;
    return result;
  };

  const writers: Method[] = [
    'pwhash',
    'aeadEncrypt',
    'aeadDecrypt',
    'generichash',
    'generichashFinal',
    'signKeypair',
    'signSeedKeypair',
    'signDetached',
    'signSecretKeyToSeed',
    'boxKeypair',
    'boxSeal',
    'boxSealOpen',
    'scalarmult',
    'scalarmultBase',
    'kdfDeriveFromKey',
  ];
  it.each(writers)('%s writing one bit wrong', (method) => {
    expect(problemsWith(method, oneBitOff)).not.toEqual([]);
  });

  // A method that says libsodium went through with a call it refused.
  const alwaysYes: Break = (real, args) => {
    real(...args);
    return true;
  };
  const refusers: Method[] = [
    'pwhash',
    'aeadDecrypt',
    'generichash',
    'generichashUpdate',
    'generichashFinal',
    'boxSealOpen',
    'scalarmult',
    'signVerifyDetached',
    'isValidPoint',
    'kdfDeriveFromKey',
  ];
  it.each(refusers)('%s never refusing', (method) => {
    expect(problemsWith(method, alwaysYes)).not.toEqual([]);
  });

  const alwaysNo: Break = (real, args) => {
    real(...args);
    return false;
  };
  it.each(['signVerifyDetached', 'isValidPoint'] as Method[])('%s always refusing', (method) => {
    expect(problemsWith(method, alwaysNo)).not.toEqual([]);
  });

  it('randombytes writing nothing', () => {
    expect(problemsWith('randombytes', () => undefined)).not.toEqual([]);
  });

  it('randombytes writing the same bytes each time', () => {
    const same: Break = (_real, args) => {
      const out = written(args);
      if (out instanceof Uint8Array) out.fill(7);
    };
    expect(problemsWith('randombytes', same)).not.toEqual([]);
  });

  it('randombytes writing only the first byte', () => {
    const oneByte: Break = (_real, args) => {
      const out = written(args);
      if (out instanceof Uint8Array && out.length > 0) out[0] = 1 + Math.floor(Math.random() * 255);
    };
    expect(problemsWith('randombytes', oneByte)).not.toEqual([]);
  });

  it('boxSeal writing nothing for a message of 32 bytes, a content key', () => {
    const skipping: Break = (real, args) => {
      const message = args[1];
      return message instanceof Uint8Array && message.length === 32 ? true : real(...args);
    };
    expect(problemsWith('boxSeal', skipping)).not.toEqual([]);
  });

  it('generichashInit dropping the key', () => {
    const noKey: Break = (real, args) => real(new Uint8Array(0), args[1]);
    expect(problemsWith('generichashInit', noKey)).not.toEqual([]);
  });

  it('generichashInit taking any length', () => {
    const anyLength: Break = (real, args) => real(args[0], 32) || 1;
    expect(problemsWith('generichashInit', anyLength)).not.toEqual([]);
  });

  it('generichashUpdate feeding another hash than the one named', () => {
    const reference = referenceNative(sodium);
    let newest = 0;
    const confused: Native = {
      ...reference,
      generichashInit(key, hashLength) {
        const state = reference.generichashInit(key, hashLength);
        if (state !== 0) newest = state;
        return state;
      },
      generichashUpdate: (_state, chunk) => reference.generichashUpdate(newest, chunk),
    };
    expect(sodiumProblems(sodium, withNative(sodium, confused)).problems).not.toEqual([]);
  });

  it('generichashUpdate skipping a piece', () => {
    let calls = 0;
    const skipping: Break = (real, args) => {
      calls += 1;
      return calls % 5 === 0 ? true : real(...args);
    };
    expect(problemsWith('generichashUpdate', skipping)).not.toEqual([]);
  });

  it('boxSeal sealing the same way each time', () => {
    const kept = new Map<string, Uint8Array>();
    const repeating: Break = (real, args) => {
      const [out, message] = args as [Uint8Array, Uint8Array];
      const before = kept.get(sodium.to_hex(message));
      if (before) {
        out.set(before);
        return true;
      }
      const result = real(...args);
      kept.set(sodium.to_hex(message), out.slice());
      return result;
    };
    expect(problemsWith('boxSeal', repeating)).not.toEqual([]);
  });

  it('signKeypair giving a public key that is not the secret key’s', () => {
    const mismatched: Break = (real, args) => {
      const result = real(...args);
      const [publicKey] = args as [Uint8Array];
      publicKey.set(sodium.crypto_sign_keypair().publicKey);
      return result;
    };
    expect(problemsWith('signKeypair', mismatched)).not.toEqual([]);
  });

  it('a problem names the call and both answers', () => {
    const [first] = problemsWith('pwhash', oneBitOff);
    expect(first).toMatch(
      /^crypto_pwhash of 16 bytes: native gave bytes 16 \w+, JavaScript gave bytes 16 \w+$/,
    );
  });
});
