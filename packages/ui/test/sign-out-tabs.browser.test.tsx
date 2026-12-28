// Signing out deletes what every tab keeps, so the browser's other tabs save
// and lock first, and one that can't is asked about (#1672).
import type { ClientContext, UnlockedVault } from '@wikistow/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { meQuery } from '../src/api.ts';
import { forgetKept } from '../src/data/kept-store.ts';
import { useSignOut } from '../src/shell/rail.tsx';
import { lockedForSignOut, signedOutElsewhere, whileOpening } from '../src/vault/other-tabs.ts';
import { passphraseOutcome } from '../src/vault/passphrase-outcome.ts';
import { vaultStore } from '../src/vault/store.ts';

// A stand-in session holds nothing to close.
vi.mock('@wikistow/client', async (original) => ({
  ...(await original<typeof import('@wikistow/client')>()),
  closeSession: () => {},
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.useRealTimers();
  vaultStore.lock();
  vi.restoreAllMocks();
  await forgetKept();
});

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

const CHANNEL = 'wikistow-lock-tabs';
const OPEN = 'wikistow-vault-open ';
type Message = { signOut: string; tab?: string; answer?: string };

/** Hold the Web Lock `name` as another tab would, until the function it resolves to is called. */
async function lockHeld(name: string, mode: LockMode = 'exclusive'): Promise<() => Promise<void>> {
  let end = () => {};
  const over = new Promise<void>((resolve) => (end = resolve));
  let done: Promise<unknown> = Promise.resolve();
  await new Promise<void>((resolve) => {
    done = navigator.locks.request(name, { mode }, () => (resolve(), over));
  });
  const release = async () => {
    end();
    await done;
  };
  cleanups.push(release);
  return release;
}

/** Another tab with its vault open, told of what this one asks: `asked` resolves to what answers it. */
async function otherTab(tab = 'other') {
  const close = await lockHeld(OPEN + tab);
  const channel = new BroadcastChannel(CHANNEL);
  cleanups.push(() => channel.close());
  const asks = vi.fn();
  const asked = new Promise<(answer: string) => void>((resolve) => {
    channel.onmessage = ({ data }: MessageEvent<Message>) => {
      if (data.answer) return;
      asks();
      resolve((answer) => channel.postMessage({ signOut: data.signOut, tab, answer }));
    };
  });
  return { close, asked, asks };
}

/** The app with Sign out, which the server answers at once. */
async function mount() {
  const sent = vi.fn();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname === '/api/auth/sign-out') sent();
    return Response.json({ success: true });
  });
  const root = createRootRoute({ component: Outlet });
  function Home() {
    const { signOut } = useSignOut();
    return <button onClick={() => void signOut()}>Sign out</button>;
  }
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/', component: Home }),
      createRoute({
        getParentRoute: () => root,
        path: '/sign-in',
        component: () => <p>Signed out</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const queryClient = new QueryClient();
  queryClient.setQueryData(meQuery.queryKey, { account: { id: 'sam' } } as never);
  const container = document.createElement('div');
  document.body.append(container);
  const drawn = createRoot(container);
  await act(async () =>
    drawn.render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    ),
  );
  cleanups.push(() => {
    act(() => drawn.unmount());
    container.remove();
  });
  const counted = vi.spyOn(indexedDB, 'databases');
  counted.mockClear();
  const press = () => act(async () => container.querySelector('button')!.click());
  return { container, press, sent, counted };
}

it('counts what waits only once the other tabs have locked, then what was typed here meanwhile', async () => {
  const { container, press, sent, counted } = await mount();
  const other = await otherTab();
  open();
  const saved = vi.fn(async () => true);
  cleanups.push(vaultStore.guardLock(saved));
  await press();
  const answer = await other.asked;
  // None opens again meanwhile, and one asked knows the sign-out is under way.
  const held = (await navigator.locks.query()).held!.map(({ name }) => name);
  expect(held).toContain('wikistow-signing-out');
  answer('here');
  expect(counted).not.toHaveBeenCalled();
  expect(saved).not.toHaveBeenCalled();
  await other.close();
  answer('locked');
  await expect.poll(() => container.textContent).toContain('Signed out');
  expect(saved).toHaveBeenCalledOnce();
  expect(sent).toHaveBeenCalledOnce();
});

