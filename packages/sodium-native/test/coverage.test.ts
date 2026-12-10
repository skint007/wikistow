import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vite-plus/test';
import { BOUND } from '../src/bound.ts';

const clientSource = fileURLToPath(new URL('../../client/src', import.meta.url));

function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

// A libsodium function by its name on `sodium`. Its constants don't match:
// they end in capitals, as `crypto_sign_BYTES` does.
const CALL = /\bsodium\.((?:crypto|randombytes)_[a-z0-9_]+)\b/g;

// A call left in JavaScript on a phone still gives the right bytes, so no
// other test would notice, and it can be hundreds of times slower there.
it('every libsodium call the client library makes is native on a phone', () => {
  const files = sourceFiles(clientSource);
  const called = new Set<string>();
  for (const file of files) {
    for (const match of readFileSync(file, 'utf8').matchAll(CALL)) called.add(match[1] ?? '');
  }
  const bound: readonly string[] = BOUND;
  expect([...called].filter((name) => !bound.includes(name)).sort()).toEqual([]);
  // And nothing is bound that the client library doesn't call.
  expect(bound.filter((name) => !called.has(name)).sort()).toEqual([]);
  // The search found the client library at all.
  expect(files.length).toBeGreaterThan(30);
});
