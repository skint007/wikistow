// The idle lock starts afresh for each session: replacing the keys opens a
// new one in place of the open one, with no lock between (#1684).
import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { idleLockDelay, useIdleLock } from '../src/vault/idle-lock.ts';
import { vaultStore } from '../src/vault/store.ts';

// A stand-in session holds nothing to close.
vi.mock('@wikistow/client', async (original) => ({
  ...(await original<typeof import('@wikistow/client')>()),
  closeSession: () => {},
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const MINUTES = 5;
const DELAY = MINUTES * 60_000;
const cleanups: (() => void)[] = [];

const open = () => {
  const ctx = {} as ClientContext;
  act(() =>
    vaultStore.unlock(ctx, {
      accountId: 'sam',
      vaultKey: new Uint8Array(32),
      identity: { boxSecretKey: new Uint8Array(32), signSecretKey: new Uint8Array(32) },
      retired: [],
    } as unknown as UnlockedVault),
  );
  return ctx;
};
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  idleLockDelay.set(MINUTES);
  open();
  const Idle = () => (useIdleLock(), null);
  const root = createRoot(document.createElement('div'));
  act(() => root.render(<Idle />));
  cleanups.push(() => act(() => root.unmount()));
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  act(() => vaultStore.lock());
  idleLockDelay.set(null);
  localStorage.clear();
  vi.useRealTimers();
});

/** A save the server hasn't answered, which the lock of the session it was made in waits for. */
function savingIn(ctx: ClientContext) {
  const save = Promise.withResolvers<void>();
  const guard = vi.fn(async () => {
    const now = vaultStore.get();
    if (now.status === 'unlocked' && now.ctx === ctx) await save.promise;
    return true;
  });
  cleanups.push(vaultStore.guardLock(guard));
  return { guard, answer: save.resolve };
}

const current = () => {
  const now = vaultStore.get();
  if (now.status !== 'unlocked') throw new Error('locked');
  return now.ctx;
};

it('locks the session after one whose idle lock still waits for a save', async () => {
  const { guard } = savingIn(current());
  await pass(DELAY);
  expect(guard).toHaveBeenCalledOnce();
  // The keys replaced while it waits.
  const next = open();
  await pass(DELAY - 1);
  expect(vaultStore.get()).toMatchObject({ status: 'unlocked', ctx: next });
  await pass(1);
  expect(vaultStore.get().status).toBe('locked');
});

it('leaves the session after it alone once that save is answered', async () => {
  const { guard, answer } = savingIn(current());
  await pass(DELAY);
  expect(guard).toHaveBeenCalledOnce();
  const next = open();
  answer();
  await pass(0);
  expect(vaultStore.get()).toMatchObject({ status: 'unlocked', ctx: next });
});
