// What a device keeps and can never read again, as on a damaged disk, after
// the person replaced their keys (#1613): counted over the unlocks, then
// given up and told, and never while it may only be held for a moment.
import { describe, expect, it } from 'vite-plus/test';
import {
  FolderId,
  generateIdentity,
  IdentityId,
  InstallationId,
  keptOperations,
  keptSealer,
  memoryKeptStore,
  newFolderMetadata,
  newId,
  newPayload,
  PageId,
  queueOperations,
  RevisionId,
  SpaceId,
  stoppedWhy,
  utf8,
  type KeptStore,
  type PrivateIdentity,
} from '../src/index.ts';
import { MetadataRevisionId } from '@wikistow/contracts';

const installationId = newId(InstallationId);
const HOUR = 60 * 60 * 1000;
const START = Date.parse('2026-12-25T08:00:00.000Z');
/** Three unlocks over a day: the last goes on without what couldn't be read at any. */
const UNLOCKS = [0, 1, 24];

const sealerOf = (identity: PrivateIdentity) => keptSealer({ identity, installationId });
const open = (store: KeptStore, identity: PrivateIdentity) =>
  keptOperations.KeptContent.open(store, { identity, installationId });

/** The items a disk can't read: any read of one fails until it is written over, and its removal works. */
function damage(store: KeptStore) {
  const bad = new Set<string>();
  for (const items of [store.items, store.queue]) {
    const read = items.read.bind(items);
    items.read = async (name) => {
      if (bad.has(name)) throw new Error('Input/output error');
      return read(name);
    };
    const write = items.write.bind(items);
    items.write = async (name, sealed) => {
      await write(name, sealed);
      bad.delete(name);
    };
  }
  return bad;
}

/**
 * A device under the first key, with a space kept, a folder and a page in it,
 * and the keys replaced since. `kept` false: with no page kept, as a desktop
 * app without a keyring starts.
 */
async function device({ kept = true }: { kept?: boolean } = {}) {
  const first = generateIdentity({ kind: 'human', id: newId(IdentityId) });
  const next = (keyVersion: number) =>
    generateIdentity({ kind: 'human', id: first.public.id, keyVersion });
  const second = next(2);
  const store = memoryKeptStore();
  const bad = damage(store);
  const content = await open(store, first);
  const spaceId = newId(SpaceId);
  const folderId = newId(FolderId);
  const page = { spaceId, pageId: newId(PageId) };
  if (kept) {
    await content.keepSpace(spaceId, {
      listedAt: '2026-12-25T07:00:00.000Z',
      tree: {
        space: null,
        shares: [],
        folders: [
          {
            id: folderId,
            parentId: null,
            permissionVersion: 1,
            position: null,
            metadata: {
              head: newId(MetadataRevisionId),
              opened: { kind: 'current', metadata: newFolderMetadata('Trips') },
              region: { kind: 'owner' },
            },
          },
        ],
        pages: [
          {
            id: page.pageId,
            parentId: folderId,
            permissionVersion: 1,
            draftHead: newId(RevisionId),
            publishedHead: null,
            draftChanges: true,
            position: null,
          },
        ],
        agentActivity: null,
      },
      pages: new Map(),
    });
  }
  const { queue } = content;
  /** The name `make` keeps its change under. */
  const nameOf = async (make: () => Promise<unknown>) => {
    const before = new Set((await store.queue.list()).map((item) => item.name));
    await make();
    const [added] = (await store.queue.list()).filter(
      (item) => item.name.startsWith('e') && !before.has(item.name),
    );
    return added!.name;
  };
  const who = { identity: second, installationId, retired: [first] };
  /** An unlock `hours` after the first: whether the session keeps things here then. */
  const unlock = (hours: number, as = who, on = store) =>
    keptOperations.sealKeptAgain(on, { ...as, now: START + hours * HOUR }).then(
      () => true,
      () => false,
    );
  const unlocks = async (hours: readonly number[]) => {
    const went: boolean[] = [];
    for (const each of hours) went.push(await unlock(each));
    return went;
  };
  const now = async (identity = second) => {
    const { queue } = await open(store, identity);
    const entries = await queue.entries();
    return {
      entries,
      lost: (await queue.lostItems()).map((lost) => lost.what),
      of: (kind: string, id?: string) =>
        entries.find((entry) => entry.kind === kind && (!id || entry.id === id)),
    };
  };
  return {
    first,
    second,
    next,
    store,
    bad,
    content,
    queue,
    spaceId,
    folderId,
    page,
    nameOf,
    unlock,
    unlocks,
    now,
    who,
  };
}
type Device = Awaited<ReturnType<typeof device>>;

