import {
  type ClientContext,
  InstallationId,
  type PageId,
  type RevisionId,
  type SpaceId,
  TrustStore,
  type UnlockedVault,
} from '@wikistow/client';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vite-plus/test';
import { installationQuery } from '../src/api.ts';
import { connection } from '../src/data/connection.ts';
import { publicLinksChanged, publicLinksQuery, treeQuery } from '../src/data/queries.ts';
import { useTreeChanges } from '../src/data/tree-changes.ts';
import { PublicLinkDialog } from '../src/page/public-link.tsx';
import { vaultStore } from '../src/vault/store.ts';
import { pollActing } from './acting.ts';

// The dialog offers a link, or to turn one on, only from the server's
// answer as it stands: never from a list read before, while it loads again
// or after that failed (#1352).

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Listed = { pageId: string; id: string | null; live: boolean }[];
const fake = vi.hoisted(() => ({
  // Each request for the links, for the test to answer.
  asked: [] as { answer: (links: unknown) => void; fail: () => void }[],
  turnedOn: 0,
}));
vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  const payload = { title: 'Seeds', markdown: 'Sow in May.' };
  return {
    ...actual,
    // No stream: nothing is heard of a change.
    watchTreeChanges: () => new Promise(() => {}),
    pageOperations: {
      ...actual.pageOperations,
      openRevisionOf: async () => ({ opened: { kind: 'current', payload } }),
    },
    publicLinkOperations: {
      ...actual.publicLinkOperations,
      list: () =>
        new Promise((resolve, reject) =>
          fake.asked.push({ answer: resolve, fail: () => reject(new Error('no answer')) }),
        ),
      openPublished: async () => ({ revisionId: 'r1', payload }),
      turnOn: async () => void fake.turnedOn++,
      shareCopy: async () => {},
    },
  };
});

const ctx = {
  trust: new TrustStore(InstallationId.parse('test-installation')),
} as ClientContext;
const page = { spaceId: 'garden' as SpaceId, pageId: 'seeds' as PageId };
const LINKS = publicLinksQuery(ctx, page.spaceId).queryKey;
const ON: Listed = [{ pageId: 'seeds', id: 'abc', live: true }];

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});
let cleanup = () => {};
afterEach(() => {
  cleanup();
  queryClient.clear();
  fake.asked = [];
  fake.turnedOn = 0;
});
beforeAll(() => vaultStore.unlock(ctx, {} as UnlockedVault));

/** The dialog, opened when the app had read `before` as the space's links. */
async function open(before?: Listed, beside?: ReactNode) {
  queryClient.setQueryData(installationQuery.queryKey, { origin: 'https://wiki.test' } as never);
  queryClient.setQueryData(treeQuery(ctx, page.spaceId).queryKey, {
    pages: [{ id: page.pageId, publishedHead: 'r1' as RevisionId }],
  } as never);
  if (before) queryClient.setQueryData(LINKS, before as never);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        {beside}
        <PublicLinkDialog page={page} title="Seeds" open onOpenChange={() => {}} />
      </QueryClientProvider>,
    ),
  );
}

const said = () => document.body.textContent ?? '';
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
const address = () => document.querySelector<HTMLInputElement>('input[readonly]')?.value;
const press = async (name: string) => {
  await pollActing(() => button(name)?.disabled).toBe(false);
  await act(async () => button(name)?.click());
};
const reply = async (index: number, how: (request: (typeof fake.asked)[number]) => void) => {
  await pollActing(() => fake.asked.length).toBe(index + 1);
  await act(async () => how(fake.asked[index]!));
};

it('offers no link from an earlier list while it checks', async () => {
  await open(ON);
  await pollActing(said).toContain('Checking for a public link…');
  expect(address()).toBeUndefined();
  // It was turned off meanwhile.
  await reply(0, (request) => request.answer([]));
  await pollActing(() => !!button('Turn on public link')).toBe(true);
  expect(address()).toBeUndefined();
});

it('offers no link from a list asked for before it opened', async () => {
  // As the sidebar asks, slowly answered.
  const stop = new QueryObserver(queryClient, publicLinksQuery(ctx, page.spaceId)).subscribe(
    () => {},
  );
  expect(fake.asked).toHaveLength(1);
  await open();
  await pollActing(() => fake.asked.length).toBe(2);
  await act(async () => fake.asked[0]!.answer(ON));
  await pollActing(() => queryClient.getQueryData(LINKS)).toEqual(ON);
  expect(address()).toBeUndefined();
  expect(said()).toContain('Checking for a public link…');

  await reply(1, (request) => request.answer([]));
  await pollActing(() => !!button('Turn on public link')).toBe(true);
  stop();
});

it('offers no link from its first list when the link changed before that came', async () => {
  await open();
  await pollActing(() => fake.asked.length).toBe(1);
  // As the server's change notice does (`useTreeChanges`).
  await act(() => {
    void publicLinksChanged(queryClient, LINKS);
    return Promise.resolve();
  });
  await pollActing(() => fake.asked.length).toBe(2);
  await act(async () => fake.asked[0]!.answer(ON));
  expect(address()).toBeUndefined();
  await reply(1, (request) => request.answer([]));
  await pollActing(() => !!button('Turn on public link')).toBe(true);
});

it.each([
  ['its first list', false],
  // Asked for as the tab was back in view once already.
  ['a list still loading', true],
])(
  'offers no link from %s when the tab was out of view before that came (#1587)',
  async (_what, shown) => {
    function Listening() {
      useTreeChanges(ctx);
      return null;
    }
    const away = async () => {
      const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      const change = () =>
        void document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
      await act(async () => change());
      // Turned off elsewhere while the change stream is stopped.
      seen.mockReturnValue('visible');
      await act(async () => change());
      seen.mockRestore();
    };
    await open(undefined, <Listening />);
    if (shown) {
      await reply(0, (request) => request.answer(ON));
      await pollActing(address).toBe('https://wiki.test/p/abc');
      await act(() => {
        void queryClient.refetchQueries({ queryKey: LINKS });
        return Promise.resolve();
      });
    }
    const old = shown ? 1 : 0;
    await pollActing(() => fake.asked.length).toBe(old + 1);
    await away();
    await pollActing(() => fake.asked.length).toBe(old + 2);
    await act(async () => fake.asked[old]!.answer(ON));
    expect(address()).toBeUndefined();
    expect(said()).toContain('Checking for a public link…');
    await reply(old + 1, (request) => request.answer([]));
    await pollActing(() => !!button('Turn on public link')).toBe(true);
  },
);

it('asks whether the server is back before it tries again', async () => {
  await open([]);
  connection.setProbe(async () => true);
  connection.lost();
  await reply(0, (request) => request.fail());
  await press('Try again');
  await reply(1, (request) => request.answer(ON));
  expect(connection.get().online).toBe(true);
  await pollActing(address).toBe('https://wiki.test/p/abc');
});

it('doesn’t offer to turn on a link it just turned on, when the links don’t load again', async () => {
  await open([]);
  await reply(0, (request) => request.answer([]));
  await press('Turn on public link');
  await pollActing(() => fake.asked.length).toBe(2);
  expect(fake.turnedOn).toBe(1);
  expect(button('Turn on public link')).toBeUndefined();

  await reply(1, (request) => request.fail());
  await pollActing(said).toContain('Couldn’t check whether this page has a public link.');
  expect(button('Turn on public link')).toBeUndefined();

  await press('Try again');
  await reply(2, (request) => request.answer(ON));
  await pollActing(address).toBe('https://wiki.test/p/abc');
});
