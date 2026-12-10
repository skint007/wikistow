import { runTests } from './harness';
import { server } from './server';

/** One line of what a check found, shown on the screen and written to the log. */
export type Report = (line: string) => void;

const said = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

async function timed<T>(run: () => T | Promise<T>): Promise<{ value: T; ms: number }> {
  const started = Date.now();
  const value = await run();
  return { value, ms: Date.now() - started };
}

/**
 * What this engine has of the things the client library leans on. Not
 * `Intl.Segmenter` or `crypto.getRandomValues`: Hermes has neither, and
 * `polyfills.ts` has filled them in by now.
 */
function engine(report: Report): void {
  const hermes = (globalThis as { HermesInternal?: { getRuntimeProperties?: () => object } })
    .HermesInternal;
  report(`engine ${hermes ? JSON.stringify(hermes.getRuntimeProperties?.()) : 'not Hermes'}`);
  const has = {
    WebAssembly: typeof (globalThis as { WebAssembly?: unknown }).WebAssembly,
    structuredClone: typeof globalThis.structuredClone,
    TextDecoder: typeof globalThis.TextDecoder,
    ReadableStream: typeof globalThis.ReadableStream,
    AbortSignal: typeof globalThis.AbortSignal,
    'navigator.locks': typeof (globalThis.navigator as { locks?: unknown } | undefined)?.locks,
    BroadcastChannel: typeof globalThis.BroadcastChannel,
  };
  for (const [name, kind] of Object.entries(has)) report(`has ${name}: ${kind}`);
  builtins(report);
}

const compiles = (source: string, flags: string) => () => {
  try {
    new RegExp(source, flags);
    return true;
  } catch {
    return false;
  }
};

/** The newer built-ins the shared libraries use somewhere: which of them Hermes has. */
function builtins(report: Report): void {
  const probes: Record<string, () => unknown> = {
    'Array toSorted': () => Array.prototype.toSorted,
    'Array toReversed': () => Array.prototype.toReversed,
    'Array with': () => Array.prototype.with,
    'Array findLast': () => Array.prototype.findLast,
    'Array at': () => Array.prototype.at,
    'Object.groupBy': () => (Object as { groupBy?: unknown }).groupBy,
    'Object.hasOwn': () => Object.hasOwn,
    'Set union': () => (Set.prototype as { union?: unknown }).union,
    'Set difference': () => (Set.prototype as { difference?: unknown }).difference,
    'Set intersection': () => (Set.prototype as { intersection?: unknown }).intersection,
    'Set isSubsetOf': () => (Set.prototype as { isSubsetOf?: unknown }).isSubsetOf,
    'String isWellFormed': () => (String.prototype as { isWellFormed?: unknown }).isWellFormed,
    'String toWellFormed': () => (String.prototype as { toWellFormed?: unknown }).toWellFormed,
    'String replaceAll': () => 'aa'.replaceAll('a', 'b') === 'bb',
    'String normalize': () => 'e\u0301'.normalize('NFC') === '\u00e9',
    'AbortSignal.timeout': () => (AbortSignal as { timeout?: unknown }).timeout,
    'AbortSignal.any': () => (AbortSignal as { any?: unknown }).any,
    'Intl.Collator': () => Intl.Collator,
    'Intl.DateTimeFormat': () => Intl.DateTimeFormat,
    'Intl.NumberFormat': () => Intl.NumberFormat,
    'Intl.PluralRules': () => Intl.PluralRules,
    'Intl.ListFormat': () => (Intl as { ListFormat?: unknown }).ListFormat,
    'Intl.RelativeTimeFormat': () => Intl.RelativeTimeFormat,
    'Intl.DisplayNames': () => (Intl as { DisplayNames?: unknown }).DisplayNames,
    'RegExp lookbehind': compiles('(?<=a)b', ''),
    'RegExp named groups': compiles('(?<year>\\d{4})', ''),
    'RegExp \\p{L}': compiles('\\p{L}', 'u'),
    'RegExp v flag': compiles('[\\p{L}--[a-z]]', 'v'),
    'Error cause': () => new Error('x', { cause: 1 }).cause,
    'Symbol.dispose': () => (Symbol as { dispose?: unknown }).dispose,
    URL: () => new URL('https://example.com/a?b=1').searchParams.get('b') === '1',
    TextEncoder: () => new TextEncoder().encode('\u00e9').length === 2,
    queueMicrotask: () => globalThis.queueMicrotask,
    'performance.now': () => typeof globalThis.performance?.now === 'function',
  };
  const missing: string[] = [];
  for (const [name, probe] of Object.entries(probes)) {
    let found: unknown;
    try {
      found = probe();
    } catch {
      found = undefined;
    }
    if (!found) missing.push(name);
  }
  report(
    `built-ins missing ${missing.length} of ${Object.keys(probes).length}: ${missing.join(', ')}`,
  );
}

