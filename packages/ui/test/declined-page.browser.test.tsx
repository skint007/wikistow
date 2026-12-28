import {
  CryptoError,
  generateIdentity,
  IdentityId,
  InstallationId,
  keptOperations,
  keyHash,
  newContactsPayloads,
  newPayload,
  OWNER_REGION,
  RevisionCache,
  RevisionId,
  TrustStore,
  type ClientContext,
  type PageId,
  type SpaceId,
  type UnlockedVault,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import type { DesktopBridge } from '@wikistow/contracts';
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
import { page as screen, userEvent } from 'vite-plus/test/browser/context';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vite-plus/test';
import { desktopKeptStore } from '../src/data/kept-store.ts';
import { pageQuery, publicLinksQuery, refreshAccess, treeQuery } from '../src/data/queries.ts';
import { AppPluginsContext, startAppPlugins } from '../src/plugins/app-plugins.ts';
import { PluginsContext } from '../src/plugins/runtime.ts';
import { Route as PageRoute } from '../src/routes/_app/_vault/s/$spaceId/p/$pageId.tsx';
import { useHeadings } from '../src/page/table-of-contents.tsx';
import { vaultStore } from '../src/vault/store.ts';
import { settle } from './settle.ts';

// The page screen once the person declines the key that signed the page
// (#1554), mounted for real over a trust store that is the client's own: its
// text goes at once and doesn't come back, but what they typed stays.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// The server's part: what opening a version gives, checked against the trust store.
const server = vi.hoisted(() => ({
  open: null as null | ((revisionId: string) => Promise<unknown>),
  load: null as null | (() => Promise<unknown>),
  history: null as null | (() => Promise<unknown>),
  changes: null as null | (() => Promise<unknown>),
  publish: null as null | (() => Promise<unknown>),
}));
vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    pageOperations: {
      ...actual.pageOperations,
      openRevisionOf: (_ctx: unknown, _page: unknown, _audience: unknown, id: string) =>
        server.open!(id),
      loadPage: () => server.load!(),
      loadHistory: () => server.history!(),
      versionChanges: () => server.changes!(),
      publishPage: () => server.publish!(),
    },
  };
});

const SPACE = 's-garden' as SpaceId;
const PAGE = 'p-plan' as PageId;
const V1 = RevisionId.parse('01J00000000000000000000001');
const V2 = RevisionId.parse('01J00000000000000000000002');
const TEXT = 'Plant the beans after the last frost.';

const installationId = InstallationId.parse('test-installation');
const self = generateIdentity({ id: IdentityId.parse('self'), kind: 'human' });
const sam = generateIdentity({ id: IdentityId.parse('sam'), kind: 'human' }).public;

const VAULT = { accountId: 'account' } as unknown as UnlockedVault;

beforeAll(() => screen.viewport(1280, 800));

