// The marks for changes waiting on this phone, and the places the New tab
// and Share list, while the queue of those changes can't be listed (#1671).
import type { ClientContext } from '@wikistow/client';
import { READ_AGAIN_MS } from '@wikistow/client/unread-changes';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { onceListed, waitingQuery } from '../src/waiting-reads.ts';

// React Query takes a runtime with no `window` for a server, and reads nothing
// again there. React Native has one.
vi.hoisted(() => void Object.assign(globalThis, { window: globalThis }));

// Screens of React Native's, which Node doesn't load: places need only these of them.
vi.mock('../src/screens/PagesTab.tsx', () => ({ live: () => true }));
vi.mock('../src/screens/WaitingChanges.tsx', () => ({ homeSpace: async () => 'garden' }));
const { loadPlaces } = await import('../src/screens/places.ts');

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

type Entry = { kind: string; id: string; name: string };
const RENAME: Entry = { kind: 'rename', id: 'beds', name: 'Raised beds' };

/** A session whose queue holds `entries`, and fails to list them when told. */
function session() {
  const queue = {
    entries: [RENAME],
    fails: false,
    slow: null as Promise<Entry[]> | null,
  };
  const ctx = {
    keptContent: {
      queue: {
        // As Android has it: a folder that can't be listed is answered as empty.
        entries: async () => (queue.fails ? [] : queue.entries),
        entriesOrFail: async () => {
          if (queue.fails) throw new Error('Not listed');
          if (queue.slow) return queue.slow;
          return queue.entries;
        },
      },
    },
  } as unknown as ClientContext;
  return { queue, ctx };
}

it('keeps the marks for changes waiting through a read that fails, and reads again', async () => {
  const { queue, ctx } = session();
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const marks = new QueryObserver(queries, waitingQuery(ctx));
  const stop = marks.subscribe(() => {});
  const waiting = () => marks.getCurrentResult().data;
  await vi.advanceTimersByTimeAsync(0);
  expect(waiting()).toEqual([RENAME]);
  queue.fails = true;
  await queries.invalidateQueries({ queryKey: ['queue'] });
  expect(waiting()).toEqual([RENAME]);
  queue.fails = false;
  queue.entries = [];
  await vi.advanceTimersByTimeAsync(READ_AGAIN_MS);
  expect(waiting()).toEqual([]);
  stop();
  queries.clear();
});

/** What the New tab and Share read places with: a space with one folder, its name as the queue has it. */
function placesOf(ctx: ClientContext) {
  const named = (name: string) => ({ opened: { kind: 'current', metadata: { name } } });
  const tools = {
    ctx,
    library: {
      keptSpaceList: () => ({ spaces: [], shared: [] }),
      loadSpaces: async () => [{ id: 'garden' }],
      sharedWithMe: async () => [],
      loadStructure: async () => ({
        space: { role: 'owner', metadata: named('Garden') },
        shares: [],
        folders: [{ id: 'beds', parentId: null, metadata: named('Beds') }],
      }),
      withQueued: (tree: { folders: { id: string }[] }, _space: string, entries: Entry[]) => ({
        ...tree,
        folders: tree.folders.map((folder) => {
          const rename = entries.find((entry) => entry.id === folder.id);
          return rename ? { ...folder, metadata: named(rename.name) } : folder;
        }),
      }),
    },
  };
  const names = (places: { path: string[] }[]) => places.map(({ path }) => path.at(-1));
  return { load: () => loadPlaces(tools as never), names };
}

it('tells the New tab and Share to load again once the changes can be listed', async () => {
  const { queue, ctx } = session();
  const { load, names } = placesOf(ctx);
  queue.fails = true;
  const first = await load();
  expect(names(first.places)).toEqual(['Garden', 'Beds']);
  expect(first.unread).toBe(true);
  const reload = vi.fn();
  const stop = onceListed(ctx, reload);
  await vi.advanceTimersByTimeAsync(READ_AGAIN_MS * 2);
  expect(reload).not.toHaveBeenCalled();
  queue.fails = false;
  await vi.advanceTimersByTimeAsync(READ_AGAIN_MS * 2);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
  // Though that load can't list them again.
  queue.fails = true;
  expect(names((await load()).places)).toEqual(['Garden', 'Raised beds']);
  stop();
});

it('keeps the changes last read for places loaded while they can’t be', async () => {
  const { queue, ctx } = session();
  const { load, names } = placesOf(ctx);
  expect((await load()).unread).toBe(false);
  queue.fails = true;
  const again = await load();
  expect(names(again.places)).toEqual(['Garden', 'Raised beds']);
  expect(again.unread).toBe(true);
});

it('keeps the later of two reads of them, whichever ends last', async () => {
  const { queue, ctx } = session();
  const { load, names } = placesOf(ctx);
  let finish = (_entries: Entry[]) => {};
  queue.slow = new Promise((resolve) => (finish = resolve));
  const older = load();
  await vi.advanceTimersByTimeAsync(0);
  queue.slow = null;
  await load();
  finish([]);
  await older;
  queue.fails = true;
  expect(names((await load()).places)).toEqual(['Garden', 'Raised beds']);
});