it.each([
  ['can’t save', 'unsaved'],
  ['is still saving', 'here'],
  ['doesn’t answer', null],
])('asks about another tab that %s, and a no signs nothing out', async (_what, answer) => {
  const { container, press, sent, counted } = await mount();
  const other = await otherTab();
  open();
  const answers = [false, true];
  const ask = vi.spyOn(window, 'confirm').mockImplementation(() => answers.shift()!);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await press();
  const reply = await other.asked;
  if (answer) reply(answer);
  if (answer !== 'unsaved') {
    await vi.advanceTimersByTimeAsync(4_999);
    expect(ask).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
  }
  vi.useRealTimers();
  await expect.poll(() => ask.mock.calls.length).toBe(1);
  expect(ask.mock.calls[0]![0]).toContain('Another tab');
  expect(counted).not.toHaveBeenCalled();
  expect(vaultStore.get().status).toBe('unlocked');

  // Asked again, and answered yes: signed out without that tab.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await press();
  await expect.poll(() => other.asks.mock.calls.length).toBe(2);
  await vi.advanceTimersByTimeAsync(5_000);
  vi.useRealTimers();
  await expect.poll(() => container.textContent).toContain('Signed out');
  expect(ask).toHaveBeenCalledTimes(2);
  expect(sent).toHaveBeenCalledOnce();
});

it.each([
  ['unknown', 'can’t tell whether your passphrase changed'],
  ['changed', 'unlock with the new one'],
] as const)('says a passphrase change nobody saw end: %s (#1323)', async (outcome, words) => {
  const { container, press, sent } = await mount();
  // Locked already, on a page that doesn't say it, as Settings.
  if (outcome === 'unknown') open();
  passphraseOutcome.landed('sam', outcome);
  const answers = [false, true];
  const ask = vi.spyOn(window, 'confirm').mockImplementation(() => answers.shift()!);
  await press();
  await expect.poll(() => ask.mock.calls.length).toBe(1);
  expect(ask.mock.calls[0]![0]).toContain(words);
  expect(sent).not.toHaveBeenCalled();
  // Kept for the lock, or the next try.
  expect(passphraseOutcome.get('sam')).toBe(outcome);
  await press();
  await expect.poll(() => container.textContent).toContain('Signed out');
  // Told, and gone with the session.
  expect(passphraseOutcome.get('sam')).toBeNull();
});

it('asks nothing about a tab that closed before it answered', async () => {
  const { container, press } = await mount();
  const other = await otherTab();
  const ask = vi.spyOn(window, 'confirm');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await press();
  await other.asked;
  await other.close();
  await vi.advanceTimersByTimeAsync(5_000);
  vi.useRealTimers();
  await expect.poll(() => container.textContent).toContain('Signed out');
  expect(ask).not.toHaveBeenCalled();
});

it('has a tab that opened its vault as this one saved lock too', async () => {
  const { container, press, sent } = await mount();
  open();
  let saved: () => void = () => {};
  const saving = vi.fn(() => new Promise<boolean>((resolve) => (saved = () => resolve(true))));
  cleanups.push(vaultStore.guardLock(saving));
  await press();
  await expect.poll(() => saving.mock.calls.length).toBe(1);
  const other = await otherTab();
  saved();
  const answer = await other.asked;
  expect(sent).not.toHaveBeenCalled();
  await other.close();
  answer('locked');
  await expect.poll(() => saving.mock.calls.length).toBe(2);
  saved();
  await expect.poll(() => container.textContent).toContain('Signed out');
});

it('asks a tab that opened its vault after a yes to go on without another', async () => {
  const { container, press, sent } = await mount();
  open();
  let saved: () => void = () => {};
  const saving = vi.fn(() => new Promise<boolean>((resolve) => (saved = () => resolve(true))));
  cleanups.push(vaultStore.guardLock(saving));
  const stuck = await otherTab('stuck');
  const ask = vi.spyOn(window, 'confirm').mockReturnValue(true);
  await press();
  (await stuck.asked)('unsaved');
  await expect.poll(() => saving.mock.calls.length).toBe(1);
  expect(ask).toHaveBeenCalledOnce();
  const opened = await otherTab('opened');
  saved();
  const answer = await opened.asked;
  expect(sent).not.toHaveBeenCalled();
  await opened.close();
  answer('locked');
  await expect.poll(() => saving.mock.calls.length).toBe(2);
  saved();
  await expect.poll(() => container.textContent).toContain('Signed out');
  // The one left out isn't asked about twice.
  expect(ask).toHaveBeenCalledOnce();
});

it('goes by a new name each time its vault opens, so one it was gone on without is asked again', async () => {
  const names = async () =>
    (await navigator.locks.query())
      .held!.map(({ name }) => name!)
      .filter((name) => name.startsWith(OPEN));
  open();
  await expect.poll(names).toHaveLength(1);
  const [first] = await names();
  vaultStore.lock();
  await expect.poll(names).toEqual([]);
  open();
  await expect.poll(names).toHaveLength(1);
  expect(await names()).not.toContain(first);
});

