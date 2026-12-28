// Someone else signing in, in another of the browser's tabs, leaves nothing of
// the first person's in this one: the app starts over as theirs (#1709).
import type { ClientContext, UnlockedVault } from '@wikistow/client';
import type { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, type RouterHistory } from '@tanstack/react-router';
import { act, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';

const vaultOf = vi.hoisted(
  () => (accountId: string) =>
    ({
      accountId,
      vaultKey: new Uint8Array(32).fill(1),
      identity: {
        public: { id: 'one' },
        boxSecretKey: new Uint8Array(32),
        signSecretKey: new Uint8Array(32),
      },
      retired: [],
    }) as unknown as UnlockedVault,
);
vi.mock('@wikistow/client', async (original) => ({
  ...(await original<typeof import('@wikistow/client')>()),
  // A stand-in session holds nothing to close.
  closeSession: () => {},
  confirmNewPassphrase: async () => ({ value: 'a passphrase' }),
  prepareVault: async ({ accountId }: { accountId: string }) => ({
    vault: vaultOf(accountId),
    recoveryKey: 'AAAA',
  }),
  recoveryGroups: () => ['AAAA'],
  pickGroups: () => [0],
}));
// The build writes it in.
Object.assign(globalThis, { __APP_VERSION__: '0.0.0' });
const { meQuery } = await import('../src/api.ts');
const { commentsStore } = await import('../src/comments/store.ts');
const { connection } = await import('../src/data/connection.ts');
const { forgetKept } = await import('../src/data/kept-store.ts');
const { signedInAs, typingLostSeen } = await import('../src/vault/account-switch.ts');
const { takeHeldSearch, withoutSearchHash } = await import('../src/shell/search-link.tsx');
const { vaultStore } = await import('../src/vault/store.ts');

// Not imported by name: that registers the app's routes for the types of every
// test here, and others make routers of their own.
type AppRouter = {
  options: { context: { queryClient: QueryClient } };
  state: { location: { pathname: string } };
  navigate: (to: { to: string }) => Promise<void>;
};
const modules = import.meta.glob(['../src/app.tsx', '../src/router.tsx']);
const { App } = (await modules['../src/app.tsx']!()) as {
  App: ComponentType<{ router: AppRouter }>;
};
const { createAppRouter } = (await modules['../src/router.tsx']!()) as {
  createAppRouter: (given: { history: RouterHistory }) => AppRouter;
};

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const person = (id: string, name: string) => ({
  account: {
    id,
    email: `${name}@example.test`,
    name,
    role: 'user',
    theme: 'system',
    language: 'system',
    languageChosenAt: null,
    avatar: null,
    listed: true,
  },
  session: { createdAt: '2026-12-27T00:00:00.000Z' },
  identity: null,
});
const SAM = person('018f3f0a-0000-7000-8000-000000000001', 'sam');
const ALEX = person('018f3f0a-0000-7000-8000-000000000002', 'alex');

// A session with nothing in it, as the plugins look at one that opens.
const SESSION = {
  contacts: { book: { payloads: { private: { extensions: {} } } } },
  trust: { byOwnOnly: false },
} as unknown as ClientContext;

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vaultStore.lock();
  typingLostSeen();
  vi.restoreAllMocks();
  await forgetKept();
});

const refused = (status: number, code: string) =>
  Response.json({ error: { code, message: 'No' } }, { status });

/** The app at `path` as Sam. `server.me` answers who is signed in from then on. */
async function mount(path = '/vault/setup') {
  const server = { me: async (): Promise<Response> => Response.json(SAM) };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input),
      location.href,
    );
    if (pathname === '/api/me') return server.me();
    if (pathname === '/api/auth/sign-in/email') return Response.json({ user: {} });
    return refused(404, 'not-found');
  });
  const router = createAppRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const { queryClient } = router.options.context;
  const container = document.createElement('div');
  document.body.append(container);
  const drawn = createRoot(container);
  await act(async () => drawn.render(<App router={router} />));
  cleanups.push(() => {
    act(() => drawn.unmount());
    queryClient.clear();
    container.remove();
  });
  const key = () => container.querySelector('[data-testid=recovery-key]');
  const drawnPage = path === '/vault/setup' ? 'form' : 'h1, h2';
  await expect.poll(() => container.querySelector(drawnPage)).not.toBeNull();
  return { container, queryClient, router, server, key };
}

/** Make a vault, to where setup shows its recovery key. */
async function makeVault({ container, key }: Awaited<ReturnType<typeof mount>>) {
  const form = container.querySelector('form')!;
  form.noValidate = true;
  await act(async () => form.requestSubmit());
  await expect.poll(key).not.toBeNull();
}