const typed = ({ queue, page }: Device, title = 'Mine') =>
  queue.saveDraft({
    page,
    basedOn: newId(RevisionId),
    region: { kind: 'owner' },
    payload: newPayload({ title, markdown: 'Typed offline' }),
    seen: null,
  });
const deleted = ({ queue, spaceId }: Device, id: FolderId, name = 'Trips') =>
  queue.delete({ spaceId, id, node: 'folder', name });
const moved = ({ queue, spaceId, page }: Device, id = page.pageId, name = 'Lisbon') =>
  queue.move({ spaceId, id, node: 'page', name, parentId: null });

describe('a change that can never be read, with others to move', () => {
  it('goes on without a move, and stops the delete of the folder it was out of', async () => {
    const d = await device();
    await d.queue.newFolder({
      spaceId: d.spaceId,
      parentId: null,
      metadata: newFolderMetadata('A'),
    });
    d.bad.add(await d.nameOf(() => moved(d)));
    await deleted(d, d.folderId);
    expect(await d.unlocks(UNLOCKS)).toEqual([false, false, true]);
    const { entries, lost, of } = await d.now();
    expect(entries.map((entry) => entry.kind)).toEqual(['folder', 'delete']);
    expect(stoppedWhy(of('delete')!)).toBe('mayHoldLost');
    // The device keeps the page's place, but no version of it, so no title.
    expect(lost).toEqual([{ kind: 'change', change: { kind: 'move', name: null } }]);
    expect((await d.store.queue.list()).some((item) => d.bad.has(item.name))).toBe(false);
  });

  it('stops only the deletes in the space of a move it can tell', async () => {
    const d = await device();
    const elsewhere = { ...d, spaceId: newId(SpaceId) };
    const [here, there] = [newId(FolderId), newId(FolderId)];
    d.bad.add(await d.nameOf(() => moved(d)));
    await deleted(d, here);
    await deleted(elsewhere, there);
    await d.unlocks(UNLOCKS);
    const { of } = await d.now();
    expect(stoppedWhy(of('delete', here)!)).toBe('mayHoldLost');
    expect(of('delete', there)).toMatchObject({ failure: null });
  });

  it('stops every folder’s delete for a change nothing here can tell', async () => {
    const d = await device();
    const elsewhere = { ...d, spaceId: newId(SpaceId) };
    const [here, there] = [newId(FolderId), newId(FolderId)];
    d.bad.add(await d.nameOf(() => typed({ ...d, page: { ...d.page, pageId: newId(PageId) } })));
    await deleted(d, here);
    await deleted(elsewhere, there);
    await d.unlocks(UNLOCKS);
    const { of, lost } = await d.now();
    expect(stoppedWhy(of('delete', here)!)).toBe('mayHoldLost');
    expect(stoppedWhy(of('delete', there)!)).toBe('mayHoldLost');
    expect(lost).toEqual([{ kind: 'change', change: null }]);
  });

  it('names one told by another change to its page, and leaves deletes to go where it was no move', async () => {
    const d = await device();
    const name = await d.nameOf(() => typed(d));
    await moved(d);
    await deleted(d, newId(FolderId));
    d.bad.add(name);
    await d.unlocks(UNLOCKS);
    const { of, lost } = await d.now();
    expect(lost).toEqual([{ kind: 'change', change: { kind: 'page', name: 'Lisbon' } }]);
    expect(of('delete')).toMatchObject({ failure: null });
    expect(of('move')).toMatchObject({ failure: null });
  });

  it('stops a delete of the same folder that stays under the earlier key too', async () => {
    const d = await device();
    const name = await d.nameOf(() => moved(d));
    await deleted(d, d.folderId);
    // Another, made under the new key, as by a tab open beside an older one.
    const [, own] = await d.queue.entries();
    const to = sealerOf(d.second);
    const there = `e${to.name(`queued delete ${d.folderId}`)}`;
    const other = utf8(JSON.stringify({ ...own!, at: own!.at + 1 }));
    await d.store.queue.write(there, to.seal(there, other));
    d.bad.add(name);
    expect(await d.unlocks(UNLOCKS)).toEqual([false, false, true]);
    const stopped = async () => stoppedWhy((await d.now()).of('delete')!);
    expect(await stopped()).toBe('mayHoldLost');
    const after = await open(d.store, d.second);
    await after.queue.discard({ kind: 'delete', id: d.folderId });
    expect(await d.unlock(30)).toBe(true);
    expect(await stopped()).toBe('mayHoldLost');
  });

  it('counts where no page is kept, beside the queue', async () => {
    const d = await device({ kept: false });
    d.bad.add(await d.nameOf(() => moved(d)));
    await deleted(d, d.folderId);
    for (const hours of [0, 1]) {
      expect(await d.unlock(hours)).toBe(false);
      // As such an app starts again: what it kept of the pages was in memory.
      await d.store.items.remove((await d.store.items.list()).map((item) => item.name));
    }
    expect(await d.unlock(24)).toBe(true);
    expect(stoppedWhy((await d.now()).of('delete')!)).toBe('mayHoldLost');
  });

  it('waits for one held for a moment, however often it was before', async () => {
    const d = await device();
    const name = await d.nameOf(() => moved(d));
    await deleted(d, d.folderId);
    d.bad.add(name);
    expect(await d.unlocks([0, 1, 23])).toEqual([false, false, false]);
    d.bad.clear();
    // Read, but there is no room to move it.
    const write = d.store.queue.write;
    d.store.queue.write = async () => Promise.reject(new Error('No room'));
    expect(await d.unlock(24)).toBe(false);
    d.store.queue.write = write;
    d.bad.add(name);
    expect(await d.unlocks([25, 26, 48])).toEqual([false, false, false]);
    d.bad.clear();
    expect(await d.unlock(50)).toBe(true);
    const { of, lost } = await d.now();
    expect(of('move')).toMatchObject({ failure: null });
    expect(of('delete')).toMatchObject({ failure: null });
    expect(lost).toEqual([]);
  });
});

