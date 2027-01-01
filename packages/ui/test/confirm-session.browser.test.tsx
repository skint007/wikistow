import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { PLAIN, vaultStore } from '../src/vault/store.ts';

// What the web does once an offline unlock is confirmed (`useConfirmSession`).

const client = vi.hoisted(() => ({
  confirm: async (_ctx: unknown): Promise<string> => 'confirmed',
}));
vi.mock('@wikistow/client', async (original) => ({
  ...(await original<object>()),
  confirmSession: (ctx: unknown) => client.confirm(ctx),
}));

const { CryptoError, generateIdentity, IdentityId, InstallationId, TrustStore } =
  await import('@wikistow/client');
const { useConfirmSession } = await import('../src/vault/confirm.ts');
const { forgetKept, keptStore } = await import('../src/data/kept-store.ts');
const { rememberedInTab, rememberInBrowser, rememberInTab } =
  await import('../src/vault/tab-unlock.ts');

const vault = {
  identity: generateIdentity({ kind: 'human', id: IdentityId.parse('me') }),
  retired: [],
  vaultKey: new Uint8Array(32),
} as unknown as UnlockedVault;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let unmount = () => {};
afterEach(async () => {
  unmount();
  vaultStore.lock();
  await forgetKept();
});

for (const outdated of [true, false]) {
  it(`loads the trees and Trash again if others’ pages waited for it (${outdated}) (#1560)`, async () => {
    const trust = new TrustStore(InstallationId.parse('test'));
    if (outdated) trust.goByOwn([]);
    const ctx = {
      trust,
      keyring: { wipe() {} },
      revisions: { close() {} },
      spaces: new Map(),
      unconfirmed: { vaultVersion: 1 },
    } as unknown as ClientContext;
    let confirmed = false;
    client.confirm = async () => {
      // As `confirmSession`: the store goes, and the session is confirmed.
      ctx.trust = new TrustStore(InstallationId.parse('test'));
      delete ctx.unconfirmed;
      confirmed = true;
      return 'confirmed';
    };
    const loads: string[] = [];
    const titled = (kind: string) => ({
      queryKey: [PLAIN, kind],
      queryFn: () => {
        loads.push(`${kind} ${ctx.trust.byOwnOnly ? 'waiting' : 'confirmed'}`);
        return 'Recipes';
      },
      staleTime: Infinity,
    });
    function Shown() {
      useConfirmSession();
      useQuery(titled('tree'));
      useQuery(titled('trash'));
      return null;
    }
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Loaded before the connection was back.
    for (const kind of ['tree', 'trash']) queries.setQueryData([PLAIN, kind], 'Untitled');
    vaultStore.unlock(ctx, vault);
    const root = createRoot(document.createElement('div'));
    unmount = () => act(() => root.unmount());
    await act(async () =>
      root.render(
        <QueryClientProvider client={queries}>
          <Shown />
        </QueryClientProvider>,
      ),
    );
    await expect.poll(() => confirmed).toBe(true);
    await act(async () => {});
    expect(loads).toEqual(outdated ? ['tree confirmed', 'trash confirmed'] : []);
  });
}

// Two tabs of one browser (#1885): Sam unlocked offline in this one, and its
// check is on its way. What the other tab does is done to what they share: the
// browser's remembered unlock, and whose what's kept is.
const SAM = 'account-sam';
const ALEX = 'account-alex';

const keysOf = (accountId: string) =>
  ({
    accountId,
    identity: generateIdentity({ kind: 'human', id: IdentityId.parse(accountId) }),
    retired: [],
    vaultKey: new Uint8Array(32).fill(7),
  }) as unknown as UnlockedVault;

const sessionOf = (unconfirmed: boolean) =>
  ({
    trust: new TrustStore(InstallationId.parse('test')),
    contacts: {},
    keyring: { wipe() {} },
    revisions: { close() {} },
    spaces: new Map(),
    ...(unconfirmed && { unconfirmed: { vaultVersion: 1 } }),
  }) as unknown as ClientContext;

/** Whose what this browser keeps is. */
const keepAs = async (id: string) => (await keptStore()).store.keepAccount({ id, name: id });

