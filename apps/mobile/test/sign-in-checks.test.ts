import sodium from 'libsodium-wrappers-sumo';
import { beforeAll, expect, it } from 'vite-plus/test';
import { signInProblems } from '../src/sign-in-checks.ts';

beforeAll(() => sodium.ready);

const tools = {
  randomBytes: (length: number) => crypto.getRandomValues(new Uint8Array(length)),
  sha256: (bytes: Uint8Array) => sodium.crypto_hash_sha256(bytes),
};

it('reads addresses and links, and makes the verifier, as the phone is checked to', () => {
  expect(signInProblems(tools)).toEqual([]);
});

it('notices a hash that is wrong', () => {
  const wrong = { ...tools, sha256: (bytes: Uint8Array) => tools.sha256(bytes).fill(0, 0, 1) };
  expect(signInProblems(wrong)).not.toEqual([]);
});

it('notices random bytes that never change', () => {
  const fixed = { ...tools, randomBytes: (length: number) => new Uint8Array(length).fill(7) };
  expect(signInProblems(fixed)).not.toEqual([]);
});