describe('a session that opens all the same', () => {
  it('leaves no count of a change it read meanwhile', async () => {
    const d = await device();
    await typed(d);
    expect(await d.unlock(0)).toBe(true);
    const [entry] = (await d.store.queue.list()).filter((item) => item.name.startsWith('e'));
    let head = (await d.now()).entries[0]!;
    for (const hours of [1, 11, 25, 60, 90]) {
      // Held for a moment as each session opens, with nothing left to move.
      d.bad.add(entry!.name);
      expect(await d.unlock(hours)).toBe(true);
      d.bad.clear();
      const { queue } = await open(d.store, d.second);
      if (head.kind !== 'page') throw new Error('Not the page’s change');
      await queue.saveDraft({
        page: d.page,
        basedOn: head.basedOn!,
        region: { kind: 'owner' },
        payload: newPayload({ title: `Edit ${hours}`, markdown: 'More' }),
        seen: head.version,
      });
      head = (await d.now()).entries[0]!;
      expect(head).toMatchObject({ payload: { title: `Edit ${hours}` } });
    }
    expect((await d.now()).lost).toEqual([]);
  });
});

describe('a session offline, or in another tab, between two unlocks', () => {
  for (const how of ['opens', 'lists the changes'] as const) {
    it(`ends the count as it ${how}`, async () => {
      const d = await device({ kept: false });
      await typed(d);
      expect(await d.unlock(0)).toBe(true);
      const [entry] = (await d.store.queue.list()).filter((item) => item.name.startsWith('e'));
      const tab = await open(d.store, d.second);
      // A tab still under the earlier key queues one more.
      await moved(d, newId(PageId), 'Porto');
      for (const hours of [1, 12, 26, 40]) {
        d.bad.add(entry!.name);
        expect(await d.unlock(hours)).toBe(false);
        d.bad.clear();
        if (how === 'opens') await open(d.store, d.second);
        else await tab.queue.entriesOrFail();
      }
      expect(await d.unlock(41)).toBe(true);
      const { of, lost } = await d.now();
      expect(of('page')).toMatchObject({ payload: { title: 'Mine' } });
      expect(lost).toEqual([]);
    });
  }
});