/** Alex, in the other tab: signed in, and unlocked with the unlock remembered. */
async function alexInTheOtherTab() {
  await keepAs(ALEX);
  await rememberInBrowser(ALEX, new Uint8Array(32).fill(9), 4);
}

/** Whether the browser still opens Alex's vault at the next load. */
async function alexIsRemembered() {
  // This tab's own copy is another matter.
  sessionStorage.clear();
  return (await rememberedInTab(ALEX))?.version === 4;
}

/** Sam's tab, with its check on its way: what answers it. */
async function samChecking(vaultVersion = 1) {
  await keepAs(SAM);
  const ctx = sessionOf(true);
  ctx.unconfirmed = { vaultVersion };
  // Others' pages wait for the check, so a confirmed session loads the trees again.
  ctx.trust.goByOwn([]);
  let answer = (_outcome: string | Error) => {};
  let asked = 0;
  client.confirm = () => {
    asked += 1;
    return new Promise((resolve, reject) => {
      answer = (outcome) => (typeof outcome === 'string' ? resolve(outcome) : reject(outcome));
    });
  };
  function Shown() {
    useConfirmSession();
    return null;
  }
  const root = createRoot(document.createElement('div'));
  const queries = new QueryClient();
  const loadAgain = vi.spyOn(queries, 'invalidateQueries');
  vaultStore.unlock(ctx, keysOf(SAM));
  unmount = () => act(() => root.unmount());
  await act(async () =>
    root.render(
      <QueryClientProvider client={queries}>
        <Shown />
      </QueryClientProvider>,
    ),
  );
  await expect.poll(() => asked).toBe(1);
  return {
    ctx,
    loadAgain,
    /** Answer it, and wait until all that follows is over. */
    answer: async (outcome: string | Error) => {
      await act(async () => {
        answer(outcome);
        await settled();
      });
    },
  };
}

// Past every read of the browser's stores what follows an answer makes.
const settled = async () => {
  for (let i = 0; i < 5; i += 1) {
    await (await keptStore()).store.account();
    await new Promise((resolve) => setTimeout(resolve));
  }
  // In turn after any forgetting; reading as someone else would drop what is kept.
  await rememberInTab('nobody', new Uint8Array(32));
};

const ANSWERS: [string, () => string | Error][] = [
  ['confirmed', () => 'confirmed'],
  ['a passphrase changed elsewhere', () => 'passphrase-changed'],
  ['another installation', () => 'other-installation'],
  ['a vault in a newer format', () => 'update-app'],
  ['a contacts record that fails', () => new CryptoError('contacts-rollback', 'Older')],
  ['no answer', () => new Error('Failed to fetch')],
];

