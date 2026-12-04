import {
  IdentityId,
  ShareId,
  SpaceId,
  type ClientContext,
  type ownerOperations,
  type PublicIdentity,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { userEvent } from 'vite-plus/test/browser/context';
import { afterEach, expect, it, vi } from 'vite-plus/test';

// Removing a co-owner who replaced their keys instead of adding them again
// (protocol section 4.6, #327), moved down from the e2e spec (#844): a member
// only that owner's earlier key gave access is offered, unticked, and a tick
// keeps them, as a reader, in what is sent. What the server does with the
// removal is `share-rotation.integration.test.ts`'s.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SPACE = SpaceId.parse('s-house');
const SHARE = ShareId.parse('sh-garden');
const RITA = IdentityId.parse('i-rita');
const MIA = IdentityId.parse('i-mia');
const ME = IdentityId.parse('i-me');

const fake = vi.hoisted(() => ({
  /** Each `planOwnerRemoval` call's ticks, by share. */
  planned: [] as unknown[],
  /** What each command run was given. */
  ran: [] as { command: string; input: unknown }[],
  refreshed: 0,
  closed: 0,
}));

/** One share's rotation, with Mia waiting on an earlier key of Rita's, and with Mia kept if ticked. */
function removal(tick?: ReadonlyMap<string, readonly { identityId: string; role: string }[]>) {
  const kept = tick?.get(SHARE)?.some((t) => t.identityId === MIA) ?? false;
  const mia = { id: MIA } as PublicIdentity;
  return {
    spaceId: SPACE,
    owner: { id: RITA } as PublicIdentity,
    permissionVersion: 3,
    rotations: [
      {
        permissionVersion: 2,
        plan: {
          spaceId: SPACE,
          shareId: SHARE,
          keyVersion: 2,
          remaining: [
            { identity: { id: ME } as PublicIdentity, role: 'editor' as const },
            ...(kept ? [{ identity: mia, role: 'reader' as const }] : []),
          ],
          leftOut: [
            { identityId: RITA, reason: 'left-out' as const },
            ...(kept ? [] : [{ identityId: MIA, reason: 'old-key' as const }]),
          ],
          removed: [RITA],
          demoted: [],
          rekeyed: [],
          waiting: kept ? [] : [MIA],
          offers: [
            {
              identityId: MIA,
              reason: 'old-key' as const,
              identity: mia,
              role: 'reader' as const,
              vouched: false,
            },
          ],
        },
      },
    ],
  } as unknown as ownerOperations.PlannedOwnerRemoval;
}

vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    ownerOperations: {
      ...actual.ownerOperations,
      planOwnerRemoval: async (
        _ctx: unknown,
        { tick }: { tick?: ReadonlyMap<string, readonly { identityId: string; role: string }[]> },
      ) => {
        fake.planned.push(tick && [...tick]);
        return removal(tick);
      },
    },
    // The stand-in identities have no keys to compare: the plan worked out
    // again differs only by the tick (`changedBeyondTicks` is the client's).
    rotatedShareOperations: { ...actual.rotatedShareOperations, changedBeyondTicks: () => false },
  };
});
vi.mock(import('../src/commands/command.ts'), async (actual) => ({
  ...(await actual()),
  runCommand: (async (command: { id: string }, input: unknown) => {
    fake.ran.push({ command: command.id, input });
  }) as never,
}));

// What refetches after an owner action is `refreshAccess`'s; here it is only told.
vi.mock(import('../src/data/queries.ts'), async (actual) => ({
  ...(await actual()),
  refreshAccess: async () => {
    fake.refreshed++;
  },
}));

const { OwnerDialog } = await import('../src/sharing/owner-dialog.tsx');
const { vaultStore } = await import('../src/vault/store.ts');
const { ownerToConfirmQuery, sharesQuery, spaceKeysQuery, spacesQuery, treeQuery } =
  await import('../src/data/queries.ts');
const { peopleQuery } = await import('../src/sharing/people.ts');