let trust: TrustStore;
let ctx: ClientContext;
/** Whose key signed each version, and what opening one waits for. */
let signedBy: Map<string, typeof sam>;
let gate: Promise<void> | null;
/** What opening one fails with, for a server that doesn't answer. */
let failing: Error | null;
/** The versions opened, in order. */
let asked: string[];
let publishedHead: RevisionId;
beforeEach(() => {
  trust = new TrustStore(installationId);
  trust.pinSelf(self);
  signedBy = new Map([
    [V1, sam],
    [V2, sam],
  ]);
  gate = null;
  failing = null;
  asked = [];
  publishedHead = V1;
  ctx = {
    installationId,
    identity: self,
    trust,
    revisions: new RevisionCache(),
    keyring: { wipe() {} },
    spaces: new Map(),
    contacts: { book: { mark: null, payloads: newContactsPayloads() } },
    api: { call: () => new Promise(() => {}) },
  } as unknown as ClientContext;
  server.open = async (id) => {
    const by = signedBy.get(id)!;
    asked.push(id);
    await gate;
    // After a while, as a server's answer comes, so the wait for it is drawn too.
    if (failing) {
      const error = failing;
      await new Promise((resolve) => setTimeout(resolve, 50));
      throw error;
    }
    if (trust.opensNoMore(by.id, by.keyVersion, keyHash(by)))
      throw new CryptoError('unknown-identity', 'refused');
    return {
      revisionId: id,
      region: OWNER_REGION,
      record: { authorId: by.id },
      opened: {
        kind: 'current',
        payload: newPayload({
          title: 'Planting plan',
          markdown: `## ${id === V1 ? 'Beans' : 'Squash'}\n\n${TEXT} ${id === V1 ? 'One.' : 'Two.'}\n\n## Peas\n\nIn March.`,
        }),
      },
    };
  };
  server.load = async () => infoNow();
  server.history = async () => [
    {
      revisionId: V1,
      publishedSeq: 1,
      publishedAt: '2026-12-24T09:00:00.000Z',
      publisher: { identityId: sam.id, name: 'Sam', agentName: null, personId: sam.id },
    },
  ];
  server.changes = async () => {
    await gate;
    const refused = trust.opensNoMore(sam.id, sam.keyVersion, keyHash(sam));
    return new Map([[V1, refused ? null : { ticked: 0, unticked: 0, properties: ['frost-date'] }]]);
  };
  vaultStore.unlock(ctx, VAULT);
});

const infoNow = () => ({
  role: 'editor',
  canPublish: false,
  parentId: null,
  permissionVersion: 1,
  readerHistoryFrom: null,
  agentEdit: null,
  heads: { draftHead: V1, publishedHead, publishedCount: 1, draftChanges: false },
});

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