describe('a check answered once its session is over (#1885)', () => {
  it.each(ANSWERS)('leaves the next person’s vault and unlock alone: %s', async (_, outcome) => {
    const sam = await samChecking();
    vaultStore.lock({ forget: false });
    await alexInTheOtherTab();
    // Alex unlocked in this tab too.
    const alex = sessionOf(false);
    vaultStore.unlock(alex, keysOf(ALEX));
    await sam.answer(outcome());
    expect(vaultStore.get()).toMatchObject({ status: 'unlocked', ctx: alex });
    expect(sam.loadAgain).not.toHaveBeenCalled();
    expect(await alexIsRemembered()).toBe(true);
  });

  it.each(ANSWERS)('leaves it alone where the tab stays locked: %s', async (_, outcome) => {
    const sam = await samChecking();
    vaultStore.lock({ forget: false });
    await alexInTheOtherTab();
    await sam.answer(outcome());
    expect(await alexIsRemembered()).toBe(true);
  });

  it('leaves it alone where the tab locks while the check’s own lock saves what is typed', async () => {
    const sam = await samChecking();
    let saved = () => {};
    const guard = vi.fn(() => new Promise<boolean>((resolve) => (saved = () => resolve(true))));
    const drop = vaultStore.guardLock(guard);
    await sam.answer('passphrase-changed');
    await expect.poll(() => guard.mock.calls.length).toBe(1);
    vaultStore.lock({ forget: false });
    await alexInTheOtherTab();
    saved();
    await settled();
    drop();
    expect(await alexIsRemembered()).toBe(true);
  });

  it('forgets the unlock of the same person’s vault, locked for a sign-out given up', async () => {
    const sam = await samChecking();
    await rememberInBrowser(SAM, new Uint8Array(32).fill(7), 1);
    vaultStore.lock({ forget: false });
    await sam.answer('passphrase-changed');
    // Neither this tab's own copy, which names no version, nor the browser's.
    expect(await rememberedInTab(SAM)).toBeNull();
  });

  it('finds the next person’s unlock though they signed in as what is typed was being saved', async () => {
    const sam = await samChecking();
    let saved = () => {};
    const guard = vi.fn(() => new Promise<boolean>((resolve) => (saved = () => resolve(true))));
    const drop = vaultStore.guardLock(guard);
    await sam.answer('passphrase-changed');
    await expect.poll(() => guard.mock.calls.length).toBe(1);
    // Suspended meanwhile: this tab hasn't heard of them.
    await alexInTheOtherTab();
    saved();
    await expect.poll(() => vaultStore.get().status).toBe('locked');
    drop();
    expect(await alexIsRemembered()).toBe(true);
  });

  it('leaves the session opened over it, with no lock between, as what is typed was being saved', async () => {
    const sam = await samChecking();
    let saved = () => {};
    const guard = vi.fn(() => new Promise<boolean>((resolve) => (saved = () => resolve(true))));
    const drop = vaultStore.guardLock(guard);
    await sam.answer('passphrase-changed');
    await expect.poll(() => guard.mock.calls.length).toBe(1);
    // As Replace my keys opens one.
    const replaced = sessionOf(false);
    vaultStore.unlock(replaced, keysOf(SAM));
    saved();
    await settled();
    drop();
    expect(vaultStore.get()).toMatchObject({ status: 'unlocked', ctx: replaced });
  });

  it('leaves the unlock of the same person, who unlocked again since', async () => {
    const sam = await samChecking();
    vaultStore.lock({ forget: false });
    vaultStore.unlock(sessionOf(false), keysOf(SAM));
    await rememberInBrowser(SAM, new Uint8Array(32).fill(7), 2);
    await sam.answer('passphrase-changed');
    expect(vaultStore.get().status).toBe('unlocked');
    sessionStorage.clear();
    expect((await rememberedInTab(SAM))?.version).toBe(2);
  });

  it.each([true, false])(
    'leaves the unlock the same person remembered with the new passphrase in another tab, open here: %s (#1918)',
    async (open) => {
      const sam = await samChecking();
      if (!open) vaultStore.lock({ forget: false });
      await rememberInBrowser(SAM, new Uint8Array(32).fill(7), 2);
      await sam.answer('passphrase-changed');
      expect(vaultStore.get().status).toBe('locked');
      // This tab's own copy goes; the newer one opens the vault at the next load.
      expect((await rememberedInTab(SAM))?.version).toBe(2);
    },
  );

  it('leaves the unlock remembered with the new keys, where this one opened with the old (#1948)', async () => {
    // Against no version, as keys this browser replaced open.
    const sam = await samChecking(NaN);
    await rememberInBrowser(SAM, new Uint8Array(32).fill(7), 2);
    await sam.answer('passphrase-changed');
    expect(vaultStore.get().status).toBe('locked');
    expect((await rememberedInTab(SAM))?.version).toBe(2);
  });

  // A tab the browser suspended can take the answer before it hears who signed in.
  it.each(ANSWERS.slice(1, 5))(
    'locks, and forgets nothing of the next person’s, before it hears of them: %s',
    async (_, outcome) => {
      const sam = await samChecking();
      await alexInTheOtherTab();
      await sam.answer(outcome());
      expect(vaultStore.get().status).toBe('locked');
      expect(await alexIsRemembered()).toBe(true);
    },
  );
});

it.each(ANSWERS.slice(1, 5))(
  'locks the vault it checked, and forgets its unlock unless the app is too old for it: %s',
  async (name, outcome) => {
    const sam = await samChecking();
    await rememberInBrowser(SAM, new Uint8Array(32).fill(7), 1);
    await sam.answer(outcome());
    await expect.poll(() => vaultStore.get().status).toBe('locked');
    await settled();
    sessionStorage.clear();
    const kept = await rememberedInTab(SAM);
    expect(kept !== null).toBe(name === 'a vault in a newer format');
  },
);