const ctx = {
  identity: { public: { id: ME } },
  contacts: { book: { payloads: { shared: { contacts: [] }, private: { labels: {} } } } },
  trust: { check: () => null },
  api: {
    call: async () => {
      throw new ApiError(0, 'network', 'No answer');
    },
  },
} as unknown as ClientContext;
vaultStore.unlock(ctx, {} as never);

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

const person = (id: string, name: string) => ({
  id,
  name,
  nameless: false,
  email: null,
  self: id === ME,
  entry: null,
  status: 'pinned' as const,
  pinnedKey: null,
  pinned: null,
  avatar: null,
});

async function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  client.setQueryData(spacesQuery(ctx).queryKey, [{ id: SPACE, role: 'owner' }] as never);
  client.setQueryData(ownerToConfirmQuery(ctx, SPACE).queryKey, null as never);
  client.setQueryData(treeQuery(ctx, SPACE).queryKey, {
    pages: [],
    folders: [],
    shares: [],
  } as never);
  client.setQueryData(spaceKeysQuery(ctx, SPACE).queryKey, {
    listed: [{ identity: { id: ME } }, { identity: { id: RITA } }],
  } as never);
  client.setQueryData(sharesQuery(ctx, SPACE).queryKey, [] as never);
  const people = new Map([
    [ME, person(ME, 'You')],
    [RITA, person(RITA, 'Rita Rotated')],
    [MIA, person(MIA, 'Mia Member')],
  ]);
  for (const ids of [[RITA], [ME, RITA, MIA], [ME, MIA, RITA]])
    client.setQueryData(peopleQuery(ctx, ids).queryKey, people as never);
  const root = createRootRoute({
    component: () => (
      <OwnerDialog
        spaceId={SPACE}
        action={{ kind: 'remove', ownerId: RITA, retry: false }}
        onAction={() => {}}
        onClose={() => fake.closed++}
      />
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: '/' })]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const react = createRoot(container);
  await act(async () =>
    react.render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  unmounts.push(() => {
    act(() => react.unmount());
    container.remove();
  });
}

const dialog = () => document.querySelector<HTMLElement>('dialog[open]')!;
const button = (name: string) =>
  [...dialog().querySelectorAll('button')].find((each) => each.textContent === name)!;

it('offers a member only the removed owner’s earlier key gave access, and keeps them as a reader once ticked', async () => {
  fake.planned.length = 0;
  fake.ran.length = 0;
  fake.refreshed = 0;
  fake.closed = 0;
  await draw();
  await expect
    .poll(() => dialog()?.textContent ?? '')
    .toContain('Remove Rita Rotated as an owner?');
  await expect
    .poll(() => dialog().textContent)
    .toContain('Waits: only earlier keys of an owner gave them access');
  const keep = dialog().querySelector<HTMLInputElement>(
    'input[aria-label="Keep their access: Mia Member"]',
  )!;
  expect(keep.checked).toBe(false);
  await userEvent.click(keep);
  expect(keep.checked).toBe(true);
  await userEvent.click(button('Remove owner'));
  await expect.poll(() => fake.ran.map(({ command }) => command)).toEqual(['owner.remove']);
  // Worked out again with the tick, and sent with Mia kept as a reader.
  expect(fake.planned.at(-1)).toEqual([[SHARE, [{ identityId: MIA, role: 'reader' }]]]);
  const sent = (fake.ran[0]!.input as { removal: ownerOperations.PlannedOwnerRemoval }).removal;
  expect(sent.tick).toEqual(new Map([[SHARE, [{ identityId: MIA, role: 'reader' }]]]));
  expect(sent.rotations[0]!.plan.remaining).toContainEqual({
    identity: { id: MIA },
    role: 'reader',
  });
  // Done: access is read again, and the dialog closes, saying nothing went wrong.
  await expect.poll(() => fake.closed).toBe(1);
  expect(fake.refreshed).toBe(1);
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
});