/** What another tab says to this one. */
function said(message: string) {
  const channel = new BroadcastChannel('wikistow-kept');
  channel.postMessage(message);
  channel.close();
}
const signedInElsewhere = () => said(`signed-in another ${ALEX.account.id}`);

const here = ({ router }: Awaited<ReturnType<typeof mount>>) => router.state.location.pathname;

it.each([
  ['as it hears of it', async () => signedInElsewhere()],
  [
    'at its next check, having heard nothing',
    async ({ queryClient }: Awaited<ReturnType<typeof mount>>) =>
      void queryClient.invalidateQueries({ queryKey: meQuery.queryKey }),
  ],
])('starts over as someone else signed in in another tab, %s', async (_, happens) => {
  const app = await mount();
  await makeVault(app);
  app.queryClient.setQueryData(['admin', 'accounts'], 'Sam’s');
  app.server.me = async () => Response.json(ALEX);
  await act(async () => happens(app));
  await expect.poll(app.key).toBeNull();
  // Their own setup, from its first step, with nothing of Sam's read again.
  await expect.poll(() => app.container.querySelector('#passphrase')).not.toBeNull();
  expect(here(app)).toBe('/vault/setup');
  expect(app.queryClient.getQueryData(['admin', 'accounts'])).toBeUndefined();
  await makeVault(app);
});

it('lets go of the recovery key as it hears of a sign-out, before the server says so', async () => {
  const app = await mount();
  await makeVault(app);
  // Every check there is, as the one from when the page opened may still wait its turn.
  let answer: () => void = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  // One left unanswered would hold the session turn from the next test's.
  cleanups.push(() => answer());
  app.server.me = async () => {
    await answered;
    return refused(401, 'unauthenticated');
  };
  await act(async () => said('signed-out'));
  await expect.poll(app.key).toBeNull();
  expect(here(app)).toBe('/vault/setup');
  await act(async () => answer());
  await expect.poll(() => here(app)).toBe('/sign-in');
});

it('says so where who signed in can’t be read, and starts over once it can', async () => {
  const app = await mount();
  await makeVault(app);
  const asked = vi.fn(async () => refused(500, 'internal'));
  app.server.me = asked;
  await act(async () => signedInElsewhere());
  await expect.poll(app.key).toBeNull();
  await expect.poll(() => app.container.querySelector('button')).not.toBeNull();
  // It tries again when asked to, not by itself without end.
  const tries = asked.mock.calls.length;
  expect(tries).toBeLessThan(5);
  app.server.me = async () => Response.json(ALEX);
  await act(async () => app.container.querySelector('button')!.click());
  await expect.poll(() => app.container.querySelector('#passphrase')).not.toBeNull();
});

it('stays as it is where the one signed in elsewhere is the same person', async () => {
  const app = await mount();
  await makeVault(app);
  await act(async () => said(`signed-in another ${SAM.account.id}`));
  await act(async () => app.queryClient.invalidateQueries({ queryKey: meQuery.queryKey }));
  expect(app.key()).not.toBeNull();
});

it.each([
  ['says so where something wasn’t saved', true],
  ['says nothing where all was saved', false],
])('locks the vault, saves nothing as someone else, and %s', async (_, unsaved) => {
  const app = await mount();
  await act(async () => vaultStore.unlock(SESSION, vaultOf(SAM.account.id)));
  const save = vi.fn(async () => true);
  cleanups.push(vaultStore.guardLock(save, () => unsaved));
  app.server.me = async () => Response.json(ALEX);
  await act(async () => signedInElsewhere());
  await expect.poll(() => vaultStore.get().status).toBe('locked');
  // It would go with Alex's session.
  expect(save).not.toHaveBeenCalled();
  await expect.poll(() => app.container.querySelector('#passphrase')).not.toBeNull();
  expect(document.body.textContent!.includes('Someone else signed in')).toBe(unsaved);
});

it('locks once for each change of who is signed in', () => {
  signedInAs(SAM.account.id);
  const before = vaultStore.epoch();
  signedInAs(SAM.account.id);
  expect(vaultStore.epoch()).toBe(before);
  signedInAs(ALEX.account.id);
  signedInAs(ALEX.account.id);
  expect(vaultStore.epoch()).toBe(before + 1);
});

