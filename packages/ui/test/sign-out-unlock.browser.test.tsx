// While a sign-out is on its way, the vault stays locked in every tab: what
// is typed after unlocking again would be deleted with the rest of what's
// kept, once the server answers (#1649).
import { CryptoError, type UnlockedVault } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { act, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';

const SAM = vi.hoisted(() => '018f3f0a-0000-7000-8000-000000000001');
const ALEX = '018f3f0a-0000-7000-8000-000000000009';
const ME = {
  account: {
    id: SAM,
    email: 'sam@example.com',
    name: 'Sam',
    role: 'user' as const,
    theme: 'system' as const,
    language: 'system' as const,
    languageChosenAt: null,
    avatar: null,
    listed: true,
  },
  session: { createdAt: '2026-12-27T00:00:00.000Z' },
  identity: null,
};
/** The vault a rotation makes, as the server serves it once it landed. */
const ROTATED = vi.hoisted(() => ({
  format: 1,
  accountId: SAM,
  keyring: { nonce: 'new', ciphertext: 'new' },
}));
const pages = vi.hoisted(() => ({
  /** Setup's vault registered. */
  register: vi.fn(async () => {}),
  /** Before a new passphrase is saved. */
  beforeRewrap: vi.fn(async () => {}),
  /** The vault keys a new passphrase was asked for. */
  rewrapped: [] as Uint8Array[],
  /** A wrapper kept for unlocking offline. */
  keep: vi.fn(async (_store: unknown, _served: { before?: unknown }) => {}),
  /** Before an unlock's session starts, as while the server answers. */
  beforeSession: async () => {},
  /** The wrapper an unlock opens: by default the one kept, as offline. */
  served: async (): Promise<object> => ({ wrapper: { format: 1 }, version: 1, keptAt: 1 }),
  /** Before keys come back, opened or made. */
  beforeKeys: vi.fn(async () => {}),
  /** The keys that came back, in that order. */
  keys: [] as UnlockedVault[],
}));
// The person's vault, opened with any key, and a session that asks no server.
vi.mock('@wikistow/client', async (original) => {
  const client = await original<typeof import('@wikistow/client')>();
  const vault = async (accountId = SAM) => {
    await pages.beforeKeys();
    const keys = {
      accountId,
      vaultKey: new Uint8Array(32).fill(1),
      identity: {
        public: {
          id: '018f3f0a-0000-7000-8000-000000000002',
          kind: 'human',
          keyVersion: 1,
          boxPublicKey: 'A'.repeat(43),
          signPublicKey: 'A'.repeat(43),
        },
        boxSecretKey: new Uint8Array(32),
        signSecretKey: new Uint8Array(32),
      },
      retired: [],
    } as unknown as UnlockedVault;
    pages.keys.push(keys);
    return keys;
  };
  return {
    ...client,
    vaultWrapper: () => pages.served(),
    inlineVaultCrypto: { ...client.inlineVaultCrypto, unlock: async () => vault() },
    openSession: async () => {
      await pages.beforeSession();
      return { identity: { public: { keyVersion: 1 } }, contacts: { book: { mark: null } } };
    },
    closeSession: () => {},
    keepWrapper: pages.keep,
    replaceKeysOperations: {
      ...client.replaceKeysOperations,
      judgeUnlock: () => 'ok',
      keepableAgents: async () => [],
      prepareRotation: async () => ({
        vault: await vault(),
        recoveryKey: 'AAAA',
        request: { rotation: {}, wrapper: ROTATED },
      }),
      rotationHash: () => 'hash',
      sendRotation: async () => {},
    },
    contactsOperations: {
      ...client.contactsOperations,
      readContacts: async () => ({ payloads: {} }),
    },
    agentOperations: { ...client.agentOperations, listAgents: async () => [] },
    rotatedShareOperations: { ...client.rotatedShareOperations, ownedSpaces: async () => [] },
    // The pages' steps, whatever is typed in them.
    confirmNewPassphrase: async () => ({ value: 'a passphrase' }),
    prepareVault: async ({ accountId }: { accountId: string }) => ({
      vault: await vault(accountId),
      recoveryKey: 'AAAA',
    }),
    recoveryGroups: () => ['AAAA'],
    pickGroups: () => [0],
    groupsTyped: () => true,
    registerVault: async () => {
      await pages.register();
      return {};
    },
    spaceOperations: { ...client.spaceOperations, createSpace: async () => {} },
    openVault: async () => vault(),
    changeVaultPassphrase: async (given: {
      vault: UnlockedVault;
      keptNow?: () => Promise<unknown>;
    }) => {
      const before = await given.keptNow?.();
      await pages.beforeRewrap();
      pages.rewrapped.push(given.vault.vaultKey.slice());
      return { before };
    },
  };
});
const client = await import('@wikistow/client');
const { accountRoutes, vaultRoutes } = await import('@wikistow/contracts');
const { api, installationQuery, meQuery } = await import('../src/api.ts');
const { ReauthProvider } = await import('../src/auth/reauth.tsx');
const { connection } = await import('../src/data/connection.ts');
const { openUnlessSigningOut } = await import('../src/auth/signing-out.ts');
const { forgetKept, keptMe, keptStore, meKeeper } = await import('../src/data/kept-store.ts');
const { signedInAs } = await import('../src/vault/account-switch.ts');
const { Route: Recover } = await import('../src/routes/_app/vault/recover.tsx');
const { Route: Setup } = await import('../src/routes/_app/vault/setup.tsx');
const { ReplaceKeys } = await import('../src/settings/replace-keys.tsx');
const { OneOpen, SettingsCard } = await import('../src/settings/rows.tsx');
const { ChangePassphrase } = await import('../src/settings/vault.tsx');
const { workerVaultCrypto } = await import('../src/vault/worker-crypto.ts');
const { useSignOut } = await import('../src/shell/rail.tsx');
const { noLongerOpens, restoreInTab, unlockWith } = await import('../src/vault/open.ts');
const { signedOutElsewhere } = await import('../src/vault/other-tabs.ts');
const { passphraseOutcome } = await import('../src/vault/passphrase-outcome.ts');
const { rememberInTab } = await import('../src/vault/tab-unlock.ts');
const { vaultMessage } = await import('../src/vault/messages.ts');
const { vaultStore } = await import('../src/vault/store.ts');

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  // What a passphrase change came to, which a sign-out says first.
  passphraseOutcome.settled(SAM);
  vaultStore.lock();
  pages.beforeSession = async () => {};
  pages.served = async () => ({ wrapper: { format: 1 }, version: 1, keptAt: 1 });
  pages.beforeKeys.mockReset();
  pages.keys = [];
  pages.register.mockClear();
  pages.keep.mockClear();
  pages.rewrapped = [];
  pages.beforeRewrap.mockClear();
  vi.restoreAllMocks();
  await forgetKept();
});