async function mount(search = '') {
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queries.setQueryData(treeQuery(ctx, SPACE).queryKey, {
    space: { role: 'editor', canPublish: false, metadata: null },
    shares: [],
    folders: [],
    pages: [],
  } as never);
  const plugins = startAppPlugins(queries);
  const rootRoute = createRootRoute({ component: Outlet });
  const app = createRoute({ getParentRoute: () => rootRoute, id: '_app' });
  const vault = createRoute({ getParentRoute: () => app, id: '_vault' });
  const shown = PageRoute.update({
    id: '/s/$spaceId/p/$pageId',
    path: '/s/$spaceId/p/$pageId',
    getParentRoute: () => vault,
  } as never);
  const elsewhere = createRoute({
    getParentRoute: () => vault,
    path: '/elsewhere',
    component: () => <p>Elsewhere</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      app.addChildren([vault.addChildren([shown as never, elsewhere])]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/s/${SPACE}/p/${PAGE}${search}`] }),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <AppPluginsContext value={plugins}>
        <PluginsContext value={plugins.runtime}>
          <QueryClientProvider client={queries}>
            <RouterProvider router={router as never} />
          </QueryClientProvider>
        </PluginsContext>
      </AppPluginsContext>,
    ),
  );
  unmounts.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  const go = (href: string) => act(async () => router.history.push(href));
  return { container, queries, go };
}

const text = (container: HTMLElement) => container.textContent ?? '';

it('takes the text away as the key that signed it is declined, and leaves it away', async () => {
  const { container, queries, go } = await mount();
  await expect.poll(() => text(container)).toContain(TEXT);
  await expect.poll(() => text(container)).toContain('On this page');
  // Straight away: before anything is asked again, while that load runs.
  let release = () => {};
  gate = new Promise((resolve) => (release = resolve));
  act(() => trust.declineKey(sam));
  expect(text(container)).not.toContain(TEXT);
  // Nor its title or headings.
  expect(text(container)).not.toContain('Planting plan');
  expect(text(container)).not.toContain('Beans');
  // The reload is refused, and says so in place of the text.
  await act(async () => {
    release();
    // As the decline does (`FollowNotice`); the lists it loads never answer here.
    void refreshAccess(queries, ctx);
  });
  await expect.poll(() => text(container)).toContain('refused');
  expect(text(container)).not.toContain(TEXT);
  // And back on the page, it isn't shown from before.
  await go('/elsewhere');
  await expect.poll(() => text(container)).toContain('Elsewhere');
  gate = new Promise(() => {});
  await go(`/s/${SPACE}/p/${PAGE}`);
  await expect.poll(() => text(container)).not.toContain('Elsewhere');
  expect(text(container)).not.toContain(TEXT);
});

/** The desktop's queue, whose folder or items can't be read while told so; `type` puts a draft of the page in it. */
async function desktopQueue() {
  const items = new Map<string, Uint8Array>();
  const fails = { list: true, read: false };
  const bridge = {
    keptItems: async () => {
      if (fails.list) throw new Error('EBUSY');
      return [...items].map(([name, { length }]) => ({ name, size: length }));
    },
    keptItem: async (_folder: string, name: string) => {
      if (fails.read) throw new Error('EBUSY');
      return items.get(name) ?? null;
    },
    keepItem: async (_folder: string, name: string, sealed: Uint8Array) =>
      void items.set(name, sealed),
    dropKeptItems: async (_folder: string, names: string[]) =>
      names.forEach((name) => items.delete(name)),
  } as unknown as DesktopBridge;
  const who = { identity: self, installationId };
  const keptContent = await keptOperations.KeptContent.open(desktopKeptStore(bridge, true), who);
  const { queue } = keptContent;
  const type = () =>
    queue.saveDraft({
      page: { spaceId: SPACE, pageId: PAGE },
      basedOn: V1,
      region: OWNER_REGION,
      payload: newPayload({ title: 'Planting plan', markdown: TYPED }),
      seen: null,
    });
  ctx = { ...ctx, keptContent };
  vaultStore.unlock(ctx, VAULT);
  return { fails, queue, type };
}
const TYPED = 'Typed here while offline.';

const pressed = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll('button')].find((button) => button.textContent?.trim() === label);

it('shows its text on the desktop though the changes made offline can’t be listed (#1552)', async () => {
  await desktopQueue();
  const { container } = await mount();
  await expect.poll(() => text(container)).toContain(TEXT);
  await expect.poll(() => text(container)).toContain('Couldn’t check for changes made on this');
});

it('opens no draft before it knows what waits here, and says so (#1600)', async () => {
  const { fails, type } = await desktopQueue();
  await type();
  const { container } = await mount('?view=draft');
  await expect.poll(() => text(container)).toContain('Couldn’t check for changes made on this');
  const editor = () =>
    container.querySelector<HTMLElement>('.ProseMirror') ??
    [...container.querySelectorAll('*')]
      .map((element) => element.shadowRoot?.querySelector<HTMLElement>('.cm-content'))
      .find((found) => found);
  expect(editor()).toBeUndefined();
  fails.list = false;
  await userEvent.click(pressed(container, 'Try again')!);
  await expect.poll(() => editor()?.textContent ?? '').toContain(TYPED);
  expect(text(container)).not.toContain('Couldn’t check for changes');
});

it('opens on the draft as it is once it knows what waits here, not as it was (#1600)', async () => {
  const { fails } = await desktopQueue();
  const { container, queries } = await mount('?view=draft');
  await expect.poll(() => text(container)).toContain('Couldn’t check for changes made on this');
  // What waited here was sent meanwhile, and is the page's draft now.
  server.load = async () => ({ ...infoNow(), heads: { ...infoNow().heads, draftHead: V2 } });
  await act(async () => queries.refetchQueries({ queryKey: pageQuery(ctx, PAGE).queryKey }));
  fails.list = false;
  await userEvent.click(pressed(container, 'Try again')!);
  const editor = () =>
    container.querySelector<HTMLElement>('.ProseMirror') ??
    [...container.querySelectorAll('*')]
      .map((element) => element.shadowRoot?.querySelector<HTMLElement>('.cm-content'))
      .find((found) => found);
  await expect.poll(() => editor()?.textContent ?? '').toContain(`${TEXT} Two.`);
  expect(asked).not.toContain(V1);
});

it('publishes no older draft while the changes made offline can’t be listed (#1600)', async () => {
  const { fails, queue, type } = await desktopQueue();
  fails.list = false;
  server.load = async () => ({
    ...infoNow(),
    canPublish: true,
    heads: { ...infoNow().heads, publishedHead: V2, draftChanges: true },
  });
  const publish = vi.fn(async () => ({}));
  server.publish = publish;
  const { container, queries } = await mount('?view=draft');
  await act(async () => queries.setQueryData(publicLinksQuery(ctx, SPACE).queryKey, []));
  await expect.poll(() => pressed(container, 'Publish')).toBeDefined();
  // Typed in another window, as the folder can't be listed: the app's list hasn't it.
  fails.list = true;
  await type();
  // What waits can't be read at all: nothing is published.
  fails.read = true;
  await userEvent.click(pressed(container, 'Publish')!);
  await expect.poll(() => text(container)).toContain('couldn’t be read just now');
  await expect.poll(() => pressed(container, 'Publish')?.disabled).toBe(false);
  // Read by its name, it waits here, and the publish waits behind it.
  fails.read = false;
  await userEvent.click(pressed(container, 'Publish')!);
  await expect
    .poll(async () => (await queue.waitingNow(PAGE)).map((entry) => entry.kind))
    .toEqual(['page', 'publish']);
  expect(publish).not.toHaveBeenCalled();
});

it('shows a page again that a key still trusted signed', async () => {
  signedBy.set(V1, self.public);
  const { container } = await mount();
  await expect.poll(() => text(container)).toContain(TEXT);
  await act(async () => trust.declineKey(sam));
  await expect.poll(() => text(container)).toContain(TEXT);
});

it('tries again a page the server failed to give as it was checked again', async () => {
  signedBy.set(V1, self.public);
  const { container } = await mount();
  await expect.poll(() => text(container)).toContain(TEXT);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    failing = new Error('Busy just now');
    await act(async () => {
      trust.declineKey(sam);
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(text(container)).toContain('Busy just now');
    expect(text(container)).not.toContain(TEXT);
    // After 5 s, then 10 s, then 20 s: a busy server is asked less and less.
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    const before = asked.length;
    await pass(5_000);
    expect(asked).toHaveLength(before + 1);
    await pass(8_000);
    expect(asked).toHaveLength(before + 1);
    await pass(3_000);
    expect(asked).toHaveLength(before + 2);
    failing = null;
    await pass(21_000);
    expect(asked).toHaveLength(before + 3);
  } finally {
    vi.useRealTimers();
  }
  await expect.poll(() => text(container)).toContain(TEXT);
});

it('asks no more for a page that is refused', async () => {
  const { container } = await mount();
  await expect.poll(() => text(container)).toContain(TEXT);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await act(async () => {
      trust.declineKey(sam);
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(text(container)).toContain('refused');
    const before = asked.length;
    await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)));
    expect(asked).toHaveLength(before);
  } finally {
    vi.useRealTimers();
  }
});

it('says a page waits while the contacts kept here are out of date, and opens it once confirmed (#1560)', async () => {
  trust.goByOwn([self.public.id]);
  failing = new CryptoError('contacts-outdated', 'out of date');
  const { container } = await mount();
  await expect.poll(() => text(container)).toContain('couldn’t save your latest contacts');
  expect(text(container)).not.toContain(TEXT);
  // As the session is confirmed: a newer record, and whoever listens is told (`confirmSession`).
  failing = null;
  act(() => {
    trust.load(newContactsPayloads());
    trust.narrow();
  });
  await expect.poll(() => text(container)).toContain(TEXT);
  expect(text(container)).not.toContain('couldn’t save your latest contacts');
});

it('keeps no earlier version up while a newer one is refused, once its key is declined', async () => {
  signedBy.set(V2, sam);
  const { container, queries } = await mount();
  await expect.poll(() => text(container)).toContain('One.');
  // The newer version still opening: the one before stays (#820).
  let release = () => {};
  gate = new Promise((resolve) => (release = resolve));
  publishedHead = V2;
  await act(async () => {
    await queries.invalidateQueries({ queryKey: pageQuery(ctx, PAGE).queryKey });
  });
  await expect.poll(() => asked).toContain(V2);
  expect(text(container)).toContain('One.');
  act(() => trust.declineKey(sam));
  expect(text(container)).not.toContain(TEXT);
  // Refused, the newer one doesn't bring the one before back either.
  await act(async () => release());
  await expect.poll(() => text(container)).toContain('refused');
  expect(text(container)).not.toContain(TEXT);
});

it('never gives a body the headings of the one before it', async () => {
  const body = (heading: string) => {
    const element = document.createElement('div');
    element.innerHTML = `<div class="page-body"><h2 id="${heading}">${heading}</h2></div>`;
    return element;
  };
  const drawn: string[] = [];
  function Contents({ root }: { root: HTMLElement | null }) {
    drawn.push(
      useHeadings(root)
        .map(({ text }) => text)
        .join(),
    );
    return null;
  }
  const root = createRoot(document.createElement('div'));
  unmounts.push(() => act(() => root.unmount()));
  const first = body('Beans');
  await act(async () => root.render(<Contents root={first} />));
  expect(drawn.at(-1)).toBe('Beans');
  // Gone as its key is declined, then the next version's drawn.
  drawn.length = 0;
  await act(async () => root.render(<Contents root={null} />));
  const next = body('Squash');
  await act(async () => root.render(<Contents root={next} />));
  expect(drawn.at(-1)).toBe('Squash');
  expect(drawn).not.toContain('Beans');
});

it('takes away what History says a version changed', async () => {
  await mount();
  await userEvent.click(screen.getByRole('button', { name: 'History' }));
  // The sheet is drawn outside the page.
  await expect.poll(() => text(document.body)).toContain('frost-date');
  let release = () => {};
  gate = new Promise((resolve) => (release = resolve));
  act(() => trust.declineKey(sam));
  expect(text(document.body)).not.toContain('frost-date');
  await act(async () => release());
  await expect.poll(() => text(document.body)).toContain('Version 1');
  expect(text(document.body)).not.toContain('frost-date');
});

it('keeps what is typed in the editor open on it', async () => {
  const { container, queries } = await mount('?view=draft');
  const editor = () =>
    container.querySelector<HTMLElement>('.ProseMirror') ??
    [...container.querySelectorAll('*')]
      .map((element) => element.shadowRoot?.querySelector<HTMLElement>('.cm-content'))
      .find((found) => found);
  await expect.poll(() => editor()?.textContent ?? '').toContain(TEXT);
  const field = editor()!;
  await userEvent.click(field);
  await userEvent.keyboard('And water them. ');
  await expect.poll(() => field.textContent).toContain('And water them.');
  await act(async () => {
    trust.declineKey(sam);
    void refreshAccess(queries, ctx);
  });
  expect(editor()).toBe(field);
  expect(field.isConnected).toBe(true);
  expect(field.textContent).toContain('And water them.');
  // Nor does the version it opened on, refused now, say so over it.
  // A short wait, not a signal: it isn't opened again, so nothing tells.
  await settle(20, { act: true });
  expect(text(container)).not.toContain('refused');
});

/** The draft's editor in `container`, if it's there. */
const editorIn = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('.ProseMirror') ??
  [...container.querySelectorAll('*')]
    .map((element) => element.shadowRoot?.querySelector<HTMLElement>('.cm-content'))
    .find((found) => found);

it('keeps the editor, and the typing in it, as a load of the page gets no answer (#1794)', async () => {
  const { container, queries } = await mount('?view=draft');
  await expect.poll(() => editorIn(container)?.textContent ?? '').toContain(TEXT);
  const field = editorIn(container)!;
  await userEvent.click(field);
  await userEvent.keyboard('Peas');
  // The network drops before this device keeps the page: the load has nothing to fall back on.
  const answered = server.load;
  const unanswered = vi.fn(async () => {
    throw new ApiError(0, 'network', 'No answer');
  });
  server.load = unanswered;
  const reload = () =>
    act(async () => queries.refetchQueries({ queryKey: pageQuery(ctx, PAGE).queryKey }));
  await reload();
  expect(unanswered).toHaveBeenCalled();
  expect(queries.getQueryState(pageQuery(ctx, PAGE).queryKey)?.status).toBe('error');
  // The rest of the sentence goes on where it was.
  await userEvent.keyboard(' in June.');
  expect(editorIn(container)).toBe(field);
  expect(field.textContent).toContain('Peas in June.');
  // And back online too.
  server.load = answered;
  await reload();
  expect(editorIn(container)).toBe(field);
  expect(field.textContent).toContain('Peas in June.');
});

it('says so in the editor’s place where the page is no longer theirs, until it opens again', async () => {
  const { container, queries } = await mount('?view=draft');
  await expect.poll(() => editorIn(container)?.textContent ?? '').toContain(TEXT);
  const answered = server.load;
  const reload = () =>
    act(async () => queries.refetchQueries({ queryKey: pageQuery(ctx, PAGE).queryKey }));
  // `forbidden`, as `not-found` first looks for where the page moved.
  server.load = async () => {
    throw new ApiError(403, 'forbidden', 'No longer yours');
  };
  await reload();
  await expect.poll(() => editorIn(container)).toBeUndefined();
  // A load that gets no answer after it says nothing new: no editor comes back.
  server.load = async () => {
    throw new ApiError(0, 'network', 'No answer');
  };
  await reload();
  expect(queries.getQueryState(pageQuery(ctx, PAGE).queryKey)?.error?.message).toBe('No answer');
  expect(editorIn(container)).toBeUndefined();
  server.load = answered;
  await reload();
  await expect.poll(() => editorIn(container)?.textContent ?? '').toContain(TEXT);
});

it('opens no editor on a page whose load got no answer, until one does', async () => {
  const { container, queries, go } = await mount();
  await expect.poll(() => text(container)).toContain(TEXT);
  const answered = server.load;
  server.load = async () => {
    throw new ApiError(0, 'network', 'No answer');
  };
  await go(`/s/${SPACE}/p/${PAGE}?view=draft`);
  await expect
    .poll(() => queries.getQueryState(pageQuery(ctx, PAGE).queryKey)?.status)
    .toBe('error');
  await expect.poll(() => text(container)).not.toContain(TEXT);
  expect(editorIn(container)).toBeUndefined();
  server.load = answered;
  const reload = () =>
    act(async () => queries.refetchQueries({ queryKey: pageQuery(ctx, PAGE).queryKey }));
  await reload();
  await expect.poll(() => editorIn(container)?.textContent ?? '').toContain(TEXT);
  // Open now, it stays through the next load that gets none.
  const field = editorIn(container);
  server.load = async () => {
    throw new ApiError(0, 'network', 'No answer');
  };
  await reload();
  expect(editorIn(container)).toBe(field);
});

it('opens no editor on it either once another page’s draft was turned to meanwhile', async () => {
  const other = 'p-other' as PageId;
  const { container, queries, go } = await mount();
  await expect.poll(() => text(container)).toContain(TEXT);
  server.load = async () => {
    throw new ApiError(0, 'network', 'No answer');
  };
  await go(`/s/${SPACE}/p/${PAGE}?view=draft`);
  await expect.poll(() => text(container)).not.toContain(TEXT);
  // The other page's info is there from before, and its load still runs.
  queries.setQueryData(pageQuery(ctx, other).queryKey, infoNow() as never);
  server.load = () => new Promise(() => {});
  await go(`/s/${SPACE}/p/${other}?view=draft`);
  await go(`/s/${SPACE}/p/${PAGE}?view=draft`);
  // A short wait, not a signal: nothing tells of an editor that doesn't open.
  await settle(20, { act: true });
  expect(queries.getQueryState(pageQuery(ctx, PAGE).queryKey)?.status).toBe('error');
  expect(editorIn(container)).toBeUndefined();
});
