import type { ClientContext, DirectoryEntry, SpaceId } from '@wikistow/client';
import { QueryClient, QueryClientProvider, QueryObserver, useQuery } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { refreshAccess, spacesQuery } from '../src/data/queries.ts';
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
  spaceLoads: [] as ((shared: boolean) => Promise<unknown>)[],
  spacesLoaded: 0,
  /** Whether each load of the space list asked to share (`CallOptions.shared`). */
  sharedLoads: [] as boolean[],
  /** Owners this app follows at their new key, so they are ones to add again. */
  followed: false,
  follows: [] as unknown[],
  /** Answers a space's shares, as held. */
  shares: null as null | Promise<never[]>,
}));

vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    spaceOperations: {
      ...actual.spaceOperations,
      loadSpaces: (_ctx: unknown, { shared = false } = {}) => {
        fake.sharedLoads.push(shared);
        const load = fake.spaceLoads[fake.spacesLoaded++];
        return load ? load(shared) : Promise.resolve([house]);
      },
    },
    groupOperations: { ...actual.groupOperations, loadWaiting: async () => [] },
    ownerOperations: {
      ...actual.ownerOperations,
      ownerToConfirm: async () => null,
      removalPending: () => [],
      transferPending: () => false,
    },
    sharingOperations: {
      ...actual.sharingOperations,
      listShares: (_ctx: unknown, id: string) =>
        id === 's-other' && fake.shares ? fake.shares : Promise.resolve([]),
    },
    rotatedShareOperations: {
      ...actual.rotatedShareOperations,
      ownersToAddAgain: () => (fake.followed ? [alice] : []),
    },
    followOperations: { ...actual.followOperations, followsOf: () => fake.follows },
    spaceKeys: async () => ({}),
  };
});

