import type {
  copyOperations,
  ClientContext,
  PageId,
  PositionWrite,
  SpaceId,
  UnlockedVault,
} from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { queueQuery } from '../src/data/offline-changes.ts';
import { spacesQuery, treeQuery } from '../src/data/queries.ts';
import { ConfirmCopy, type Chosen } from '../src/page/confirm-copy.tsx';
import { useQuietMove, type Drop } from '../src/page/quiet-moves.tsx';
import { UndoNotice } from '../src/page/undo-notice.tsx';
import { vaultStore } from '../src/vault/store.ts';
import { pollActing } from './acting.ts';

// Putting a copy just made in its place reads the tree with it in. Whatever
// becomes of that, a copy that was made is never said to have failed (#1606).

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const GARDEN = 'garden-space' as SpaceId;
const BEANS = 'bean-plan-page' as PageId;
const PEAS = 'pea-plan-page' as PageId;
const COPY = 'bean-plan-copy' as PageId;

const fake = vi.hoisted(() => ({
  /** The copy on its way, answered when the test says. */
  copy: { land: () => {}, fail: (_error: unknown) => {} },
  /** Whether the copy is made, so a load of the tree begun since lists it. */
  made: false,
  /** Whether loads give a tree kept for offline, from before the copy. */
  kept: false,
  /** Orders waiting on this device, by the places they give. */
  queued: [] as PositionWrite[][],
  /** Each load of the tree, answered when the test says. */
  loads: [] as (() => void)[],
  /** Each page deleted, as Undo does, with what was written by then. */
  deleted: [] as string[],
  writtenBefore: [] as PositionWrite[],
  /** The place the server gives the copy, as in a folder with an order of its own. */
  given: null as string | null,
  /** Each write of an order: the places it gives. */
  written: [] as PositionWrite[][],
  /** The place of each page, by the writes the server took. */
  taken: {} as Record<string, string | null>,
  /** The keys of the requests taken, with what each held. */
  keys: new Map<string, string>(),
  /** Whether the answers to writes of the others' places are lost, though taken. */
  answerLost: false,
  /** What writing the copy's own place fails with, if it does. */
  refusal: null as unknown,
  /** What writing the others' places alone fails with, if it does. */
  othersRefusal: null as unknown,
  /** More pages in the space, for a folder that takes several requests. */
  others: [] as PageId[],
  /** A page someone moved to another folder since. */
  moved: null as string | null,
}));
const listed = (id: PageId) => ({
  id,
  parentId: fake.moved === id ? 'shed-folder' : null,
  position: id === COPY ? fake.given : null,
  title: null,
});
const tree = (...pages: PageId[]) =>
  ({ space: { role: 'owner' }, shares: [], folders: [], pages: pages.map(listed) }) as never;
vi.mock('@wikistow/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wikistow/client')>();
  return {
    ...actual,
    copyOperations: {
      ...actual.copyOperations,
      previewCopy: async () => ({
        kind: 'copy',
        copyId: 'copy-1',
        source: { spaceId: GARDEN, nodeId: BEANS, kind: 'page', permissionVersion: 1 },
        destination: { spaceId: GARDEN, parentId: null, permissionVersion: 1, region: 'space' },
        bringsPublished: true,
        nodes: [],
        audience: null,
        losses: [],
        gains: [],
        unpublished: [],
        links: [],
        inbound: [],
        ends: null,
        keptLinks: [],
      }),
      makeCopy: () =>
        new Promise<copyOperations.MadeCopy>((made, fail) => {
          fake.copy = {
            land: () => {
              fake.made = true;
              made({ spaceId: GARDEN, nodeId: COPY, copies: new Map() });
            },
            fail,
          };
        }),
    },
    spaceOperations: {
      ...actual.spaceOperations,
      // The space as the server lists it, whatever is kept or waiting here.
      loadStructure: async () => ({
        folders: [],
        pages: [BEANS, PEAS, ...fake.others].map(listed),
      }),
      loadTree: () => {
        const listing =
          fake.made && !fake.kept
            ? tree(BEANS, PEAS, ...fake.others, COPY)
            : tree(BEANS, PEAS, ...fake.others);
        return new Promise((done) => void fake.loads.push(() => done(listing)));
      },
    },
    orderOperations: {
      ...actual.orderOperations,
      arrange: async (
        _ctx: unknown,
        {
          positions,
          idempotencyKey,
        }: { positions: readonly PositionWrite[]; idempotencyKey?: string },
      ) => {
        fake.written.push([...positions]);
        const own = positions.some((p) => p.nodeId === COPY);
        if (own && fake.refusal) throw fake.refusal;
        if (!own && fake.othersRefusal) throw fake.othersRefusal;
        // As the server: none of them, where one is somewhere else now.
        if (positions.some((p) => p.nodeId === fake.moved)) {
          throw new ApiError(409, 'stale-head', 'It moved');
        }
        // As the server: a request sent again with its key isn't done again,
        // and a key is for one request.
        const request = JSON.stringify(positions);
        const before = idempotencyKey === undefined ? undefined : fake.keys.get(idempotencyKey);
        if (before !== undefined && before !== request) {
          throw new ApiError(409, 'duplicate', 'Another request had this key');
        }
        if (before === undefined) {
          for (const { nodeId, position } of positions) fake.taken[nodeId] = position;
        }
        if (idempotencyKey !== undefined) fake.keys.set(idempotencyKey, request);
        if (!own && fake.answerLost) throw new ApiError(0, 'network', 'No answer');
      },
    },
  };
});