const unlock = () =>
  unlockWith({ kind: 'vault-key', vaultKey: new Uint8Array(32) }, vaultStore.epoch());

/** The app with Sign out, whose request the server answers only when told to, and `Page` under it. */
async function mount(Page: ComponentType = () => null, me = ME) {
  let answer: (response: Response) => void = () => {};
  const asked = vi.fn();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname !== '/api/auth/sign-out') return Response.json({});
    asked();
    return new Promise((resolve) => (answer = resolve));
  });
  const root = createRootRoute({ component: Outlet });
  function Home() {
    const { signOut, failed } = useSignOut();
    return (
      <>
        <button onClick={() => void signOut()}>Sign out</button>
        {failed && <p>Not signed out</p>}
        <ReauthProvider>
          <Page />
        </ReauthProvider>
      </>
    );
  }
  const home = createRoute({ getParentRoute: () => root, path: '/', component: Home });
  const signIn = createRoute({
    getParentRoute: () => root,
    path: '/sign-in',
    component: () => <p>Signed out</p>,
  });
  const unlockPage = createRoute({
    getParentRoute: () => root,
    path: '/vault/unlock',
    component: () => <p>Unlock page</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([home, signIn, unlockPage]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  // What's kept is theirs, as the app sees to before any page of it.
  signedInAs(me.account.id);
  await (
    await meKeeper()
  )(me);
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queries.setQueryData(meQuery.queryKey, me);
  const container = document.createElement('div');
  document.body.append(container);
  const drawn = createRoot(container);
  await act(async () =>
    drawn.render(
      <QueryClientProvider client={queries}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    ),
  );
  cleanups.push(async () => {
    // One left unanswered would hold the session turn from the next test's.
    await act(async () => answer(Response.json({ message: 'No' }, { status: 500 })));
    act(() => drawn.unmount());
    container.remove();
  });
  const press = () => act(async () => container.querySelector('button')!.click());
  return {
    container,
    queries,
    press,
    asked,
    answer: (response: Response) => answer(response),
  };
}

it('keeps the vault locked until the server answers, and a failed one lets it open', async () => {
  const { container, press, asked, answer } = await mount();
  await unlock();
  await press();
  await expect.poll(() => asked.mock.calls.length).toBe(1);
  expect(vaultStore.get().status).toBe('locked');

  const refused: unknown = await unlock().catch((error: unknown) => error);
  expect(vaultMessage(refused)).toContain('signing out');
  expect(vaultStore.get().status).toBe('locked');

  await act(async () => answer(Response.json({ message: 'No' }, { status: 500 })));
  await expect.poll(() => container.textContent).toContain('Not signed out');
  await unlock();
  expect(vaultStore.get().status).toBe('unlocked');
});

/** Another tab signing out: its lock is all this one sees of it. Resolves to what ends it. */
async function signingOutElsewhere(): Promise<() => Promise<unknown>> {
  let end: () => void = () => {};
  const held = new Promise<void>((resolve) => (end = resolve));
  let other: Promise<unknown> = Promise.resolve();
  await new Promise<void>((resolve) => {
    other = navigator.locks.request('wikistow-signing-out', { mode: 'shared' }, () => {
      resolve();
      return held;
    });
  });
  cleanups.push(() => end());
  return () => (end(), other);
}

it('keeps it locked while another tab signs out, and opens once that has ended', async () => {
  const end = await signingOutElsewhere();
  const refused: unknown = await unlock().catch((error: unknown) => error);
  expect(vaultMessage(refused)).toContain('signing out');
  expect(vaultStore.get().status).toBe('locked');
  await end();
  await unlock();
  expect(vaultStore.get().status).toBe('unlocked');
});

it('lets no other tab begin one between the check and the vault opening', async () => {
  let begun: unknown = 'not asked';
  let asked: Promise<unknown> = Promise.resolve();
  await openUnlessSigningOut(() => {
    // Another tab's Sign out, chosen just now.
    asked = navigator.locks.request(
      'wikistow-signing-out',
      { mode: 'shared', ifAvailable: true },
      (lock) => (begun = lock),
    );
  });
  await asked;
  expect(begun).toBeNull();
});

it('waits for another tab opening its vault, rather than say it signs out', async () => {
  let opened: () => void = () => {};
  const opening = new Promise<void>((resolve) => (opened = resolve));
  let other: Promise<unknown> = Promise.resolve();
  await new Promise<void>((resolve) => {
    other = navigator.locks.request('wikistow-signing-out', () => {
      resolve();
      return opening;
    });
  });
  // The other tab's vault is open once this one has found the lock taken.
  const request = navigator.locks.request.bind(navigator.locks);
  const taken = vi.fn(() => opened());
  vi.spyOn(navigator.locks, 'request').mockImplementation(((
    name: string,
    options: LockOptions,
    work: (lock: Lock | null) => unknown,
  ) =>
    request(name, options, (lock) => {
      if (!lock) taken();
      return work(lock);
    })) as typeof request);
  const open = vi.fn();
  await openUnlessSigningOut(open);
  await other;
  expect(taken).toHaveBeenCalled();
  expect(open).toHaveBeenCalledOnce();
});

/** A vault another page opened. */
const otherKeys = () =>
  ({
    vaultKey: new Uint8Array(32).fill(1),
    identity: { boxSecretKey: new Uint8Array(32), signSecretKey: new Uint8Array(32) },
    retired: [],
  }) as unknown as UnlockedVault;

it('wipes only its own keys when refused, not those another page opened since', async () => {
  let start: () => void = () => {};
  const waiting = vi.fn(() => new Promise<void>((resolve) => (start = resolve)));
  pages.beforeSession = waiting;
  const unlocking = unlock().catch(vaultMessage);
  await expect.poll(() => waiting.mock.calls.length).toBe(1);
  // Left for recovery, which opened the vault with the recovery key.
  const recovered = vaultStore.stage(otherKeys());
  await signingOutElsewhere();
  start();
  expect(await unlocking).toContain('signing out');
  expect(recovered.vaultKey).toEqual(new Uint8Array(32).fill(1));
});

it.each([
  ['dropped, as by leaving the unlock page', () => vaultStore.dropStaged()],
  ['replaced, as by recovery', () => void vaultStore.stage(otherKeys())],
])('opens nothing with keys that were %s (#1676)', async (_how, wipe) => {
  let start: () => void = () => {};
  const waiting = vi.fn(() => new Promise<void>((resolve) => (start = resolve)));
  pages.beforeSession = waiting;
  const unlocking = unlock().catch((error: unknown) => error);
  await expect.poll(() => waiting.mock.calls.length).toBe(1);
  wipe();
  start();
  expect(await unlocking).toBeInstanceOf(Error);
  expect(vaultStore.get().status).toBe('locked');
});

it('keeps a remembered unlock whose keys were wiped as its session started (#1676)', async () => {
  pages.beforeSession = async () => {
    vaultStore.dropStaged();
    // As the contacts record does, read with keys that are all zeroes.
    throw new CryptoError('decrypt-failed', 'No');
  };
  const refused: unknown = await unlock().catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(Error);
  expect(noLongerOpens(refused)).toBe(false);
});

const wiped = ({ vaultKey }: UnlockedVault) => vaultKey.every((byte) => byte === 0);

it('leaves the keys of the next unlock alone when a lock overtook it (#1694)', async () => {
  const opens: (() => void)[] = [];
  const opening = () => new Promise<void>((resolve) => opens.push(resolve));
  pages.beforeKeys.mockImplementation(opening);
  const first = unlock().catch(vaultMessage);
  await expect.poll(() => opens.length).toBe(1);
  vaultStore.lock();
  let start: () => void = () => {};
  const waiting = vi.fn(() => new Promise<void>((resolve) => (start = resolve)));
  pages.beforeSession = waiting;
  const second = unlock();
  await expect.poll(() => opens.length).toBe(2);
  // The second has staged its keys as the first's come.
  opens[1]!();
  await expect.poll(() => waiting.mock.calls.length).toBe(1);
  opens[0]!();
  expect(await first).toContain('locked');
  start();
  const opened = await second;
  expect(vaultStore.get()).toMatchObject({ status: 'unlocked', vault: opened });
  expect(wiped(opened)).toBe(false);
  // The first's own keys, which came last.
  expect(wiped(pages.keys[1]!)).toBe(true);
});

it('leaves no keys in memory when the session doesn’t start (#1695)', async () => {
  pages.beforeSession = async () => {
    throw new Error('No session');
  };
  expect(await unlock().catch(vaultMessage)).toContain('No session');
  expect(vaultStore.get().status).toBe('locked');
  expect(pages.keys.map(wiped)).toEqual([true]);
});

/** Sam's vault as the server serves it, so an unlock keeps it. */
const SERVED = { wrapper: { format: 1, accountId: SAM }, version: 1, keptAt: null };
const signedInElsewhere = async () => {
  const keep = await meKeeper();
  await keep({ ...ME, account: { ...ME.account, id: ALEX, name: 'Alex' } });
};
const anchorKept = async () =>
  (await client.keptUnlock((await keptStore()).store).anchor())?.anchor.id ?? null;

it.each(['the wrapper', 'the keys', 'the session'])(
  'keeps nothing over the next person’s when they sign in before it has %s (#1723)',
  async (late) => {
    await mount();
    // In another tab, which this one hasn't heard.
    const comes = (what: string) => (late === what ? signedInElsewhere() : Promise.resolve());
    pages.served = async () => {
      await comes('the wrapper');
      return SERVED;
    };
    // What the unlock kept before then went with the rest of what was Sam's.
    pages.beforeKeys.mockImplementation(async () => {
      await comes('the keys');
      if (late === 'the keys') pages.keep.mockClear();
    });
    pages.beforeSession = async () => {
      await comes('the session');
      if (late === 'the session') pages.keep.mockClear();
    };
    await unlock();
    expect(pages.keep).not.toHaveBeenCalled();
    expect(await anchorKept()).toBeNull();
  },
);

it('keeps the wrapper and the keys’ anchor for the account that unlocked', async () => {
  await mount();
  pages.served = async () => SERVED;
  await unlock();
  expect(pages.keep).toHaveBeenCalled();
  expect(await anchorKept()).toBe(pages.keys[0]!.identity.public.id);
});

/** Press the page's own button, its form filled in however the browser asks. */
async function submit(container: HTMLElement) {
  const form = container.querySelector('form')!;
  form.noValidate = true;
  for (const input of form.querySelectorAll('input')) input.value = 'AAAA';
  await act(async () => form.requestSubmit());
}

const button = (container: HTMLElement, name: string) =>
  [...container.querySelectorAll('button')].find(
    (each) => (each.getAttribute('aria-label') ?? each.textContent) === name,
  )!;

it.each([false, true])(
  'keeps a changed passphrase’s wrapper, unless someone else signed in as it was sent (#1737): %s',
  async (elsewhere) => {
    const { container } = await mount(() => (
      <OneOpen>
        <SettingsCard>
          <ChangePassphrase />
        </SettingsCard>
      </OneOpen>
    ));
    await act(async () => void (await unlock()));
    await act(async () => button(container, 'Change passphrase').click());
    pages.keep.mockClear();
    pages.beforeRewrap.mockImplementationOnce(async () => {
      // In another tab, which this one hasn't heard.
      if (elsewhere) await signedInElsewhere();
    });
    await submit(container);
    await expect.poll(() => container.textContent).toContain('Your passphrase is changed');
    expect(pages.keep).toHaveBeenCalledTimes(elsewhere ? 0 : 1);
    // With what was kept as it was sent, nothing here, so a later change is never undone (#1886).
    if (!elsewhere) expect(pages.keep.mock.calls[0]![1].before).toBeNull();
  },
);

it.each(['never', 'before the anchor', 'before the wrapper'])(
  'keeps what follows replaced keys, unless someone else signs in: %s (#1737)',
  async (when) => {
    const { container, queries } = await mount(ReplaceKeys);
    queries.setQueryData(installationQuery.queryKey, { identityRotation: true } as never);
    await act(async () => void (await unlock()));
    vi.spyOn(workerVaultCrypto, 'unlock').mockRejectedValue(
      new CryptoError('decrypt-failed', 'Another passphrase'),
    );
    let sent = false;
    // As the last request goes: who is signed in is read again after, which lets go of what's kept.
    let anchor: string | null = null;
    vi.spyOn(api, 'call').mockImplementation(async (route) => {
      // Each answer was Sam's when the server gave it; Alex then signs in elsewhere.
      if ((route as unknown) === accountRoutes.me) {
        if (sent && when === 'before the anchor') await signedInElsewhere();
        return ME as never;
      }
      if ((route as unknown) === vaultRoutes.getVault) {
        if (sent) anchor = await anchorKept();
        if (sent && when === 'before the wrapper') await signedInElsewhere();
        return { wrapper: ROTATED, version: 2 } as never;
      }
      return {} as never;
    });
    await act(async () => button(container, 'Start replace my keys').click());
    const form = () => container.querySelector('form');
    await expect
      .poll(() => form()?.querySelector<HTMLButtonElement>('[type=submit]')?.disabled)
      .toBe(false);
    await submit(container);
    await expect
      .poll(() => container.querySelector('[data-testid=rotation-recovery-key]'))
      .not.toBeNull();
    pages.keep.mockClear();
    sent = true;
    await submit(container);
    await expect.poll(() => container.textContent).toContain('Your keys are replaced');
    expect(pages.keep).toHaveBeenCalledTimes(when === 'never' ? 1 : 0);
    if (when === 'never') expect(pages.keep.mock.calls[0]![1].before).toBeNull();
    expect(anchor).toBe(when === 'before the anchor' ? null : pages.keys[0]!.identity.public.id);
  },
);

it('registers no vault while another tab signs out', async () => {
  const { container } = await mount(Setup.options.component as ComponentType);
  await submit(container);
  await expect.poll(() => container.querySelector('[data-testid=recovery-key]')).not.toBeNull();
  const end = await signingOutElsewhere();
  await submit(container);
  await expect.poll(() => container.textContent).toContain('signing out');
  expect(pages.register).not.toHaveBeenCalled();
  // The same recovery key, once that has ended.
  await end();
  await submit(container);
  await expect.poll(() => vaultStore.get().status).toBe('unlocked');
  expect(pages.register).toHaveBeenCalledOnce();
});

it('changes no passphrase in recovery while another tab signs out', async () => {
  const { container } = await mount(Recover.options.component as ComponentType);
  await submit(container);
  await expect.poll(() => container.querySelector('#recovery-key')).toBeNull();
  const end = await signingOutElsewhere();
  await submit(container);
  await expect.poll(() => container.textContent).toContain('signing out');
  expect(pages.rewrapped).toEqual([]);
  // With the keys it holds still, once that has ended.
  await end();
  await submit(container);
  await expect.poll(() => vaultStore.get().status).toBe('unlocked');
  expect(pages.rewrapped).toEqual([new Uint8Array(32).fill(1)]);
});

it.each([
  ['setup', Setup, pages.register],
  ['recovery', Recover, pages.beforeRewrap],
])(
  'lets %s end as another tab signs out, then locks what it opened (#1672)',
  async (_, Page, sends) => {
    const { container } = await mount(Page.options.component as ComponentType);
    await submit(container);
    await expect.poll(() => container.querySelector('#recovery-key')).toBeNull();
    let answered: () => void = () => {};
    sends.mockImplementationOnce(() => new Promise((resolve) => (answered = resolve)));
    await submit(container);
    await expect.poll(() => sends.mock.calls.length).toBe(1);
    // Another tab's Sign out, chosen while the server hasn't answered yet.
    await signingOutElsewhere();
    const channel = new BroadcastChannel('wikistow-lock-tabs');
    cleanups.push(() => channel.close());
    const says: unknown[] = [];
    channel.onmessage = ({ data }: MessageEvent<{ answer?: string }>) => says.push(data.answer);
    channel.postMessage({ signOut: 'one' });
    await expect.poll(() => says).toEqual(['here']);
    const opened = vi.fn();
    cleanups.push(
      vaultStore.subscribe(() => vaultStore.get().status === 'unlocked' && void opened()),
    );
    await act(async () => answered());
    await expect.poll(() => says).toEqual(['here', 'locked']);
    expect(opened).toHaveBeenCalledOnce();
    expect(vaultStore.get().status).toBe('locked');
  },
);

/** Choose Sign out, and have the server refuse it. */
async function failToSignOut({
  container,
  press,
  asked,
  answer,
}: Awaited<ReturnType<typeof mount>>) {
  await press();
  await expect.poll(() => asked.mock.calls.length).toBe(1);
  await act(async () => answer(Response.json({ message: 'No' }, { status: 500 })));
  await expect.poll(() => container.textContent).toContain('Not signed out');
}

/** Told of a vault opening, for a test that none does. */
function vaultOpened() {
  const opened = vi.fn();
  cleanups.push(
    vaultStore.subscribe(() => vaultStore.get().status === 'unlocked' && void opened()),
  );
  return opened;
}

it('registers the vault it made after a failed sign-out, and asks for its passphrase (#1686)', async () => {
  const app = await mount(Setup.options.component as ComponentType);
  const { container } = app;
  const opened = vaultOpened();
  await submit(container);
  await expect.poll(() => container.querySelector('[data-testid=recovery-key]')).not.toBeNull();
  await failToSignOut(app);
  // The recovery key shown is still the one: nothing starts over.
  expect(container.querySelector('[data-testid=recovery-key]')).not.toBeNull();
  await submit(container);
  await expect.poll(() => container.textContent).toContain('Unlock page');
  expect(pages.register).toHaveBeenCalledOnce();
  expect(opened).not.toHaveBeenCalled();
});

it.each([
  ['setup', Setup, pages.register],
  ['recovery', Recover, pages.beforeRewrap],
])(
  'asks for the passphrase when %s lands after a lock, and keeps nothing (#1686)',
  async (_, Page, sends) => {
    const { container } = await mount(Page.options.component as ComponentType);
    const opened = vaultOpened();
    await submit(container);
    await expect.poll(() => container.querySelector('#recovery-key')).toBeNull();
    let answered: () => void = () => {};
    sends.mockImplementationOnce(() => new Promise((resolve) => (answered = resolve)));
    await submit(container);
    await expect.poll(() => sends.mock.calls.length).toBe(1);
    await act(async () => vaultStore.lock());
    // Not back a step while the change may still land.
    expect(container.querySelector('#recovery-key')).toBeNull();
    await act(async () => answered());
    await expect.poll(() => container.textContent).toContain('Unlock page');
    expect(opened).not.toHaveBeenCalled();
    expect(pages.keep).not.toHaveBeenCalled();
  },
);

it.each([
  ['setup', Setup],
  ['recovery', Recover],
])(
  'zeroes the keys of %s that come once it was left or the vault locked (#1708)',
  async (_, Page) => {
    const { container } = await mount(Page.options.component as ComponentType);
    for (const leave of [
      () => vaultStore.lock(),
      // As the router calls it.
      () => (Page.options.onLeave as unknown as () => void)(),
    ]) {
      let come: () => void = () => {};
      const waiting = vi.fn(() => new Promise<void>((resolve) => (come = resolve)));
      pages.beforeKeys.mockImplementationOnce(waiting);
      await submit(container);
      await expect.poll(() => waiting.mock.calls.length).toBe(1);
      await act(async () => leave());
      // Another page's, opened since.
      const theirs = vaultStore.stage(otherKeys());
      await act(async () => come());
      await expect.poll(() => container.textContent).toContain('locked');
      expect(wiped(pages.keys.at(-1)!)).toBe(true);
      expect(vaultStore.isStaged(theirs)).toBe(true);
      expect(wiped(theirs)).toBe(false);
      vaultStore.dropStaged();
    }
    // Tried again, it goes on.
    await submit(container);
    await expect.poll(() => container.textContent).not.toContain('locked');
    expect(vaultStore.isStaged(pages.keys.at(-1)!)).toBe(true);
  },
);

it('asks for the recovery key again after a failed sign-out (#1686)', async () => {
  const app = await mount(Recover.options.component as ComponentType);
  const { container } = app;
  await submit(container);
  await expect.poll(() => container.querySelector('#recovery-key')).toBeNull();
  await failToSignOut(app);
  await expect.poll(() => container.querySelector('#recovery-key')).not.toBeNull();
  expect(container.textContent).toContain('locked');
  await submit(container);
  await expect.poll(() => container.querySelector('#recovery-key')).toBeNull();
  await submit(container);
  await expect.poll(() => vaultStore.get().status).toBe('unlocked');
  // With the keys opened again, never the wiped ones.
  expect(pages.rewrapped).toEqual([new Uint8Array(32).fill(1)]);
});

it('goes nowhere where another account has signed in since (#1686)', async () => {
  const { container, queries } = await mount(Setup.options.component as ComponentType);
  await submit(container);
  await expect.poll(() => container.querySelector('[data-testid=recovery-key]')).not.toBeNull();
  await act(async () => vaultStore.lock());
  // As another tab signed in as them, read again here.
  queries.setQueryData(meQuery.queryKey, {
    ...ME,
    account: { ...ME.account, id: ALEX },
  } as never);
  await submit(container);
  await expect.poll(() => pages.register.mock.calls.length).toBe(1);
  await expect.poll(() => container.querySelector('button[type=submit]:disabled')).toBeNull();
  expect(container.textContent).not.toContain('Unlock page');
  // Nor is the vault noted as theirs.
  expect(queries.getQueryData(meQuery.queryKey)?.identity).toBeNull();
});

it.each([
  ['its keys were wiped', () => vaultStore.lock(), 'Unlock page'],
  ['all went well', () => {}, null],
])('never leads back to setup once a vault is registered: %s (#1686)', async (_, before, shows) => {
  // Who is signed in is as it was before the vault, as where the server couldn't be asked again.
  const { container, queries } = await mount(Setup.options.component as ComponentType);
  await submit(container);
  await expect.poll(() => container.querySelector('[data-testid=recovery-key]')).not.toBeNull();
  const setUp = () =>
    Promise.resolve(Setup.options.beforeLoad!({ context: { queryClient: queries } } as never)).then(
      () => 'setup',
      (redirect: unknown) => (redirect as { options: { to: string } }).options.to,
    );
  expect(await setUp()).toBe('setup');
  await act(async () => before());
  await submit(container);
  if (shows) await expect.poll(() => container.textContent).toContain(shows);
  // As Back, or home, asks.
  await expect.poll(setUp).toBe('/vault/unlock');
});

it('goes nowhere once setup was left, and opens nothing (#1686)', async () => {
  const app = await mount(Setup.options.component as ComponentType);
  const { container } = app;
  const opened = vaultOpened();
  await submit(container);
  await expect.poll(() => container.querySelector('[data-testid=recovery-key]')).not.toBeNull();
  let answered: () => void = () => {};
  pages.register.mockImplementationOnce(() => new Promise((resolve) => (answered = resolve)));
  await submit(container);
  await expect.poll(() => pages.register.mock.calls.length).toBe(1);
  await app.press();
  await expect.poll(() => app.asked.mock.calls.length).toBe(1);
  await act(async () => app.answer(Response.json({ success: true })));
  await expect.poll(() => container.textContent).toContain('Signed out');
  await act(async () => answered());
  // The other tabs' lock goes once setup has ended.
  await expect
    .poll(async () => (await navigator.locks.query()).held!.map(({ name }) => name))
    .not.toContainEqual(expect.stringContaining('wikistow-vault-open'));
  expect(container.textContent).toContain('Signed out');
  expect(opened).not.toHaveBeenCalled();
  expect(pages.keep).not.toHaveBeenCalled();
});

it('doesn’t open again from the unlock it kept once locked for another tab’s sign-out (#1672)', async () => {
  await unlock();
  await rememberInTab(SAM, new Uint8Array(32).fill(1));
  const end = await signingOutElsewhere();
  const channel = new BroadcastChannel('wikistow-lock-tabs');
  cleanups.push(() => channel.close());
  channel.postMessage({ signOut: 'one' });
  await expect.poll(() => vaultStore.get().status).toBe('locked');
  // Given up, or between its saving and its count.
  await end();
  await restoreInTab(SAM);
  expect(vaultStore.get().status).toBe('locked');
  signedOutElsewhere();
  await restoreInTab(SAM);
  expect(vaultStore.get().status).toBe('unlocked');
});

it('says so to the other tabs from before it counts what waits until it has ended', async () => {
  const { container, press, asked, answer } = await mount();
  const names = async () => (await navigator.locks.query()).held?.map(({ name }) => name) ?? [];
  // Counting begins by listing the browser's databases.
  const whileCounting: (string | undefined)[][] = [];
  const list = indexedDB.databases.bind(indexedDB);
  vi.spyOn(indexedDB, 'databases').mockImplementation(async () => {
    whileCounting.push(await names());
    return list();
  });
  await press();
  await expect.poll(() => asked.mock.calls.length).toBe(1);
  expect(whileCounting[0]).toContain('wikistow-signing-out');
  expect(await names()).toContain('wikistow-signing-out');
  await act(async () => answer(Response.json({ success: true })));
  await expect.poll(() => container.textContent).toContain('Signed out');
  await expect.poll(names).not.toContain('wikistow-signing-out');
});

it('lets the next session open its vault while a sign-out still waits for a save', async () => {
  const { press } = await mount();
  const save = vi.fn(() => new Promise<boolean>(() => {}));
  const left = vaultStore.guardLock(save);
  cleanups.push(left);
  await unlock();
  await press();
  await expect.poll(() => save.mock.calls.length).toBe(1);
  // Signed out some other way meanwhile, as on this computer only, and in again.
  vaultStore.lock();
  await unlock();
  expect(vaultStore.get().status).toBe('unlocked');
});

it('lets it open while a page opened during the count saves', async () => {
  const { press } = await mount();
  await unlock();
  const save = vi.fn(() => new Promise<boolean>(() => {}));
  // Opened as the changes are counted, so its save comes after.
  const list = indexedDB.databases.bind(indexedDB);
  const counting = vi.spyOn(indexedDB, 'databases').mockImplementation(async () => {
    counting.mockRestore();
    cleanups.push(vaultStore.guardLock(save));
    return list();
  });
  await press();
  await expect.poll(() => save.mock.calls.length).toBe(1);
  vaultStore.lock();
  await unlock();
  expect(vaultStore.get().status).toBe('unlocked');
});

it.each([
  ['setup', Setup, pages.register],
  ['recovery', Recover, pages.beforeRewrap],
])(
  'keeps nothing of %s over what is kept for someone signed in since (#1709)',
  async (_, Page, sends) => {
    const { container } = await mount(Page.options.component as ComponentType);
    await submit(container);
    await expect.poll(() => container.querySelector('#recovery-key')).toBeNull();
    let answered: () => void = () => {};
    sends.mockImplementationOnce(() => new Promise((resolve) => (answered = resolve)));
    await submit(container);
    await expect.poll(() => sends.mock.calls.length).toBe(1);
    // In another tab, which this one hasn't heard.
    const alex = { ...ME.account, id: ALEX, name: 'Alex' };
    await (
      await meKeeper()
    )({ ...ME, account: alex });
    await act(async () => answered());
    await expect.poll(() => vaultStore.get().status).toBe('unlocked');
    expect(pages.keep).not.toHaveBeenCalled();
  },
);

it('keeps the wrapper recovery made with what was kept as it was sent (#1886)', async () => {
  const { container } = await mount(Recover.options.component as ComponentType);
  await submit(container);
  await expect.poll(() => container.querySelector('#recovery-key')).toBeNull();
  await submit(container);
  await expect.poll(() => vaultStore.get().status).toBe('unlocked');
  expect(pages.keep).toHaveBeenCalledOnce();
  expect(pages.keep.mock.calls[0]![1].before).toBeNull();
});

it('keeps the wrapper setup registered for unlocking offline', async () => {
  const { container } = await mount(Setup.options.component as ComponentType);
  await submit(container);
  await expect.poll(() => container.querySelector('[data-testid=recovery-key]')).not.toBeNull();
  await submit(container);
  await expect.poll(() => vaultStore.get().status).toBe('unlocked');
  expect(pages.keep).toHaveBeenCalledOnce();
});

it('opens nothing of an unlock under way as someone else signs in (#1709)', async () => {
  signedInAs(SAM);
  let start: () => void = () => {};
  const waiting = vi.fn(() => new Promise<void>((resolve) => (start = resolve)));
  pages.beforeSession = waiting;
  const unlocking = unlock().catch((error: unknown) => error);
  await expect.poll(() => waiting.mock.calls.length).toBe(1);
  signedInAs(ALEX);
  start();
  expect(await unlocking).toBeInstanceOf(Error);
  expect(vaultStore.get().status).toBe('locked');
});

// The app remembers whose vaults it registered, so each test has a person of its own.
let people = 0;
const newPerson = () => {
  people += 1;
  const id = `018f3f0a-0000-7000-8000-0000000017${String(people).padStart(2, '0')}`;
  return { ...ME, account: { ...ME.account, id } };
};

/** Setup for `person`, to where it shows its recovery key, and what `/api/me` answers from then on. */
async function setUpTo(person: typeof ME, me: () => Promise<Response>) {
  const app = await mount(Setup.options.component as ComponentType, person);
  await submit(app.container);
  await expect.poll(() => app.container.querySelector('[data-testid=recovery-key]')).not.toBeNull();
  vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    return url.pathname === '/api/me' ? me() : Response.json({});
  });
  const identity = () => app.queries.getQueryData(meQuery.queryKey)?.identity ?? null;
  const readAgain = () => app.queries.fetchQuery({ ...meQuery, staleTime: 0 });
  return { ...app, identity, readAgain };
}