const house = { id: spaceId, kind: 'shared', role: 'owner', metadata: null };
const other = { ...house, id: 's-other' as SpaceId };
const ctx = {} as ClientContext;

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
  fake.spaceLoads = [];
  fake.spacesLoaded = 0;
  fake.sharedLoads = [];
  fake.followed = false;
  fake.follows = [];
  fake.shares = null;
});

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe('the owner work', () => {
  it('checks the spaces the server lists, not the list shown (#943)', async () => {
    const client = newClient();
    fake.followed = true;
    // The list shown came before another owner made this person an owner
    // of `other`; a read shared with it would still give that list.
    fake.spaceLoads = [async () => [house], async (shared) => (shared ? [house] : [house, other])];
    const shown = new QueryObserver(client, spacesQuery(ctx));
    unmounts.push(shown.subscribe(() => {}));
    await vi.waitFor(() => expect(shown.getCurrentResult().data).toEqual([house]));

    const work = await client.fetchQuery(pendingOwnerWorkQuery(ctx));
    expect(work.spaces.map((space) => space.spaceId)).toEqual([spaceId, other.id]);
    expect(fake.sharedLoads).toEqual([true, false]);
  });

  it('reads the spaces afresh when worked out again while its read is on its way (#943)', async () => {
    const client = newClient();
    fake.followed = true;
    // The first run's read is held; this person is made an owner of
    // `other` meanwhile, so the run that replaces it must see `other`.
    let release = () => {};
    fake.spaceLoads = [
      () => new Promise((resolve) => (release = () => resolve([house]))),
      async () => [house, other],
    ];
    const { container, loads } = await note(client);
    await vi.waitFor(() => expect(fake.spacesLoaded).toBe(1));

    await act(() =>
      refreshAccess(client, { revisions: { clear() {} } } as unknown as ClientContext),
    );
    await vi.waitFor(() => expect(container.textContent).toBe('add-again,add-again'));
    expect(fake.spacesLoaded).toBe(2);
    expect(fake.sharedLoads).toEqual([false, false]);
    release();
    await act(async () => {});
    expect(container.textContent).toBe('add-again,add-again');
    expect(loads).toHaveBeenCalledTimes(2);
  });

  it('is worked out though the space list shown loads again meanwhile', async () => {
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

    // The work reads the list itself, while the load shown gives way to
    // another, as the server's tree changes ask for (`useTreeChanges`).
    const work = client.fetchQuery(pendingOwnerWorkQuery(ctx));
    await vi.waitFor(() => expect(fake.spacesLoaded).toBe(3));
    await client.invalidateQueries({ queryKey: spacesQuery(ctx).queryKey });
    release();

    await expect(work).resolves.toEqual({
      spaces: [{ spaceId, name: null, work: ['add-again'], waiting: [], addAgain: [alice] }],
      unchecked: 0,
      followed: '',
    });
    expect(fake.sharedLoads).toEqual([true, true, false, true]);
  });

  it('isn’t worked out once locking drops the space list it reads', async () => {
    const client = newClient();
    fake.spaceLoads = [() => new Promise(() => {})];
    const work = client.fetchQuery(pendingOwnerWorkQuery(ctx));
    await vi.waitFor(() => expect(fake.spacesLoaded).toBe(1));
    // As locking the vault does.
    client.removeQueries({ queryKey: [PLAIN] });

    await expect(work).rejects.toThrow();
    expect(fake.spacesLoaded).toBe(1);
    expect(client.getQueryData(spacesQuery(ctx).queryKey)).toBeUndefined();
  });

  /** Alice followed to their new key, or only that its notice was seen. */
  const follow = (seen = false) =>
    ({ from: { identity: { id: 'alice' } }, to: { id: 'alice', keyHash: 'k2' }, seen }) as never;
  /** The record read again, as every few seconds (`followsQuery`). */
  const readRecord = (client: QueryClient) =>
    act(() => client.invalidateQueries({ queryKey: [PLAIN, 'follows'] }));

  /** The note's work, shown as it is worked out, each time counted in `loads`. */
  async function note(client: QueryClient) {
    const loads = vi.fn();
    function Note() {
      const work = useQuery({
        ...pendingOwnerWorkQuery(ctx),
        queryFn: async (context) => {
          loads();
          return pendingOwnerWorkQuery(ctx).queryFn!(context as never);
        },
      });
      const { data } = work;
      useWorkAfterFollows(ctx, work);
      return <p>{data?.spaces.flatMap((space) => space.work).join() ?? 'working'}</p>;
    }
    const container = document.createElement('div');
    const root = createRoot(container);
    const unmount = () => act(() => root.unmount());
    unmounts.push(unmount);
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Note />
        </QueryClientProvider>,
      ),
    );
    return { container, loads, unmount };
  }

  it('is worked out again once the app follows an owner to a new key', async () => {
    const client = newClient();
    const { container, loads } = await note(client);
    await vi.waitFor(() => expect(container.textContent).toBe(''));
    expect(loads).toHaveBeenCalledTimes(1);

    // A lookup follows Alice after the work was worked out.
    fake.followed = true;
    fake.follows = [follow()];
    await readRecord(client);
    await vi.waitFor(() => expect(container.textContent).toBe('add-again'));
    expect(loads).toHaveBeenCalledTimes(2);

    // Saying OK to its notice changes nothing here.
    fake.follows = [follow(true)];
    await readRecord(client);
    await vi.waitFor(() =>
      expect(client.getQueryData<{ seen: boolean }[]>([PLAIN, 'follows'])?.[0]?.seen).toBe(true),
    );
    await act(async () => {});
    expect(loads).toHaveBeenCalledTimes(2);
  });

  it('is worked out again when the app follows an owner while it is worked out', async () => {
    const client = newClient();
    fake.spaceLoads = [async () => [house, other]];
    let release = () => {};
    fake.shares = new Promise((resolve) => (release = () => resolve([])));
    const { container, loads } = await note(client);
    await vi.waitFor(() => expect(loads).toHaveBeenCalledTimes(1));

    // Alice's space is worked out, without them; another space still is
    // when the app follows them.
    await readRecord(client);
    fake.followed = true;
    fake.follows = [follow()];
    await readRecord(client);
    fake.shares = null;
    release();

    await vi.waitFor(() => expect(container.textContent).toBe('add-again'));
    expect(loads).toHaveBeenCalledTimes(2);
  });

  it('is worked out again when the app followed an owner while nothing showed it', async () => {
    const client = newClient();
    const first = await note(client);
    await vi.waitFor(() => expect(first.container.textContent).toBe(''));
    first.unmount();

    // As in Settings, where the note isn't shown.
    fake.followed = true;
    fake.follows = [follow()];
    const again = await note(client);

    await vi.waitFor(() => expect(again.container.textContent).toBe('add-again'));
    expect(first.loads).toHaveBeenCalledTimes(1);
    expect(again.loads).toHaveBeenCalledTimes(1);
  });

  // #854: two ways the note stayed wrong until the page was reloaded.

  it('is worked out again when the app follows an owner after it failed', async () => {
    const client = newClient();
    // The space list fails once, as with a passing server error.
    fake.spaceLoads = [() => Promise.reject(new Error('500'))];
    const { container, loads } = await note(client);
    await vi.waitFor(() =>
      expect(client.getQueryState([PLAIN, 'pending-owner-work'])?.status).toBe('error'),
    );
    expect(container.textContent).toBe('working');

    // A lookup elsewhere follows Alice.
    fake.followed = true;
    fake.follows = [follow()];
    await readRecord(client);

    await vi.waitFor(() => expect(container.textContent).toBe('add-again'));
    expect(loads).toHaveBeenCalledTimes(2);
  });

  it('isn’t worked out again after it failed while the follows stay the same', async () => {
    const client = newClient();
    fake.spaceLoads = [() => Promise.reject(new Error('500'))];
    const { loads } = await note(client);
    await vi.waitFor(() =>
      expect(client.getQueryState([PLAIN, 'pending-owner-work'])?.status).toBe('error'),
    );
    await readRecord(client);
    await readRecord(client);
    await act(async () => {});
    expect(loads).toHaveBeenCalledTimes(1);
  });

  it('is worked out afresh when access changes while it is first worked out', async () => {
    const client = newClient();
    fake.spaceLoads = [async () => [house, other]];
    let release = () => {};
    fake.shares = new Promise((resolve) => (release = () => resolve([])));
    // The work's own lookups follow Alice to their new key as it starts.
    fake.followed = true;
    const { container, loads } = await note(client);
    await vi.waitFor(() => expect(loads).toHaveBeenCalledTimes(1));
    fake.follows = [follow()];
    await readRecord(client);

    // Alice's space is worked out with them to add again; another space
    // still is when the person says **Not them?** to Alice's new key.
    fake.followed = false;
    fake.follows = [];
    fake.shares = null;
    await act(() =>
      refreshAccess(client, { revisions: { clear() {} } } as unknown as ClientContext),
    );

    // Worked out afresh while the first is still held, never showing its answer.
    expect(loads).toHaveBeenCalledTimes(2);
    expect(client.getQueryState([PLAIN, 'pending-owner-work'])?.fetchStatus).toBe('idle');
    expect(container.textContent).toBe('');
    release();
    await readRecord(client);
    await act(async () => {});
    expect(container.textContent).toBe('');
    expect(loads).toHaveBeenCalledTimes(2);
  });
});