vi.mock(import('../src/data/offline-changes.ts'), async (actual) => ({
  ...(await actual()),
  pageWriter: (() => ({
    order: async ({ positions }: { positions: PositionWrite[] }) =>
      void fake.queued.push(positions),
    deleteNode: async ({ nodeId }: { nodeId: string }) => {
      // As the server: what is in the trash isn't there to delete.
      if (fake.deleted.includes(nodeId)) throw new ApiError(404, 'not-found', 'Not found');
      fake.deleted.push(nodeId);
      fake.writtenBefore = fake.written.flat();
    },
  })) as never,
}));
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => async () => {},
}));

const ctx = {
  api: {
    call: async () => {
      throw new ApiError(0, 'network', 'No answer');
    },
  },
} as unknown as ClientContext;
vaultStore.unlock(ctx, {} as UnlockedVault);

let queryClient: QueryClient;
let drop: (what: Drop) => void = () => {};
function Sidebar() {
  useQuery(treeQuery(ctx, GARDEN));
  drop = useQuietMove();
  return <UndoNotice ctx={ctx} />;
}

let cleanup = () => {};
beforeEach(() => {
  Object.assign(fake, {
    loads: [],
    made: false,
    kept: false,
    queued: [],
    deleted: [],
    writtenBefore: [],
    given: null,
    written: [],
    refusal: null,
    taken: {},
    keys: new Map(),
    answerLost: false,
    othersRefusal: null,
    others: [],
    moved: null,
  });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(spacesQuery(ctx).queryKey, []);
  queryClient.setQueryData(treeQuery(ctx, GARDEN).queryKey, tree(BEANS, PEAS));
});
async function mount(children: ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
    queryClient.clear();
  };
  await act(async () =>
    root.render(<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>),
  );
}
const top = { spaceId: GARDEN, spaceName: 'Garden', place: { parentId: null, path: [] } } as Chosen;
/** Start a copy with `start`, up to where the server would make it. */
async function making(start: () => void) {
  const last = fake.copy;
  await act(async () => start());
  await pollActing(() => fake.copy !== last).toBe(true);
}
/** Drop a copy of Bean plan just before Pea plan. */
async function dropped() {
  await mount(<Sidebar />);
  await pollActing(() => fake.loads.length).toBe(1);
  await loadsAnswer();
  await making(() =>
    drop({
      spaceId: GARDEN,
      moving: { id: BEANS, kind: 'page', name: 'Bean plan', action: 'copy' },
      action: 'copy',
      to: top,
      before: PEAS,
    }),
  );
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The last place written for each page. */
const places = () =>
  Object.fromEntries(fake.written.flat().map(({ nodeId, position }) => [nodeId, position]));
/** The pages given places, in their order. */
const order = () =>
  Object.entries(places())
    .sort(([, a], [, b]) => (String(a) < String(b) ? -1 : 1))
    .map(([id]) => id);
const said = () => document.querySelector('[role=status], [role=alert]')?.textContent ?? '';
const failure = () => document.querySelector('[role=alert]')?.textContent;
const loadsAnswer = () => act(async () => fake.loads.splice(0).forEach((answer) => answer()));
const undo = () =>
  act(async () =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Undo')?.click(),
  );
/** The copy's place, by what was written before it was deleted. */
const placeInTrash = () => fake.writtenBefore.findLast((p) => p.nodeId === COPY)?.position;
/** Load the tree again, as for a change queued. */
const loadAgain = () =>
  void queryClient.invalidateQueries({ queryKey: treeQuery(ctx, GARDEN).queryKey });
/** Answer each load of the tree until the notice says what became of the copy. */
const settle = () =>
  expect
    .poll(async () => {
      await loadsAnswer();
      return said().includes('Copying');
    })
    .toBe(false);

it('puts a copy where it was dropped when the tree’s load starts over meanwhile', async () => {
  await dropped();
  const reads = vi.spyOn(queryClient, 'fetchQuery');
  await act(async () => loadAgain());
  await pollActing(() => fake.loads.length).toBe(1);
  // The copy is made, and reading the tree for its place joins that load,
  await act(async () => fake.copy.land());
  await pollActing(() => reads.mock.calls.length).toBe(1);
  expect(fake.loads).toHaveLength(1);
  // which another change starts over.
  await act(async () => loadAgain());
  await settle();

  expect(failure()).toBeUndefined();
  expect(said()).toContain('Copied “Bean plan”');
  expect(said()).toContain('Undo');
  expect(order()).toEqual([BEANS, COPY, PEAS]);
});

it('says a copy was made though its place was refused, and puts the others back', async () => {
  fake.refusal = new ApiError(403, 'forbidden', 'No');
  await dropped();
  await act(async () => fake.copy.land());
  await settle();

  expect(failure()).toBeUndefined();
  expect(said()).toContain('Copied “Bean plan”');
  expect(said()).toContain('Undo');
  expect(places()).toEqual({ [BEANS]: null, [PEAS]: null, [COPY]: expect.any(String) });
  expect(fake.written.at(-1)?.map((p) => p.nodeId)).toEqual([BEANS, PEAS]);
});

it('leaves the others in place for a copy that may be on its line, until Undo', async () => {
  fake.refusal = new ApiError(0, 'network', 'No answer');
  await dropped();
  await act(async () => fake.copy.land());
  await settle();

  expect(failure()).toBeUndefined();
  expect(said()).toContain('Copied “Bean plan”');
  expect(order()).toEqual([BEANS, COPY, PEAS]);

  fake.refusal = null;
  await undo();
  // Which loads the tree again first.
  await expect
    .poll(async () => {
      await loadsAnswer();
      return places();
    })
    .toMatchObject({ [BEANS]: null, [PEAS]: null });
  expect(fake.deleted).toEqual([COPY]);
});

/** Drop the copy where it goes, then Undo until it is deleted. */
async function undone() {
  await dropped();
  await act(async () => fake.copy.land());
  await settle();
  expect(order()).toEqual([BEANS, COPY, PEAS]);
  await undo();
}

it('takes the copy’s place off before Undo trashes it, where the drop gave the folder its order', async () => {
  await undone();
  await pollActing(() => fake.deleted).toEqual([COPY]);
  // A place in the trash counts: the folder would keep its order (#1652).
  expect(placeInTrash()).toBeNull();
});

it('takes it off where the tree’s load it joined began before the copy was made', async () => {
  await dropped();
  const reads = vi.spyOn(queryClient, 'fetchQuery');
  await act(async () => loadAgain());
  await pollActing(() => fake.loads.length).toBe(1);
  await act(async () => fake.copy.land());
  await pollActing(() => reads.mock.calls.length).toBe(1);
  await settle();
  expect(order()).toEqual([BEANS, COPY, PEAS]);
  await undo();
  await pollActing(() => fake.deleted).toEqual([COPY]);
  expect(placeInTrash()).toBeNull();
});

it('leaves a copy the tree doesn’t list where the server put it', async () => {
  await dropped();
  fake.kept = true;
  await act(async () => fake.copy.land());
  await settle();
  expect(said()).toContain('Copied “Bean plan”');
  expect(fake.written).toEqual([]);
});

it('takes it off on the server, though the folder had an order waiting here at the drop', async () => {
  queryClient.setQueryData(queueQuery(ctx).queryKey, [
    { kind: 'order', id: GARDEN, spaceId: GARDEN, failure: null } as never,
  ]);
  await dropped();
  await act(async () => fake.copy.land());
  await settle();
  // Its place waits here, and may be sent by the time Undo is pressed.
  expect(fake.queued.flat().map((p) => p.nodeId)).toContain(COPY);
  expect(fake.written).toEqual([]);
  await undo();
  await pollActing(() => fake.deleted).toEqual([COPY]);
  expect(placeInTrash()).toBeNull();
});

it('leaves the copy its place in the trash of a folder that had an order', async () => {
  fake.given = 'a5';
  await undone();
  await pollActing(() => fake.deleted).toEqual([COPY]);
  expect(placeInTrash()).toEqual(expect.any(String));
});

it('undoes nothing while the copy’s place can’t be taken off, and can be pressed again', async () => {
  await dropped();
  await act(async () => fake.copy.land());
  await settle();
  fake.refusal = new ApiError(0, 'network', 'No answer');
  await undo();
  await pollActing(failure).toBeDefined();
  expect(fake.deleted).toEqual([]);
  fake.refusal = null;
  await undo();
  await pollActing(() => fake.deleted).toEqual([COPY]);
  expect(placeInTrash()).toBeNull();
});

it('undoes nothing where the write never left this device', async () => {
  await dropped();
  await act(async () => fake.copy.land());
  await settle();
  fake.refusal = new Error('A change waits that this session can’t take up');
  await undo();
  await pollActing(failure).toBeDefined();
  expect(fake.deleted).toEqual([]);
});

it('undoes a copy moved elsewhere since, whose place is refused', async () => {
  await dropped();
  await act(async () => fake.copy.land());
  await settle();
  fake.refusal = new ApiError(409, 'stale-head', 'It moved');
  await undo();
  await pollActing(() => fake.deleted).toEqual([COPY]);
});

/** Load what Undo reads until `done`. */
const loadedUntil = (done: () => boolean) =>
  expect
    .poll(async () => {
      await loadsAnswer();
      return done();
    })
    .toBe(true);

it('goes on with putting the others back when Undo is pressed again after that failed (#1675)', async () => {
  await dropped();
  await act(async () => fake.copy.land());
  await settle();
  fake.othersRefusal = new ApiError(429, 'rate-limited', 'Too many requests');
  await undo();
  await loadedUntil(() => failure() !== undefined);
  expect(fake.deleted).toEqual([COPY]);
  fake.othersRefusal = null;
  await undo();
  await loadedUntil(() => fake.taken[BEANS] === null);
  expect(fake.taken).toEqual({ [BEANS]: null, [PEAS]: null, [COPY]: null });
  expect(failure()).toBeUndefined();
  expect(fake.deleted).toEqual([COPY]);
});

it('writes over nothing placed since where the answer was lost (#1675)', async () => {
  await dropped();
  await act(async () => fake.copy.land());
  await settle();
  fake.answerLost = true;
  await undo();
  await loadedUntil(() => failure() !== undefined);
  expect(fake.taken[BEANS]).toBeNull();
  // Someone puts it in a place of its own meanwhile.
  fake.taken[BEANS] = 'theirs';
  fake.answerLost = false;
  const sent = fake.written.length;
  await undo();
  await loadedUntil(() => fake.written.length > sent && failure() === undefined);
  expect(fake.taken[BEANS]).toBe('theirs');
});

it('puts back the others though one of them moved elsewhere since (#1675)', async () => {
  await dropped();
  await act(async () => fake.copy.land());
  await settle();
  fake.moved = PEAS;
  await undo();
  await loadedUntil(() => fake.taken[BEANS] === null);
  expect(fake.taken[PEAS]).toEqual(expect.any(String));
  expect(failure()).toBeUndefined();
});

it('puts back only what is left where it failed partway, over nothing placed since (#1675)', async () => {
  // More neighbours than one request takes, a thousand.
  const many = Array.from(
    { length: 1_001 },
    (_, n) => `page-${String(n).padStart(4, '0')}` as PageId,
  );
  fake.others = many;
  await dropped();
  await act(async () => fake.copy.land());
  await settle();
  const [first, last] = [many[0]!, fake.written[1]!.find((p) => many.includes(p.nodeId as never))!];
  fake.moved = last.nodeId;
  fake.written = [];
  await undo();
  await loadedUntil(() => fake.taken[COPY] === null && fake.written.length >= 4);
  // The copy's own, then each request, and the second again without what moved.
  const sent = fake.written.map((writes) => writes.map((p) => p.nodeId));
  expect(sent.filter((ids) => ids.includes(first))).toHaveLength(1);
  expect(sent.at(-1)).not.toContain(last.nodeId);
  // Every neighbour given a place has none again, but the one that moved.
  const placed = Object.entries(fake.taken).filter(([, position]) => position !== null);
  expect(placed.map(([id]) => id)).toEqual([last.nodeId]);
  expect(failure()).toBeUndefined();
});

it('says a copy that wasn’t made failed', async () => {
  await dropped();
  await act(async () => fake.copy.fail(new ApiError(400, 'missing-blob', 'Missing')));
  await pollActing(failure).toContain('nothing was copied');
  expect(fake.written).toEqual([]);
});

it('finishes copying a whole space when the tree’s load starts over meanwhile', async () => {
  const onDone = vi.fn();
  await mount(
    <ConfirmCopy
      sourceSpaceId={'shed-space' as SpaceId}
      node={null}
      copy
      chosen={top}
      onDone={onDone}
    />,
  );
  const copy = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Copy');
  await pollActing(() => copy()?.disabled).toBe(false);
  await making(() => copy()?.click());
  // The dialog shows both trees, so theirs load; the new one is read once more for its order.
  const reads = vi.spyOn(queryClient, 'fetchQuery');
  await act(async () => fake.copy.land());
  await pollActing(() => reads.mock.calls.length).toBe(1);
  await act(async () => loadAgain());
  await expect
    .poll(async () => {
      await loadsAnswer();
      return onDone.mock.calls.length > 0 || failure() !== undefined;
    })
    .toBe(true);
  expect(failure()).toBeUndefined();
});