it('notes the vault where its session doesn’t start (#1710)', async () => {
  const me = newPerson();
  const { container, identity } = await setUpTo(me, async () => Response.json(me));
  pages.beforeSession = async () => {
    throw new Error('No session');
  };
  await submit(container);
  await expect.poll(() => container.textContent).toContain('No session');
  expect(vaultStore.get().status).toBe('locked');
  // The recovery key shown stays, and leaving no longer leads back to a new one.
  expect(container.querySelector('[data-testid=recovery-key]')).not.toBeNull();
  expect(identity()).not.toBeNull();
  expect((await keptMe())?.identity).not.toBeNull();
});

it('still knows of the vault as the next check gets no answer (#1710)', async () => {
  const me = newPerson();
  const { container, identity, readAgain } = await setUpTo(me, async () => {
    throw new TypeError('Failed to fetch');
  });
  // The next test's requests go again.
  cleanups.push(() => connection.heard());
  await submit(container);
  await expect.poll(() => vaultStore.get().status).toBe('unlocked');
  // From the answer kept on the device, as every check is until the server is back.
  expect((await readAgain())?.identity).not.toBeNull();
  expect(identity()).not.toBeNull();
  // As the app starts again, offline.
  expect((await keptMe())?.identity).not.toBeNull();
});