it('ends the count for a tab still under the earlier key that lists the changes', async () => {
  const d = await device();
  await typed(d);
  await moved(d);
  const [entry] = (await d.store.queue.list()).filter((item) => item.name.startsWith('e'));
  for (const hours of [0, 12, 25]) {
    d.bad.add(entry!.name);
    expect(await d.unlock(hours)).toBe(false);
    d.bad.clear();
    expect(await d.queue.entriesOrFail()).toHaveLength(2);
  }
  expect(await d.unlock(26)).toBe(true);
  expect((await d.now()).lost).toEqual([]);
});

describe('the time what can’t be read is counted by', () => {
  it('counts on where two tabs asked the server in the other order', async () => {
    const d = await device();
    d.bad.add(await d.nameOf(() => moved(d)));
    await typed(d);
    const crossed = 20 / HOUR;
    for (const hours of [0, 1]) {
      expect(await d.unlocks([hours + crossed, hours])).toEqual([false, false]);
    }
    expect(await d.unlock(24 + crossed)).toBe(true);
  });

  it('gives nothing up where the server doesn’t say its time, and counts on once it does', async () => {
    const d = await device();
    d.bad.add(await d.nameOf(() => moved(d)));
    await deleted(d, d.folderId);
    const untold = () =>
      keptOperations.sealKeptAgain(d.store, { ...d.who, now: null }).then(
        () => true,
        () => false,
      );
    for (let n = 0; n < 5; n += 1) expect(await untold()).toBe(false);
    expect(await d.unlocks([0, 1])).toEqual([false, false]);
    expect(await untold()).toBe(false);
    expect(await d.unlock(24)).toBe(true);
  });
});

