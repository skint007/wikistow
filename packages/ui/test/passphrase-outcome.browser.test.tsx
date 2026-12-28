// What a passphrase change came to is kept until the person knows which
// passphrase opens their vault (#1323). The screens that say it are in
// apps/web/e2e/passphrase-change.spec.ts.
import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { idleLockDelay } from '../src/vault/idle-lock.ts';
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
  passphraseOutcome.settled('sam');
  vaultStore.lock();
});
const said = () => passphraseOutcome.get('sam');

it('keeps a change nobody saw through the lock, for its own account', async () => {
  passphraseOutcome.landed('sam', 'changed');
  expect(await vaultStore.requestLock()).toBe(true);
  expect(said()).toBe('changed');
  expect(passphraseOutcome.get('kim')).toBeNull();
  passphraseOutcome.settled('sam');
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
  const { over } = passphraseOutcome.writing('sam');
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

it('goes on without a write the server doesn’t answer, which nobody can tell until it is', async () => {
  vi.useFakeTimers();
  const { over } = passphraseOutcome.writing('sam');
  const locking = vaultStore.requestLock();
  await vi.advanceTimersByTimeAsync(4_000);
  expect(await locking).toBe(true);
  vi.useRealTimers();
  // Said from the start, so a tab closed now leaves it too.
  expect(said()).toBe('unknown');
  // Answered at last: the locked screen says it.
  passphraseOutcome.landed('sam', 'changed');
  over();
  expect(said()).toBe('changed');
});

it('puts back what was kept when a write is refused, as it changed nothing', () => {
  const first = passphraseOutcome.writing('sam');
  expect(said()).toBe('unknown');
  first.refused();
  expect(said()).toBeNull();
  passphraseOutcome.landed('sam', 'changed');
  passphraseOutcome.writing('sam').refused();
  expect(said()).toBe('changed');
  // Over already, as what landed is kept: nothing is put back.
  const landed = passphraseOutcome.writing('sam');
  passphraseOutcome.landed('sam', 'unknown');
  landed.over();
  landed.refused();
  expect(said()).toBe('unknown');
});

it('leaves another account’s alone', () => {
  passphraseOutcome.landed('sam', 'unknown');
  passphraseOutcome.settled('kim');
  passphraseOutcome.settling()('kim');
  expect(said()).toBe('unknown');
});

it('is every tab’s to know, and to settle', () => {
  passphraseOutcome.landed('sam', 'unknown');
  const stored = localStorage.getItem('wikistow.passphraseOutcome')!;
  passphraseOutcome.settled('sam');
  // As another tab keeps one, then unlocks.
  localStorage.setItem('wikistow.passphraseOutcome', stored);
  expect(said()).toBe('unknown');
  localStorage.removeItem('wikistow.passphraseOutcome');
  expect(said()).toBeNull();
});

it('keeps a change that landed while an unlock with the old passphrase was under way', () => {
  const settle = passphraseOutcome.settling();
  passphraseOutcome.landed('sam', 'changed');
  settle('sam');
  expect(said()).toBe('changed');
  passphraseOutcome.settling()('sam');
  expect(said()).toBeNull();
});

it('isn’t seen by what wakes a tab left past the idle lock’s delay', () => {
  idleLockDelay.set(5);
  localStorage.setItem('wikistow.lastActive', String(Date.now() - 6 * 60_000));
  const seen = vi.fn();
  const stop = onceUsed(seen);
  window.dispatchEvent(new Event('pointermove'));
  expect(seen).not.toHaveBeenCalled();
  localStorage.setItem('wikistow.lastActive', String(Date.now()));
  window.dispatchEvent(new Event('pointermove'));
  expect(seen).toHaveBeenCalledOnce();
  stop();
  idleLockDelay.set(null);
  localStorage.removeItem('wikistow.lastActive');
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