it('takes no answer from before the vault was registered for there being none (#1710)', async () => {
  const me = newPerson();
  let answer: () => void = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  cleanups.push(() => answer());
  const asked = vi.fn(async () => {
    await answered;
    return Response.json(me);
  });
  const { container, identity, readAgain } = await setUpTo(me, asked);
  // Given up once the vault is registered.
  const read = readAgain().catch(() => {});
  await expect.poll(() => asked.mock.calls.length).toBe(1);
  pages.beforeSession = async () => {
    throw new Error('No session');
  };
  await submit(container);
  await expect.poll(() => container.textContent).toContain('No session');
  answer();
  await read;
  expect(identity()).not.toBeNull();
  expect((await keptMe())?.identity).not.toBeNull();
});

it('notes no vault in the answers of someone signed in since (#1710)', async () => {
  const me = newPerson();
  const alex = { ...ME, account: { ...ME.account, id: ALEX, name: 'Alex' } };
  // No later check is answered, which would put a wrong note right.
  const { container, queries, identity } = await setUpTo(me, async () => {
    throw new TypeError('Failed to fetch');
  });
  cleanups.push(() => connection.heard());
  pages.register.mockImplementationOnce(async () => {
    const keep = await meKeeper();
    await keep(alex);
    queries.setQueryData(meQuery.queryKey, alex);
  });
  await submit(container);
  await expect.poll(() => pages.register.mock.calls.length).toBe(1);
  await expect.poll(() => container.querySelector('button[type=submit]:disabled')).toBeNull();
  expect(await keptMe()).toEqual(alex);
  expect(identity()).toBeNull();
});

