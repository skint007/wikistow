import {
  IdentityId,
  ShareId,
  SpaceId,
  type ClientContext,
  type rotatedShareOperations,
  type UnlockedVault,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { sharesQuery, spacesQuery, treeQuery } from '../src/data/queries.ts';
import { FinishRotationDialog } from '../src/sharing/finish-rotation.tsx';
import { peopleQuery, type Person } from '../src/sharing/people.ts';
import { vaultStore } from '../src/vault/store.ts';
import { pollActing } from './acting.ts';

// Finish replacing your keys rotates shares of several spaces at once: who
// is marked Owner is each space's own (#1360).

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const HOUSE = SpaceId.parse('s-house');
const CLUB = SpaceId.parse('s-club');
const RECIPES = ShareId.parse('sh-recipes');
const FIXTURES = ShareId.parse('sh-fixtures');
const ME = IdentityId.parse('i-me');
const SAM = IdentityId.parse('i-sam');
const names = new Map<string, string>([
  [ME, 'Alice'],
  [SAM, 'Sam'],
]);

const fake = vi.hoisted(() => ({
  finishing: [] as unknown[],
  /** Each space's owners, as the server lists them; none where they can't be read. */
  owners: new Map<string, string[]>(),
}));
vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    rotatedShareOperations: {
      ...actual.rotatedShareOperations,
      planFinishing: async () => fake.finishing,
    },
    spaceKeys: async (_ctx: unknown, spaceId: string) => {
      const owners = fake.owners.get(spaceId);
      if (!owners) throw new Error('Not read');
      return { listed: owners.map((id) => ({ identity: { id } })) };
    },
  };
});

const ctx = {
  identity: { public: { id: ME } },
  contacts: { book: { payloads: { shared: { contacts: [] }, private: { labels: {} } } } },
  api: {
    call: async () => {
      throw new ApiError(0, 'network', 'No answer');
    },
  },
} as unknown as ClientContext;
vaultStore.unlock(ctx, {} as UnlockedVault);

const finishing = (spaceId: SpaceId, shareId: ShareId, sam: 'editor' | 'reader') =>
  ({
    spaceId,
    failed: [],
    rotations: [
      {
        plan: {
          spaceId,
          shareId,
          keyVersion: 2,
          remaining: [
            { identity: { id: ME }, role: 'editor' },
            { identity: { id: SAM }, role: sam },
          ],
          leftOut: [],
          removed: [],
          demoted: [],
          rekeyed: [],
          waiting: [],
          offers: [],
        },
      },
    ],
  }) as unknown as rotatedShareOperations.Finishing;

let cleanup = () => {};
afterEach(() => cleanup());

async function open() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  queryClient.setQueryData(spacesQuery(ctx).queryKey, []);
  for (const spaceId of [HOUSE, CLUB]) {
    queryClient.setQueryData(treeQuery(ctx, spaceId).queryKey, {
      shares: [],
      folders: [],
      pages: [],
    } as never);
    queryClient.setQueryData(sharesQuery(ctx, spaceId).queryKey, [] as never);
  }
  queryClient.setQueryData(
    peopleQuery(ctx, [ME, SAM]).queryKey,
    new Map(
      [...names].map(([id, name]) => [id, { id, name, status: 'confirmed', avatar: null }]),
    ) as unknown as Map<string, Person>,
  );
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <FinishRotationDialog open onClose={() => {}} />
      </QueryClientProvider>,
    ),
  );
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
    queryClient.clear();
  };
}

/** What each folder's list says Sam is, in the order shown. */
const sam = () =>
  [...document.querySelectorAll('dialog li')]
    .filter((row) => row.textContent?.includes('Sam'))
    .map((row) => row.lastElementChild?.textContent);

it('marks a co-owner of one space as Owner there only', async () => {
  fake.owners = new Map([
    [HOUSE, [ME, SAM]],
    [CLUB, [ME]],
  ]);
  fake.finishing = [finishing(HOUSE, RECIPES, 'editor'), finishing(CLUB, FIXTURES, 'reader')];
  await open();
  await pollActing(sam).toEqual(['Owner', 'Reader']);
});

it('never says nothing is left where a folder couldn’t be worked out (#1757)', async () => {
  const shown = () => document.querySelector('dialog')?.textContent ?? '';
  const none = 'No shared folder here is left to move.';
  fake.finishing = [
    { spaceId: HOUSE, rotations: [], failed: [{ shareId: RECIPES, code: 'rate-limited' }] },
  ];
  await open();
  await pollActing(() => shown().includes('couldn’t work out new keys')).toBe(true);
  expect(shown()).not.toContain(none);
  cleanup();
  fake.finishing = [];
  await open();
  await pollActing(() => shown().includes(none)).toBe(true);
});
