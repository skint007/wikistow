// Locking the vault waits for the saves of the session it ends, and not for
// one an earlier session left that the server never answers (#1654).
import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { expect, it, vi } from 'vite-plus/test';
// Guards the lock, as the page's reader loads it.
import '../src/page/reading-changes.tsx';
import { inTurn } from '../src/page/reading-changes-model.ts';
import { vaultStore } from '../src/vault/store.ts';

// A stand-in session holds nothing to close.
vi.mock('@wikistow/client', async (original) => ({
  ...(await original<typeof import('@wikistow/client')>()),
  closeSession: () => {},
}));

const open = () => {
  const ctx = {} as ClientContext;
  vaultStore.unlock(ctx, {
    accountId: 'sam',
    vaultKey: new Uint8Array(32),
    identity: { boxSecretKey: new Uint8Array(32), signSecretKey: new Uint8Array(32) },
    retired: [],
  } as unknown as UnlockedVault);
  return ctx;
};

it('waits for its own session’s saves only', async () => {
  // Ticked, and signed out on this computer before any answer.
  void inTurn(open(), 'page', () => new Promise(() => {}));
  vaultStore.lock();

  const ctx = open();
  let saved: () => void = () => {};
  void inTurn(ctx, 'page', () => new Promise<void>((resolve) => (saved = resolve)));
  let locked = false;
  const locking = vaultStore.requestLock().then((done) => (locked = done));
  // Whatever could settle without the save has by now.
  await new Promise((resolve) => setTimeout(resolve));
  expect(locked).toBe(false);
  saved();
  expect(await locking).toBe(true);
  expect(vaultStore.get().status).toBe('locked');
});

it('leaves the session after it alone, when it waited past a sign-out', async () => {
  const save = Promise.withResolvers<void>();
  void inTurn(open(), 'page', () => save.promise);
  // Locked by hand, which waits for the save; then signed out on this computer, and in again.
  const locking = vaultStore.requestLock();
  vaultStore.lock();
  const next = open();
  void inTurn(next, 'page', () => new Promise(() => {}));
  save.resolve();
  expect(await locking).toBe(false);
  expect(vaultStore.get()).toMatchObject({ status: 'unlocked', ctx: next });
  vaultStore.lock();
});

it('is over for a sign-out too, though the next session has locked by then', async () => {
  const save = Promise.withResolvers<void>();
  void inTurn(open(), 'page', () => save.promise);
  const goOn = vi.fn(async () => true);
  const signingOut = vaultStore.requestLock(undefined, { goOn });
  vaultStore.lock();
  open();
  vaultStore.lock();
  save.resolve();
  expect(await signingOut).toBe(false);
  expect(goOn).not.toHaveBeenCalled();
});

it('goes on where the vault only locked meanwhile, as when idle', async () => {
  const save = Promise.withResolvers<void>();
  void inTurn(open(), 'page', () => save.promise);
  const signingOut = vaultStore.requestLock();
  vaultStore.lock();
  save.resolve();
  expect(await signingOut).toBe(true);
});