describe('what goes with a change', () => {
  it('loses no file a run cut short had copied already', async () => {
    const d = await device();
    const file = await d.queue.attach(d.page, {
      name: 'map.png',
      mediaType: 'image/png',
      bytes: utf8('A map'),
    });
    const [blob] = (await d.store.queue.list()).filter((item) => item.name.startsWith('b'));
    await d.queue.saveDraft({
      page: d.page,
      basedOn: newId(RevisionId),
      region: { kind: 'owner' },
      payload: { ...newPayload({ title: 'Mine', markdown: 'Typed' }), attachments: [file] },
      seen: null,
    });
    // Closed as the change itself is to be written, its file copied.
    const write = d.store.queue.write;
    d.store.queue.write = async (name, sealed) =>
      name.startsWith('e') ? Promise.reject(new Error('Closed')) : write(name, sealed);
    expect(await d.unlock(0)).toBe(false);
    d.store.queue.write = write;
    d.bad.add(blob!.name);
    expect(await d.unlock(1)).toBe(true);
    const { queue } = await open(d.store, d.second);
    expect(await queue.blob(file.blobHash)).not.toBeNull();
    expect(await queue.lostItems()).toEqual([]);
  });

  it('knows no region still where the page’s change stays under the earlier key', async () => {
    const d = await device();
    await d.queue.newPage({
      spaceId: d.spaceId,
      parentId: null,
      payload: newPayload({ title: 'New', markdown: 'New words' }),
    });
    const [entry] = await d.queue.entries();
    const from = sealerOf(d.first);
    const name = `r${from.name(`queued made in ${entry!.id}`)}`;
    const made = utf8(JSON.stringify({ at: entry!.at, region: { kind: 'owner' } }));
    await d.store.queue.write(name, from.seal(name, made));
    // Another change of the page waits under the new key: this one stays as it is.
    const to = sealerOf(d.second);
    const there = `e${to.name(`queued ${entry!.id}`)}`;
    const newer = { ...entry!, at: entry!.at + 1 };
    await d.store.queue.write(there, to.seal(there, utf8(JSON.stringify(newer))));
    d.bad.add(name);
    const write = d.store.queue.write;
    // Written over whole, the disk can read it again.
    d.store.queue.write = async (item, sealed) => {
      await write(item, sealed);
      d.bad.delete(item);
    };
    expect(await d.unlocks(UNLOCKS)).toEqual([false, false, true]);
    const kept = from.open(name, (await d.store.queue.read(name))!);
    expect(JSON.parse(new TextDecoder().decode(kept!))).toEqual({ at: entry!.at, region: null });
  });

  it('sends the change without a file that can never be read, and names it', async () => {
    const d = await device();
    const file = await d.queue.attach(d.page, {
      name: 'map.png',
      mediaType: 'image/png',
      bytes: utf8('A map'),
    });
    const [blob] = (await d.store.queue.list()).filter((item) => item.name.startsWith('b'));
    d.bad.add(blob!.name);
    await d.queue.saveDraft({
      page: d.page,
      basedOn: newId(RevisionId),
      region: { kind: 'owner' },
      payload: { ...newPayload({ title: 'Mine', markdown: 'Typed' }), attachments: [file] },
      seen: null,
    });
    expect(await d.unlocks(UNLOCKS)).toEqual([false, false, true]);
    const { of, lost } = await d.now();
    expect(of('page')).toMatchObject({ payload: { title: 'Mine' }, failure: null });
    expect(lost).toEqual([{ kind: 'file', name: 'map.png', page: 'Mine' }]);
  });

  it('knows no region for a page whose note of it can never be read', async () => {
    const d = await device();
    await d.queue.newPage({
      spaceId: d.spaceId,
      parentId: null,
      payload: newPayload({ title: 'New', markdown: 'New words' }),
    });
    const [entry] = await d.queue.entries();
    const nameIn = (identity: PrivateIdentity) =>
      `r${sealerOf(identity).name(`queued made in ${entry!.id}`)}`;
    const name = nameIn(d.first);
    const made = utf8(JSON.stringify({ at: entry!.at, region: { kind: 'owner' } }));
    await d.store.queue.write(name, sealerOf(d.first).seal(name, made));
    d.bad.add(name);
    expect(await d.unlocks(UNLOCKS)).toEqual([false, false, true]);
    const { of, lost } = await d.now();
    expect(of('page')).toMatchObject({ failure: null });
    const kept = sealerOf(d.second).open(
      nameIn(d.second),
      (await d.store.queue.read(nameIn(d.second)))!,
    );
    expect(JSON.parse(new TextDecoder().decode(kept!))).toEqual({ at: entry!.at, region: null });
    // Its files wait, saying so themselves; nothing else is lost.
    expect(lost).toEqual([]);
  });
});