/** Type `text` in the field `id`, as React hears it. */
function type({ container }: Awaited<ReturnType<typeof mount>>, id: string, text: string) {
  const input = container.querySelector<HTMLInputElement>(`#${id}`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Wait for the page that says who is signed in can’t be read, and press Try again. */
async function tryAgain({ container }: Awaited<ReturnType<typeof mount>>) {
  const button = () =>
    [...container.querySelectorAll('button')].find((one) => one.textContent === 'Try again');
  await expect.poll(button).toBeDefined();
  await act(async () => button()!.click());
}

it('starts over on their home, after an error too, not on the page the other had open', async () => {
  const app = await mount('/settings/appearance');
  app.server.me = async () => refused(500, 'internal');
  await act(async () => signedInElsewhere());
  await expect.poll(() => app.container.textContent).toContain('Try again');
  app.server.me = async () => Response.json(ALEX);
  await tryAgain(app);
  // Where home leads without a vault.
  await expect.poll(() => here(app)).toBe('/vault/setup');
});

it('takes no late answer of the first person’s for them being back', async () => {
  const app = await mount();
  let body: ReadableStreamDefaultController<Uint8Array> | null = null;
  // Its headers came, which ends its turn; its body is still on the way.
  const slow = vi.fn(
    async () =>
      new Response(new ReadableStream({ start: (controller) => void (body = controller) }), {
        headers: { 'content-type': 'application/json' },
      }),
  );
  app.server.me = slow;
  void app.queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
  await expect.poll(() => slow.mock.calls.length).toBeGreaterThan(0);
  app.server.me = async () => Response.json(ALEX);
  await act(async () => signedInElsewhere());
  await expect
    .poll(() => app.queryClient.getQueryData(meQuery.queryKey)?.account.id)
    .toBe(ALEX.account.id);
  await act(async () => vaultStore.unlock(SESSION, vaultOf(ALEX.account.id)));
  await act(async () => {
    body!.enqueue(new TextEncoder().encode(JSON.stringify(SAM)));
    body!.close();
  });
  await act(async () => app.queryClient.refetchQueries({ queryKey: meQuery.queryKey }));
  expect(vaultStore.get().status).toBe('unlocked');
});

it('keeps no vault open for whoever signs in in the same tab, where who that is can’t be read', async () => {
  const app = await mount();
  await act(async () => vaultStore.unlock(SESSION, vaultOf(SAM.account.id)));
  // Back to sign-in, with no page loaded.
  await act(async () => app.router.navigate({ to: '/sign-in' }));
  await expect.poll(() => app.container.querySelector('#password')).not.toBeNull();
  app.server.me = async () => {
    throw new TypeError('Failed to fetch');
  };
  cleanups.push(() => connection.heard());
  await act(async () => {
    type(app, 'email', 'alex@example.test');
    type(app, 'password', 'a password');
  });
  await act(async () => app.container.querySelector('form')!.requestSubmit());
  await expect.poll(() => app.container.textContent).toContain('Try again');
  expect(vaultStore.get().status).toBe('locked');
  expect(app.queryClient.getQueryData(meQuery.queryKey)).toBeUndefined();
});

it('lets go of a search the first person asked for before unlocking', async () => {
  const app = await mount();
  withoutSearchHash('/#search=private');
  app.queryClient.setQueryData(['admin', 'accounts'], 'Sam’s');
  app.server.me = async () => Response.json(ALEX);
  await act(async () => signedInElsewhere());
  await expect.poll(() => app.queryClient.getQueryData(['admin', 'accounts'])).toBeUndefined();
  expect(takeHeldSearch()).toBeNull();
});

it('counts a comment typed and not sent as unsaved', () => {
  vaultStore.unlock(SESSION, vaultOf(SAM.account.id));
  expect(vaultStore.unsaved()).toBe(false);
  commentsStore.setUnsent('box', 'typed');
  expect(vaultStore.unsaved()).toBe(true);
  commentsStore.setUnsent('box', '');
  expect(vaultStore.unsaved()).toBe(false);
});

it('takes no one kept for a new server’s administrator, where who signed in can’t be read', async () => {
  // As on a server set up again at an address this browser knew.
  const app = await mount();
  vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input),
      location.href,
    );
    if (pathname === '/api/me') throw new TypeError('Failed to fetch');
    return Response.json({ user: {} });
  });
  cleanups.push(() => connection.heard());
  app.queryClient.setQueryData(['installation'], { setup: true });
  await act(async () => app.router.navigate({ to: '/setup' }));
  await expect.poll(() => app.container.querySelector('#confirm')).not.toBeNull();
  await act(async () => {
    type(app, 'name', 'Alex');
    type(app, 'email', 'alex@example.test');
    type(app, 'password', 'a long enough password');
    type(app, 'confirm', 'a long enough password');
  });
  await act(async () => app.container.querySelector('form')!.requestSubmit());
  await expect.poll(() => app.container.textContent).toContain('Try again');
  expect(app.queryClient.getQueryData(meQuery.queryKey)).toBeUndefined();
});
