import type { ClientContext, DirectoryEntry, SpaceId, UnlockedVault } from '@wikistow/client';
import { QueryClient, QueryClientProvider, QueryObserver, useQuery } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { refreshAccess, spacesQuery } from '../src/data/queries.ts';
import {
  PendingOwnerWork,
  pendingOwnerWorkQuery,
  useAgentWork,
  useWorkAfterFollows,
} from '../src/sharing/pending-owner-work.tsx';
import { PLAIN, vaultStore } from '../src/vault/store.ts';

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
  /** Answers a space's shares, as held. */
  shares: null as null | Promise<never[]>,
  /** How often the agent work ran, and how often it fails first. */
  agentWork: 0,
  agentWorkFails: 0,
  /** The assistants left unfinished that it takes back first, and how often the agent work ran by then. */
  unfinished: [] as string[],
  workedBefore: null as number | null,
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
    // The client's own work, with this test's spaces: a space's shares
    // answered as held, then who to add again read, as `pendingOwnerWork`
    // reads them.
    ownerWorkOperations: {
      ...actual.ownerWorkOperations,
      pendingOwnerWork: async (_ctx: unknown, spaces: { id: SpaceId; role: string }[]) => {
        const found = await Promise.all(
          spaces
            .filter((space) => space.role === 'owner')
            .map(async (space) => {
              if (space.id === 's-other' && fake.shares) await fake.shares;
              const addAgain = fake.followed ? [alice] : [];
              const work = addAgain.length > 0 ? ['add-again' as const] : [];
              return { spaceId: space.id, work, waiting: [], addAgain };
            }),
        );
        return { spaces: found.filter((space) => space.work.length > 0), unchecked: 0 };
      },
    },
    agentOperations: {
      ...actual.agentOperations,
      agentWork: async () => {
        if (++fake.agentWork <= fake.agentWorkFails) throw new Error('500');
        return { offRecord: 0, toConfirm: 0 };
      },
    },
    appAgentOperations: {
      ...actual.appAgentOperations,
      removeUnfinishedAgents: async () => {
        fake.workedBefore ??= fake.agentWork;
        return fake.unfinished;
      },
    },
    followOperations: { ...actual.followOperations, followsOf: () => fake.follows },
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
  fake.followed = false;
  fake.follows = [];
  fake.shares = null;
  fake.agentWork = 0;
  fake.agentWorkFails = 0;
  fake.unfinished = [];
  fake.workedBefore = null;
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
    // A turn, not a wait for time, for the work to join the load: joining
    // shows nothing to wait for.
    await new Promise((resolve) => setTimeout(resolve));
    await client.invalidateQueries({ queryKey: spacesQuery(ctx).queryKey });
    release();

    await expect(work).resolves.toEqual({
      spaces: [{ spaceId, name: null, work: ['add-again'], waiting: [], addAgain: [alice] }],
      unchecked: 0,
      followed: '',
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
        ...pendingOwnerWorkQuery(ctx, client),
        queryFn: async (context) => {
          loads();
          return pendingOwnerWorkQuery(ctx, client).queryFn!(context as never);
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

describe('the agent work', () => {
  /** Both works, as the note runs them, once `ready`. */
  async function note(client: QueryClient) {
    function Note({ ready }: { ready: boolean }) {
      const work = useQuery({ ...pendingOwnerWorkQuery(ctx, client), enabled: ready });
      const agents = useAgentWork(ctx, ready, work);
      return (
        <p>{`${ready ? 'online' : 'offline'}, ${work.status}, ${agents ? (agents.failed ? 'failed' : 'done') : 'none'}`}</p>
      );
    }
    const container = document.createElement('div');
    const root = createRoot(container);
    unmounts.push(() => act(() => root.unmount()));
    const show = (ready: boolean) =>
      act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <Note ready={ready} />
          </QueryClientProvider>,
        ),
      );
    await show(true);
    /** What is on screen: the connection, the owner work and the agent work. */
    const said = () => container.textContent;
    return { show, said };
  }
  /** The space list, held until it is answered or refused. */
  const held = () => {
    let settle = { answer: () => {}, fail: () => {} };
    const load = () =>
      new Promise((resolve, reject) => {
        settle = { answer: () => resolve([house]), fail: () => reject(new Error('500')) };
      });
    return { load, answer: () => settle.answer(), fail: () => settle.fail() };
  };

  it('runs after the owner work, though that failed (#1390)', async () => {
    const client = newClient();
    const spaces = held();
    fake.spaceLoads = [spaces.load];
    const { said } = await note(client);
    await vi.waitFor(() => expect(fake.spacesLoaded).toBe(1));
    expect(fake.agentWork).toBe(0);

    await act(async () => spaces.fail());
    await vi.waitFor(() => expect(said()).toBe('online, error, done'));
    expect(fake.agentWork).toBe(1);
  });

  it('runs once more when it failed too, and the owner work then succeeds', async () => {
    const client = newClient();
    fake.spaceLoads = [() => Promise.reject(new Error('500'))];
    fake.agentWorkFails = 5;
    const { said } = await note(client);
    await vi.waitFor(() => expect(said()).toBe('online, error, failed'));
    expect(fake.agentWork).toBe(1);

    // The server is well again, as the person comes back to the tab.
    const back = () =>
      act(() => client.refetchQueries({ queryKey: [PLAIN, 'pending-owner-work'] }));
    await back();
    await vi.waitFor(() => expect(fake.agentWork).toBe(2));
    // Failed after the owner work succeeded: it waits for the next unlock.
    await vi.waitFor(() => expect(client.isFetching()).toBe(0));
    await back();
    await act(async () => {});
    expect(fake.agentWork).toBe(2);
    expect(said()).toBe('online, success, failed');
  });

  it('waits for the connection, and the owner work again, after a dropped one', async () => {
    const client = newClient();
    const [dropped, again] = [held(), held()];
    fake.spaceLoads = [dropped.load, again.load];
    const { show, said } = await note(client);
    await vi.waitFor(() => expect(fake.spacesLoaded).toBe(1));
    await show(false);
    await act(async () => dropped.fail());
    await vi.waitFor(() => expect(said()).toBe('offline, error, none'));
    expect(fake.agentWork).toBe(0);

    await show(true);
    await vi.waitFor(() => expect(fake.spacesLoaded).toBe(2));
    expect(fake.agentWork).toBe(0);
    await act(async () => again.answer());
    await vi.waitFor(() => expect(fake.agentWork).toBe(1));
  });

  it('names the assistants left unfinished, taken back first, though it then failed (#1419)', async () => {
    fake.unfinished = ['Helper'];
    fake.agentWorkFails = 5;
    const client = newClient();
    const { said } = await note(client);
    await vi.waitFor(() => expect(said()).toBe('online, success, failed'));
    // Before anything is sealed to the person's agents.
    expect(fake.workedBefore).toBe(0);
    expect(client.getQueryData([PLAIN, 'agent-work'])).toMatchObject({ unfinished: ['Helper'] });
  });

  it('says on screen which assistants weren’t finished', async () => {
    fake.unfinished = ['Helper', 'Scribe'];
    const session = {
      identity: { public: { id: 'me', keyVersion: 1 } },
    } as unknown as ClientContext;
    vaultStore.unlock(session, {} as UnlockedVault);
    const router = createRouter({
      routeTree: createRootRoute({ component: PendingOwnerWork }),
      history: createMemoryHistory(),
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    unmounts.push(() => {
      act(() => root.unmount());
      container.remove();
    });
    await act(async () =>
      root.render(
        <QueryClientProvider client={newClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      ),
    );
    for (const name of fake.unfinished)
      await vi.waitFor(() =>
        expect(container.textContent).toContain(
          `“${name}” wasn’t finished being added, so it was removed. You can add it again.`,
        ),
      );
  });
});