describe('the index of the kept pages under an earlier key', () => {
  const indexOf = (identity: PrivateIdentity) => sealerOf(identity).name('index');

  it('is given up, the pages with it, and the changes go on', async () => {
    const d = await device();
    await typed(d);
    d.bad.add(indexOf(d.first));
    expect(await d.unlocks(UNLOCKS)).toEqual([false, false, true]);
    expect(await keptOperations.keptUnderEarlierKeys(d.store, d.who)).toBe(false);
    expect((await open(d.store, d.second)).spaceIds()).toEqual([]);
    const { of, lost } = await d.now();
    expect(of('page')).toMatchObject({ failure: null });
    expect(lost).toEqual([{ kind: 'pages' }]);
  });

  it('settles its count before the queue is read, whatever comes of that', async () => {
    const d = await device();
    await typed(d);
    d.bad.add(indexOf(d.first));
    expect(await d.unlocks([0, 1])).toEqual([false, false]);
    // Read this time, and the app closes as the queue is looked at.
    d.bad.clear();
    const list = d.store.queue.list;
    d.store.queue.list = async () => Promise.reject(new Error('Closed'));
    expect(await d.unlock(23)).toBe(false);
    d.store.queue.list = list;
    d.bad.add(indexOf(d.first));
    expect(await d.unlock(24)).toBe(false);
    d.bad.clear();
    expect(await d.unlock(25)).toBe(true);
    expect((await open(d.store, d.second)).spaceIds()).toEqual([d.spaceId]);
  });

  it('ends its count at an unlock offline, which may have read it', async () => {
    const d = await device();
    d.bad.add(indexOf(d.first));
    await d.unlocks([0, 1]);
    d.bad.clear();
    expect(await keptOperations.keptUnderEarlierKeys(d.store, d.who)).toBe(true);
    d.bad.add(indexOf(d.first));
    expect(await d.unlocks([24, 25, 48])).toEqual([false, false, true]);
  });

  it('goes on with its count where the keys are wiped as the indexes go', async () => {
    const d = await device();
    const third = d.next(3);
    const later = await open(d.store, d.second);
    await later.keepList({ spaces: [], order: { homeId: null, spaceIds: [] }, shared: [] });
    d.bad.add(indexOf(d.second));
    const who = { identity: third, installationId, retired: [d.first, d.second] };
    for (const hours of [0, 1]) expect(await d.unlock(hours, who)).toBe(false);
    const wiped = [d.first, d.second, third].map((key) => ({
      ...key,
      boxSecretKey: key.boxSecretKey.slice(),
    }));
    const [first, second, now] = wiped as [PrivateIdentity, PrivateIdentity, PrivateIdentity];
    const remove = d.store.items.remove;
    d.store.items.remove = async (names) => {
      await remove(names);
      if (names.includes(indexOf(d.first))) for (const key of wiped) key.boxSecretKey.fill(0);
    };
    const locked = { identity: now, installationId, retired: [first, second] };
    expect(await d.unlock(24, locked)).toBe(false);
    d.store.items.remove = remove;
    expect(await d.unlock(25, who)).toBe(true);
    expect(await keptOperations.keptUnderEarlierKeys(d.store, who)).toBe(false);
  });

  it('never brings back what an older one, left by an earlier run, still names', async () => {
    const d = await device();
    const third = d.next(3);
    const who = { identity: third, installationId, retired: [d.first, d.second] };
    // The first's was left as the pages were sealed under the second, which let go of the space since.
    const later = await open(d.store, d.second);
    await later.keepList({ spaces: [], order: { homeId: null, spaceIds: [] }, shared: [] });
    d.bad.add(indexOf(d.second));
    const removed: string[] = [];
    const remove = d.store.items.remove;
    d.store.items.remove = async (names) => {
      removed.push(...names);
      return remove(names);
    };
    for (const hours of [0, 1]) expect(await d.unlock(hours, who)).toBe(false);
    expect(await d.unlock(24, who)).toBe(true);
    expect((await open(d.store, third)).spaceIds()).toEqual([]);
    const indexes = [indexOf(d.first), indexOf(d.second)];
    expect(removed.filter((name) => indexes.includes(name))).toEqual(indexes);
  });
});

describe('an app closed at any write', () => {
  /** `run`, the store dead from its `step`th write or removal on. How many there were. */
  async function cutShort(store: KeptStore, step: number, run: () => Promise<unknown>) {
    let steps = 0;
    const plain = { items: { ...store.items }, queue: { ...store.queue } };
    for (const kind of ['items', 'queue'] as const) {
      for (const call of ['write', 'remove'] as const) {
        const real = plain[kind][call] as (...args: unknown[]) => Promise<unknown>;
        Object.assign(store[kind], {
          [call]: async (...args: unknown[]) => {
            steps += 1;
            if (steps >= step) throw new Error('Closed');
            return real(...args);
          },
        });
      }
    }
    await run();
    for (const kind of ['items', 'queue'] as const) Object.assign(store[kind], plain[kind]);
    return steps;
  }

  it('never leaves a delete to go with the lost move unread, and ends the same with the next unlocks', async () => {
    for (let step = 1; ; step += 1) {
      const d = await device();
      const lostName = await d.nameOf(() => moved(d));
      await deleted(d, d.folderId);
      await typed(d);
      d.bad.add(lostName);
      await d.unlocks([0, 1]);
      const steps = await cutShort(d.store, step, () => d.unlock(24));
      if (steps < step) {
        expect(step).toBeGreaterThan(6);
        return;
      }
      const cut = await d.now();
      const under = cut.of('delete');
      if (under) expect(stoppedWhy(under), `cut at ${step}`).toBe('mayHoldLost');
      // Told before it goes.
      const there = (await d.store.queue.list()).some((item) => item.name === lostName);
      if (!there) expect(cut.lost, `cut at ${step}`).toHaveLength(1);
      // At the worst it is counted from the start again.
      await d.unlocks([25, 26, 50]);
      const end = await d.now();
      expect(
        end.entries.map((entry) => entry.kind),
        `cut at ${step}`,
      ).toEqual(['delete', 'page']);
      expect(stoppedWhy(end.of('delete')!), `cut at ${step}`).toBe('mayHoldLost');
      expect(end.lost, `cut at ${step}`).toHaveLength(1);
      const left = (await d.store.queue.list()).map((item) => item.name[0]).sort();
      expect(left, `cut at ${step}`).toEqual(['e', 'e', 'x']);
    }
  });
});