/** Another tab signing out, with its mark: `says` is what this tab has answered it. */
async function signingOutElsewhere() {
  const giveUp = await lockHeld('wikistow-signing-out', 'shared');
  const says: (string | undefined)[] = [];
  const channel = new BroadcastChannel(CHANNEL);
  cleanups.push(() => channel.close());
  channel.onmessage = ({ data }: MessageEvent<Message>) => says.push(data.answer);
  channel.postMessage({ signOut: 'one' });
  return { says, giveUp };
}

it('saves, then locks, as another tab signs out, and doesn’t open by itself', async () => {
  open();
  let save: () => void = () => {};
  const saving = vi.fn(() => new Promise<boolean>((resolve) => (save = () => resolve(true))));
  cleanups.push(vaultStore.guardLock(saving));
  const { says } = await signingOutElsewhere();
  await expect.poll(() => saving.mock.calls.length).toBe(1);
  expect(says).toEqual(['here']);
  expect(vaultStore.get().status).toBe('unlocked');
  save();
  await expect.poll(() => says).toEqual(['here', 'locked']);
  expect(vaultStore.get().status).toBe('locked');
  expect(lockedForSignOut()).toBe(true);
  // Once it has ended, the next session's opens as ever.
  signedOutElsewhere();
  expect(lockedForSignOut()).toBe(false);
});

it('stays open, and says so, with what can’t be saved', async () => {
  open();
  cleanups.push(vaultStore.guardLock(async (ask) => ask('Lose it?')));
  const { says } = await signingOutElsewhere();
  await expect.poll(() => says).toEqual(['here', 'unsaved']);
  expect(vaultStore.get().status).toBe('unlocked');
});

it('stays open where the sign-out was given up before it had saved', async () => {
  open();
  let save: () => void = () => {};
  const saving = vi.fn(() => new Promise<boolean>((resolve) => (save = () => resolve(true))));
  cleanups.push(vaultStore.guardLock(saving));
  const { says, giveUp } = await signingOutElsewhere();
  await expect.poll(() => saving.mock.calls.length).toBe(1);
  await giveUp();
  save();
  await expect.poll(() => says).toEqual(['here', 'unsaved']);
  expect(vaultStore.get().status).toBe('unlocked');
});

it('finishes setting a vault up, then locks it', async () => {
  let registered: () => void = () => {};
  const registering = vi.fn(() => new Promise<void>((resolve) => (registered = resolve)));
  const settingUp = whileOpening(async () => {
    await registering();
    open();
  });
  await expect.poll(() => registering.mock.calls.length).toBe(1);
  const names = (await navigator.locks.query()).held!.map(({ name }) => name);
  expect(names.some((name) => name?.startsWith(OPEN))).toBe(true);
  const { says } = await signingOutElsewhere();
  await expect.poll(() => says).toEqual(['here']);
  registered();
  await settingUp;
  await expect.poll(() => says).toEqual(['here', 'locked']);
  expect(vaultStore.get().status).toBe('locked');
});

// A page served over plain HTTP has no Web Locks: tabs know of each other by what they say.
const withoutLocks = () =>
  vi.spyOn(navigator, 'locks', 'get').mockReturnValue(undefined as unknown as LockManager);

it('waits for the other tabs that answer, without Web Locks', async () => {
  const { container, press, sent } = await mount();
  const { asked } = await otherTab();
  withoutLocks();
  const ask = vi.spyOn(window, 'confirm');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await press();
  const answer = await asked;
  answer('here');
  await vi.advanceTimersByTimeAsync(1_000 + 4_999);
  vi.useRealTimers();
  expect(ask).not.toHaveBeenCalled();
  expect(sent).not.toHaveBeenCalled();
  answer('locked');
  await expect.poll(() => container.textContent).toContain('Signed out');
  expect(ask).not.toHaveBeenCalled();
});

it('signs out without Web Locks where no other tab answers', async () => {
  const { container, press } = await mount();
  withoutLocks();
  const ask = vi.spyOn(window, 'confirm');
  await press();
  await expect.poll(() => container.textContent, { timeout: 5_000 }).toContain('Signed out');
  expect(ask).not.toHaveBeenCalled();
});

it('saves and locks as another tab signs out, without Web Locks', async () => {
  withoutLocks();
  open();
  const saved = vi.fn(async () => true);
  cleanups.push(vaultStore.guardLock(saved));
  const says: (string | undefined)[] = [];
  const channel = new BroadcastChannel(CHANNEL);
  cleanups.push(() => channel.close());
  channel.onmessage = ({ data }: MessageEvent<Message>) => says.push(data.answer);
  channel.postMessage({ signOut: 'one' });
  await expect.poll(() => says).toEqual(['here', 'locked']);
  expect(saved).toHaveBeenCalledOnce();
  expect(lockedForSignOut()).toBe(true);
});