it('takes no answer from before for there being none as it waits to be kept (#1710)', async () => {
  const me = newPerson();
  let go: () => void = () => {};
  const waits = vi.fn();
  // Changed since the last, so it is to be kept; another tab has the turn as it comes.
  const { container, identity, readAgain } = await setUpTo(me, async () => {
    await new Promise<void>((taken) => {
      void navigator.locks.request('wikistow-kept-account', () => {
        taken();
        return new Promise<void>((over) => (go = over));
      });
    });
    waits();
    return Response.json({ ...me, account: { ...me.account, language: 'de' } });
  });
  cleanups.push(() => go());
  // Given up once the vault is registered.
  const read = readAgain().catch(() => {});
  await expect.poll(() => waits.mock.calls.length).toBe(1);
  await submit(container);
  await expect.poll(identity).not.toBeNull();
  // No later check is answered.
  vi.mocked(globalThis.fetch).mockImplementation(async () => {
    throw new TypeError('Failed to fetch');
  });
  cleanups.push(() => connection.heard());
  go();
  await read;
  expect(identity()).not.toBeNull();
  // The vault is noted there in the next turn.
  await expect.poll(async () => (await keptMe())?.identity ?? null).not.toBeNull();
});

it.each([
  ['its form', async () => {}],
  ['its recovery key', submit],
])('leaves setup from %s as the account has another vault by then (#1710)', async (_, first) => {
  // Registered from another tab, or from this page before it was left and opened again.
  const { container, queries } = await mount(Setup.options.component as ComponentType);
  await first(container);
  const shown = () => container.querySelector('[data-testid=recovery-key]') !== null;
  await expect.poll(shown).toBe(first === submit);
  await act(async () => {
    queries.setQueryData(meQuery.queryKey, {
      ...ME,
      identity: { id: '018f3f0a-0000-7000-8000-000000000003' },
    } as never);
  });
  await expect.poll(() => container.textContent).toContain('Unlock page');
});

it('leaves setup once the keys of the vault it made were replaced (#1710)', async () => {
  // Its session didn’t start, so the page shows the recovery key still.
  const { container, queries } = await mount(Setup.options.component as ComponentType);
  await submit(container);
  await expect.poll(() => container.querySelector('[data-testid=recovery-key]')).not.toBeNull();
  const made = (keyVersion: number) => ({
    id: '018f3f0a-0000-7000-8000-000000000002',
    kind: 'human' as const,
    keyVersion,
    boxPublicKey: (keyVersion === 1 ? 'A' : 'B').repeat(43),
    signPublicKey: (keyVersion === 1 ? 'A' : 'B').repeat(43),
  });
  const read = (keyVersion: number) =>
    act(async () => {
      queries.setQueryData(meQuery.queryKey, { ...ME, identity: made(keyVersion) } as never);
    });
  await read(1);
  expect(container.querySelector('[data-testid=recovery-key]')).not.toBeNull();
  await read(2);
  await expect.poll(() => container.textContent).toContain('Unlock page');
});
