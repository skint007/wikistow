import type { ClientContext, DirectoryEntry, SpaceId } from '@wikistow/client';
import { QueryClient, QueryClientProvider, QueryObserver, useQuery } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { spacesQuery } from '../src/data/queries.ts';
import { pendingOwnerWorkQuery, useWorkAfterFollows } from '../src/sharing/pending-owner-work.tsx';
import { PLAIN } from '../src/vault/store.ts';

// What waits for an owner (#841): the note's work isn't lost to the spaces
// loading again as it is worked out, and it is worked out again once the
// app follows an owner who replaced their keys.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const spaceId = 's-house' as SpaceId;
const alice = { identity: { id: 'alice' }, name: 'Alice' } as unknown as DirectoryEntry;

// The server and the person's record, as each test sets them.
const fake = vi.hoisted(() => ({
  /** Each load of the space list, answered in turn. */
  spaceLoads: [] as (() => Promise<unknown>)[],
  spacesLoaded: 0,
  /** Owners this app follows at their new key, so they are ones to add again. */
  followed: false,
  follows: [] as unknown[],
}));

vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    spaceOperations: {
      ...actual.spaceOperations,
      loadSpaces: () => {
        const load = fake.spaceLoads[fake.spacesLoaded++];
        return load ? load() : Promise.resolve([house]);
      },
    },
    groupOperations: { ...actual.groupOperations, loadWaiting: async () => [] },
    ownerOperations: {
      ...actual.ownerOperations,
      ownerToConfirm: async () => null,
      removalPending: () => [],
      transferPending: () => false,
    },
    sharingOperations: { ...actual.sharingOperations, listShares: async () => [] },
    rotatedShareOperations: {
      ...actual.rotatedShareOperations,
      ownersToAddAgain: () => (fake.followed ? [alice] : []),
    },
    followOperations: { ...actual.followOperations, followsOf: () => fake.follows },
    spaceKeys: async () => ({}),
  };
});

const house = { id: spaceId, kind: 'shared', role: 'owner', metadata: null };
const ctx = {} as ClientContext;

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  fake.spaceLoads = [];
  fake.spacesLoaded = 0;
  fake.followed = false;
  fake.follows = [];
});

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe('the owner work', () => {
  it('is worked out though the space list it joined loads again meanwhile', async () => {
    const client = newClient();
    fake.followed = true;
    // The list is shown (as in the sidebar), and loading again, held.
    let release = () => {};
    fake.spaceLoads = [
      async () => [house],
      () => new Promise((resolve) => (release = () => resolve([house]))),
    ];
    const shown = new QueryObserver(client, spacesQuery(ctx));
    unmounts.push(shown.subscribe(() => {}));
    await vi.waitFor(() => expect(shown.getCurrentResult().data).toEqual([house]));
    void shown.refetch();
    await vi.waitFor(() => expect(fake.spacesLoaded).toBe(2));

    // The work joins that load, which then gives way to another, as the
    // server's tree changes ask for (`useTreeChanges`).
    const work = client.fetchQuery(pendingOwnerWorkQuery(ctx, client));
    await new Promise((resolve) => setTimeout(resolve));
    await client.invalidateQueries({ queryKey: spacesQuery(ctx).queryKey });
    release();

    await expect(work).resolves.toEqual({
      spaces: [{ spaceId, name: null, work: ['add-again'], waiting: [], addAgain: [alice] }],
      unchecked: 0,
    });
    expect(fake.spacesLoaded).toBe(3);
  });

  it('isn’t worked out once locking drops the space list it joined', async () => {
    const client = newClient();
    fake.spaceLoads = [() => new Promise(() => {})];
    const work = client.fetchQuery(pendingOwnerWorkQuery(ctx, client));
    await vi.waitFor(() => expect(fake.spacesLoaded).toBe(1));
    // As locking the vault does.
    client.removeQueries({ queryKey: [PLAIN] });

    await expect(work).rejects.toThrow();
    expect(fake.spacesLoaded).toBe(1);
    expect(client.getQueryData(spacesQuery(ctx).queryKey)).toBeUndefined();
  });

  it('is worked out again once the app follows an owner to a new key', async () => {
    const client = newClient();
    const follow = (seen: boolean) =>
      ({ from: { identity: { id: 'alice' } }, to: { id: 'alice', keyHash: 'k2' }, seen }) as never;
    const loads = vi.fn();
    function Note() {
      useWorkAfterFollows(ctx);
      const { data } = useQuery({
        ...pendingOwnerWorkQuery(ctx, client),
        queryFn: async (context) => {
          loads();
          return pendingOwnerWorkQuery(ctx, client).queryFn!(context as never);
        },
      });
      return <p>{data?.spaces.flatMap((space) => space.work).join() ?? 'working'}</p>;
    }
    const container = document.createElement('div');
    const root = createRoot(container);
    unmounts.push(() => act(() => root.unmount()));
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Note />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(() => expect(container.textContent).toBe(''));
    expect(loads).toHaveBeenCalledTimes(1);

    // A lookup follows Alice after the work was worked out; the record is
    // read again, as every few seconds.
    fake.followed = true;
    fake.follows = [follow(false)];
    await act(() => client.invalidateQueries({ queryKey: [PLAIN, 'follows'] }));
    await vi.waitFor(() => expect(container.textContent).toBe('add-again'));
    expect(loads).toHaveBeenCalledTimes(2);

    // Saying OK to its notice changes nothing here.
    fake.follows = [follow(true)];
    await act(() => client.invalidateQueries({ queryKey: [PLAIN, 'follows'] }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(loads).toHaveBeenCalledTimes(2);
  });
});