describe('what is told as lost', () => {
  for (const lostOne of ['a change', 'the index'] as const) {
    it(`isn’t, once a run after one cut short reads it: ${lostOne}`, async () => {
      const d = await device();
      const name = await d.nameOf(() => moved(d));
      const [bad, items] =
        lostOne === 'a change'
          ? ([name, d.store.queue] as const)
          : ([sealerOf(d.first).name('index'), d.store.items] as const);
      d.bad.add(bad);
      await d.unlocks([0, 1]);
      // Closed as it lets go of it: a change is removed, the index written over.
      const { remove, write } = items;
      items.remove = async (names) =>
        names.includes(bad) ? Promise.reject(new Error('Closed')) : remove(names);
      items.write = async (item, sealed) =>
        item === bad ? Promise.reject(new Error('Closed')) : write(item, sealed);
      expect(await d.unlock(24)).toBe(false);
      Object.assign(items, { remove, write });
      expect((await d.now()).lost).toHaveLength(1);
      d.bad.clear();
      expect(await d.unlock(25)).toBe(true);
      const { of, lost } = await d.now();
      expect(lost).toEqual([]);
      expect(of('move')).toMatchObject({ failure: null });
      expect((await open(d.store, d.second)).spaceIds()).toEqual([d.spaceId]);
    });
  }

  it('isn’t, once read after the keys were replaced again', async () => {
    const d = await device();
    const name = await d.nameOf(() => moved(d));
    d.bad.add(name);
    await d.unlocks([0, 1]);
    const { remove } = d.store.queue;
    d.store.queue.remove = async (names) =>
      names.includes(name) ? Promise.reject(new Error('Closed')) : remove(names);
    expect(await d.unlock(24)).toBe(false);
    d.store.queue.remove = remove;
    d.bad.clear();
    const third = d.next(3);
    const who = { identity: third, installationId, retired: [d.first, d.second] };
    expect(await d.unlock(25, who)).toBe(true);
    const { of, lost } = await d.now(third);
    expect(of('move')).toMatchObject({ failure: null });
    expect(lost).toEqual([]);
  });

  it('is sealed again though another can’t be read then', async () => {
    const d = await device();
    const names = [
      await d.nameOf(() => moved(d)),
      await d.nameOf(() => moved(d, newId(PageId), 'Porto')),
    ];
    for (const name of names) d.bad.add(name);
    await d.unlocks(UNLOCKS);
    const [one] = (await d.store.queue.list()).filter((item) => item.name.startsWith('x'));
    d.bad.add(one!.name);
    const third = d.next(3);
    await d.unlock(30, { identity: third, installationId, retired: [d.first, d.second] });
    expect((await d.now(third)).lost).toHaveLength(1);
  });

  it('stays until dismissed, and is sealed again under the next keys', async () => {
    const d = await device();
    d.bad.add(await d.nameOf(() => moved(d)));
    await typed(d);
    await d.unlocks(UNLOCKS);
    const third = d.next(3);
    const who = { identity: third, installationId, retired: [d.first, d.second] };
    expect(await d.unlock(30, who)).toBe(true);
    const { queue } = await open(d.store, third);
    const lost = await queue.lostItems();
    expect(lost).toHaveLength(1);
    // Not a change waiting, for the warning before signing out.
    expect(await queueOperations.queuedChanges(d.store)).toBe(1);
    // One noted again since stays.
    await queue.dismissLost([{ ...lost[0]!, at: 0 }]);
    expect(await queue.lostItems()).toHaveLength(1);
    await queue.dismissLost(lost);
    expect(await queue.lostItems()).toEqual([]);
    expect((await d.store.queue.list()).map((item) => item.name[0])).toEqual(['e']);
  });
});