// What Node gives for the same input (WebAssembly libsodium, 92 ms there).
const PASSPHRASE_KEY = 'cb8f6c09154874ecb2e0375086d3b05bc3d7c160f7b5c6a06bb9bb468beaca06';

/**
 * Loads libsodium and times what a person waits for: the passphrase key
 * (Argon2id at the vault's limits), sealing a megabyte and hashing one. The
 * key is checked against Node's for the same input, and the hash is printed
 * to compare by eye.
 */
async function encryption(report: Report): Promise<boolean> {
  try {
    // Timed from before the import, which is when libsodium starts loading.
    const loaded = await timed(async () => {
      const module = await import('./sodium');
      await module.ready;
      return module;
    });
    const { sodium } = loaded.value;
    report(`libsodium ready in ${loaded.ms} ms`);

    const salt = new Uint8Array(sodium.crypto_pwhash_SALTBYTES).fill(7);
    const key = await timed(() =>
      sodium.crypto_pwhash(
        32,
        'correct horse battery staple',
        salt,
        sodium.crypto_pwhash_OPSLIMIT_INTERACTIVE,
        sodium.crypto_pwhash_MEMLIMIT_INTERACTIVE,
        sodium.crypto_pwhash_ALG_ARGON2ID13,
      ),
    );
    const right = sodium.to_hex(key.value) === PASSPHRASE_KEY;
    report(`passphrase key in ${key.ms} ms: ${right ? 'as Node' : 'FAILED, differs'}`);

    const megabyte = new Uint8Array(1024 * 1024).fill(42);
    const nonce = new Uint8Array(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES).fill(1);
    const sealed = await timed(() =>
      sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(megabyte, null, null, nonce, key.value),
    );
    report(`sealed 1 MiB in ${sealed.ms} ms`);
    const hashed = await timed(() => sodium.crypto_generichash(16, sealed.value, null));
    report(`hashed 1 MiB in ${hashed.ms} ms: ${sodium.to_hex(hashed.value)}`);
    return true;
  } catch (error) {
    report(`encryption FAILED: ${said(error)}`);
    return false;
  }
}

/** The client's own vector tests (`packages/client/test/vectors.test.ts`), run here. */
async function vectors(report: Report): Promise<void> {
  try {
    await import('../../../packages/client/test/vectors.test.ts');
  } catch (error) {
    report(`vectors FAILED to load: ${said(error)}`);
    return;
  }
  const { value: outcomes, ms } = await timed(runTests);
  // The tests register as their file loads, which happens once. A second run
  // without a reload, as after a Fast Refresh, finds none: that is no pass.
  if (outcomes.length === 0) {
    report('vectors FAILED: no tests ran. Reload the app to load them again');
    return;
  }
  const failed = outcomes.filter((outcome) => outcome.failure !== null);
  for (const { name, failure } of failed) report(`vector FAILED ${name}: ${failure}`);
  // Not `toSorted`: Hermes doesn't have it.
  const slowest = [...outcomes].sort((a, b) => b.ms - a.ms).slice(0, 3);
  for (const { name, ms: took } of slowest) report(`slowest ${took} ms: ${name}`);
  report(`vectors ${outcomes.length - failed.length} of ${outcomes.length} passed in ${ms} ms`);
}

/** The Markdown reader, the reader's HTML and the merge, which the vectors never call. */
async function library(report: Report): Promise<void> {
  try {
    const { libraryProblems } = await import('./library');
    const problems = libraryProblems();
    for (const problem of problems) report(`shared library FAILED: ${problem}`);
    if (problems.length === 0) report('shared library: Markdown, its HTML and a merge ran');
  } catch (error) {
    report(`shared library FAILED: ${said(error)}`);
  }
}

export async function runChecks(report: Report): Promise<void> {
  engine(report);
  // The client library calls libsodium as it loads, so libsodium comes first.
  if (await encryption(report)) {
    await vectors(report);
    await library(report);
    await server(report);
  }
  report('done');
}
