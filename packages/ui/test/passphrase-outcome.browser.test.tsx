// What a passphrase change came to is kept until the person knows which
// passphrase opens their vault (#1323). The screens that say it are in
// apps/web/e2e/passphrase-change.spec.ts.
import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { onceUsed, passphraseOutcome } from '../src/vault/passphrase-outcome.ts';
import { vaultStore } from '../src/vault/store.ts';

// A stand-in session holds nothing to close.
vi.mock('@wikistow/client', async (original) => ({
  ...(await original<typeof import('@wikistow/client')>()),
  closeSession: () => {},
}));

const open = () =>
  vaultStore.unlock(
    {} as ClientContext,
    {
      accountId: 'sam',
      vaultKey: new Uint8Array(32),
      identity: { boxSecretKey: new Uint8Array(32), signSecretKey: new Uint8Array(32) },
      retired: [],
    } as unknown as UnlockedVault,
  );
beforeEach(open);
afterEach(() => {
  passphraseOutcome.settled();
  vaultStore.lock();
});
const said = () => passphraseOutcome.get('sam');

it('keeps a change nobody saw through the lock, for its own account', async () => {
  passphraseOutcome.landed('sam', 'changed');
  expect(await vaultStore.requestLock()).toBe(true);
  expect(said()).toBe('changed');
  expect(passphraseOutcome.get('kim')).toBeNull();
  passphraseOutcome.settled();
  expect(said()).toBeNull();
});

it('drops a change once seen, but not one nobody can tell', () => {
  passphraseOutcome.landed('sam', 'changed');
  passphraseOutcome.seen();
  expect(said()).toBeNull();
  passphraseOutcome.landed('sam', 'unknown');
  passphraseOutcome.seen();
  expect(said()).toBe('unknown');
  // The next try landed.
  passphraseOutcome.landed('sam', 'changed');
  passphraseOutcome.seen();
  expect(said()).toBeNull();
});

it('has a lock wait for a write on its way, and say what it came to, seen or not', async () => {
  const over = passphraseOutcome.writing();
  let locked = false;
  const locking = vaultStore.requestLock().then((done) => (locked = done));
  await new Promise((resolve) => setTimeout(resolve));
  expect(locked).toBe(false);
  passphraseOutcome.landed('sam', 'changed');
  over();
  // The form shows it for a moment, as the pointer that pressed Lock moves on.
  passphraseOutcome.seen();
  await locking;
  expect(locked).toBe(true);
  expect(said()).toBe('changed');
});

it('survives a reload', async () => {
  passphraseOutcome.landed('sam', 'unknown');
  const path = '../src/vault/passphrase-outcome.ts?reloaded';
  const again = (await import(
    /* @vite-ignore */ path
  )) as typeof import('../src/vault/passphrase-outcome.ts');
  expect(again.passphraseOutcome.get('sam')).toBe('unknown');
});

it('counts the first sign of someone there, once', () => {
  const seen = vi.fn();
  const stop = onceUsed(seen);
  window.dispatchEvent(new Event('pointermove'));
  window.dispatchEvent(new Event('keydown'));
  expect(seen).toHaveBeenCalledOnce();
  stop();
  const never = vi.fn();
  onceUsed(never)();
  window.dispatchEvent(new Event('pointermove'));
  expect(never).not.toHaveBeenCalled();
});
