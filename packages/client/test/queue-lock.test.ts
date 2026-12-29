// A change to the offline queue made of several writes, with the vault locked
// at each step of it in turn (#1715, #1716): the next session finds the whole
// change or none of it, and the person is told which. A lock closes the queue
// and wipes the keys, so nothing can be sealed, nor named, after it.
import { describe, expect, it } from 'vite-plus/test';
import {
  FolderId,
  generateIdentity,
  IdentityId,
  InstallationId,
  keptOperations,
  memoryKeptStore,
  newFolderMetadata,
  newId,
  newPayload,
  PageId,
  RevisionId,
  SpaceId,
  type ClientContext,
  type KeptStore,
  type PrivateIdentity,
  type queueOperations,
} from '../src/index.ts';

type Queue = queueOperations.OfflineQueue;

const installationId = newId(InstallationId);
const CALLS = ['read', 'write', 'remove', 'list'] as const;

const openQueue = async (store: KeptStore, identity: PrivateIdentity) =>
  (await keptOperations.KeptContent.open(store, { identity, installationId })).queue;

async function copyOf(store: KeptStore): Promise<KeptStore> {
  const copy = memoryKeptStore();
  for (const kind of ['items', 'queue'] as const) {
    for (const { name } of await store[kind].list()) {
      await copy[kind].write(name, (await store[kind].read(name))!);
    }
  }
  return copy;
}

/** `at` is told of each call to the queue's store, counted from 1. */
function stepping(store: KeptStore, at: (step: number, when: 'before' | 'after') => void) {
  let steps = 0;
  for (const call of CALLS) {
    const real = store.queue[call].bind(store.queue) as (...args: unknown[]) => Promise<unknown>;
    Object.assign(store.queue, {
      [call]: async (...args: unknown[]) => {
        const step = ++steps;
        at(step, 'before');
        const done = await real(...args);
        at(step, 'after');
        return done;
      },
    });
  }
  return () => steps;
}

/** What waits, but for when it was made and how its versions count up. */
async function waiting(store: KeptStore, identity: PrivateIdentity) {
  const entries = await (await openQueue(store, identity)).entries();
  return entries
    .map((entry) => JSON.stringify(entry, (key, value) => (key === 'at' ? undefined : value)))
    .map((json) => json.replaceAll(/"version":\d{10,}/g, '"version":0'))
    .toSorted();
}

type Case = {
  /** Makes the queue as it is before the change. */
  before(queue: Queue): Promise<void>;
  change(queue: Queue): Promise<unknown>;
  /** False for one that doesn't say where it found nothing to change, as with its keys gone. */
  says?: boolean;
};

/** Runs `change` with the vault locked around each of its steps. */
async function lockedAtEachStep({ before, change, says = true }: Case) {
  const identity = generateIdentity({ kind: 'human', id: newId(IdentityId) });
  const start = memoryKeptStore();
  await before(await openQueue(start, identity));
  const was = await waiting(start, identity);
  const whole = await copyOf(start);
  await change(await openQueue(whole, identity));
  const done = await waiting(whole, identity);
  expect(done).not.toEqual(was);

  let kept = 0;
  let refused = 0;
  for (const when of ['before', 'after'] as const) {
    for (let step = 1; ; step += 1) {
      const store = await copyOf(start);
      const keys = { ...identity, boxSecretKey: identity.boxSecretKey.slice() };
      const queue = await openQueue(store, keys);
      const steps = stepping(store, (now, moment) => {
        if (now !== step || moment !== when) return;
        queue.close();
        keys.boxSecretKey.fill(0);
      });
      const told = await change(queue).then(
        () => true,
        () => false,
      );
      const ran = steps();
      if (ran < step) break;
      const left = await waiting(store, identity);
      const whole = says ? told : left.length === done.length;
      expect(left, `locked ${when} step ${step}`).toEqual(whole ? done : was);
      if (whole) kept += 1;
      else refused += 1;
    }
  }
  // Both happen: refused while it was still reading, whole once it wrote.
  expect(kept).toBeGreaterThan(0);
  expect(refused).toBeGreaterThan(0);
}

/** Runs `change` with the device's storage failing at each of its writes and removals in turn. */
async function failingAtEachWrite({ before, change }: Case) {
  const identity = generateIdentity({ kind: 'human', id: newId(IdentityId) });
  const start = memoryKeptStore();
  await before(await openQueue(start, identity));
  const was = await (await openQueue(start, identity)).entries();
  let failed = 0;
  for (let step = 1; ; step += 1) {
    const store = await copyOf(start);
    const queue = await openQueue(store, identity);
    let writes = 0;
    for (const call of ['write', 'remove'] as const) {
      const real = store.queue[call].bind(store.queue) as (...args: unknown[]) => Promise<void>;
      Object.assign(store.queue, {
        [call]: async (...args: unknown[]) => {
          if (++writes === step) throw new Error('Storage failed');
          return real(...args);
        },
      });
    }
    const told = await change(queue).then(
      () => true,
      () => false,
    );
    if (writes < step) break;
    // A file or region that fails to go fails nothing.
    if (told) continue;
    failed += 1;
    // As it was, to the last field.
    expect(await (await openQueue(store, identity)).entries(), `failed at ${step}`).toEqual(was);
  }
  expect(failed).toBeGreaterThan(1);
}

const page = () => ({ spaceId: newId(SpaceId), pageId: newId(PageId) });
const payload = (markdown: string) => newPayload({ title: 'Plan', markdown });

/** A page's change with a publish of it waiting, as pressed offline. */
function published({ typedAfter = false } = {}) {
  const at = page();
  const based = newId(RevisionId);
  const seen = { version: 0 };
  const save = { page: at, basedOn: based, region: null };
  return {
    page: at,
    based,
    seen,
    before: async (queue: Queue) => {
      seen.version = await queue.saveDraft({ ...save, payload: payload('ready'), seen: null });
      await queue.publish({ page: at, title: 'Plan', draftHead: based });
      if (typedAfter) {
        seen.version = await queue.saveDraft({
          ...save,
          payload: payload('more'),
          seen: seen.version,
        });
      }
    },
  };
}

/** A folder made offline, with a folder and a page made in it, and two pages the server has moved in. */
function folderWithMovedPages(): Case {
  const spaceId = newId(SpaceId);
  const folderId = newId(FolderId);
  const inner = newId(FolderId);
  const [first, second] = [newId(PageId), newId(PageId)];
  const move = (id: PageId, parentId: FolderId) =>
    ({ spaceId, id, node: 'page', name: 'Lisbon', parentId }) as const;
  return {
    before: async (queue) => {
      await queue.newFolder({
        spaceId,
        parentId: null,
        folderId,
        metadata: newFolderMetadata('Trip'),
      });
      await queue.newFolder({
        spaceId,
        parentId: folderId,
        folderId: inner,
        metadata: newFolderMetadata('Days'),
      });
      await queue.newPage({ spaceId, parentId: inner, payload: payload('Made here') });
      await queue.move(move(first, folderId));
      await queue.move(move(second, inner));
    },
    change: (queue) => queue.delete({ spaceId, id: folderId, node: 'folder', name: 'Trip' }),
  };
}

/** What waits after each write or removal `change` makes, as an app killed right after it leaves. */
async function afterEachWrite({ before, change }: Case) {
  const identity = generateIdentity({ kind: 'human', id: newId(IdentityId) });
  const store = memoryKeptStore();
  await before(await openQueue(store, identity));
  const queue = await openQueue(store, identity);
  const left: KeptStore[] = [];
  for (const call of ['write', 'remove'] as const) {
    const real = store.queue[call].bind(store.queue) as (...args: unknown[]) => Promise<void>;
    Object.assign(store.queue, {
      [call]: async (...args: unknown[]) => {
        await real(...args);
        left.push(await copyOf(store));
      },
    });
  }
  await change(queue);
  return Promise.all(left.map(async (at) => (await openQueue(at, identity)).entries()));
}

describe('a lock part way through a change to the offline queue', () => {
  it('keeps the delete of a page moved into a folder made offline as that is deleted (#1715)', () =>
    lockedAtEachStep(folderWithMovedPages()));

  it('leaves a folder made offline as it was where its delete can’t be written', () =>
    failingAtEachWrite(folderWithMovedPages()));

  it('never leaves a page moved into it with neither its move nor its delete, killed part way (#1715)', async () => {
    const states = await afterEachWrite(folderWithMovedPages());
    expect(states.length).toBeGreaterThan(2);
    for (const entries of states) {
      const ids = entries.flatMap((entry) =>
        entry.kind === 'move' || entry.kind === 'delete' ? [entry.id] : [],
      );
      expect(new Set(ids).size).toBe(2);
    }
    expect(states.at(-1)?.map((entry) => entry.kind)).toEqual(['delete', 'delete']);
  });

  it('never leaves a page deleted here with its publish gone and no delete, killed part way', async () => {
    const { page: at, before } = published();
    const states = await afterEachWrite({
      before,
      change: (queue) =>
        queue.delete({ spaceId: at.spaceId, id: at.pageId, node: 'page', name: 'Plan' }),
    });
    for (const entries of states) {
      expect(entries.map((entry) => entry.kind)).toContain('delete');
    }
  });

  it('says a change was saved as a new page though the vault locks before the change goes', async () => {
    const { page: at, before } = published();
    const identity = generateIdentity({ kind: 'human', id: newId(IdentityId) });
    const start = memoryKeptStore();
    await before(await openQueue(start, identity));
    const save = async (lockAt: number) => {
      const store = await copyOf(start);
      const keys = { ...identity, boxSecretKey: identity.boxSecretKey.slice() };
      const queue = await openQueue(store, keys);
      const steps = stepping(store, (now, when) => {
        if (now !== lockAt || when !== 'before') return;
        queue.close();
        keys.boxSecretKey.fill(0);
      });
      const ctx = { installationId } as ClientContext;
      const told = await queue.saveAsNewPage(ctx, at.pageId, at.spaceId).then(
        () => true,
        () => false,
      );
      const entries = await (await openQueue(store, identity)).entries();
      const made = entries.some((entry) => entry.kind === 'page' && entry.newPage);
      return { told, made, ran: steps() };
    };
    const { ran } = await save(Infinity);
    for (let step = 1; step <= ran; step += 1) {
      const { told, made } = await save(step);
      expect(told, `locked at step ${step}`).toBe(made);
    }
  });

  it('keeps ticks saved while reading with their publish, or neither (#1716)', async () => {
    const at = page();
    const based = newId(RevisionId);
    await lockedAtEachStep({
      before: async () => {},
      change: (queue) =>
        queue.saveTicked(
          { page: at, basedOn: based, region: null, payload: payload('- [x] milk'), seen: null },
          { page: at, title: 'Plan', draftHead: based, publishedOn: based },
        ),
    });
  });

  it('keeps more ticks, put on top of a newer version, with their publish, or neither (#1716)', async () => {
    const at = page();
    const based = newId(RevisionId);
    const theirs = newId(RevisionId);
    const order = { page: at, title: 'Plan', draftHead: based, publishedOn: based };
    const save = { page: at, region: null };
    let seen = 0;
    await lockedAtEachStep({
      before: async (queue) => {
        seen = await queue.saveTicked(
          { ...save, basedOn: based, payload: payload('- [x] one'), seen: null },
          order,
        );
      },
      change: (queue) =>
        queue.saveTicked(
          { ...save, basedOn: theirs, payload: payload('- [x] two'), seen, onTop: true },
          order,
        ),
    });
  });

  it('keeps a publish of a draft put on top of a newer version as it was, or moves the draft too (#1716)', async () => {
    const { page: at, seen, before } = published();
    const theirs = newId(RevisionId);
    await lockedAtEachStep({
      before,
      change: (queue) =>
        queue.saveDraft({
          page: at,
          basedOn: theirs,
          region: null,
          payload: payload('on theirs'),
          seen: seen.version,
          onTop: true,
        }),
    });
  });

  it('discards a change and stops its publish, or neither (#1716)', async () => {
    const { page: at, before } = published({ typedAfter: true });
    await lockedAtEachStep({
      before,
      change: (queue) => queue.discard({ kind: 'page', id: at.pageId }),
      says: false,
    });
  });

  it('withdraws a change a live session holds and stops its publish, or neither (#1716)', async () => {
    const { page: at, seen, before } = published();
    await lockedAtEachStep({
      before,
      change: async (queue) => {
        if (!(await queue.withdraw(at.pageId, seen.version))) throw new Error('Not withdrawn');
      },
    });
  });

  it('deletes a page and lets go of its publish, or neither', async () => {
    const { page: at, before } = published({ typedAfter: true });
    await lockedAtEachStep({
      before,
      change: (queue) =>
        queue.delete({ spaceId: at.spaceId, id: at.pageId, node: 'page', name: 'Plan' }),
    });
  });

  it('deletes a page with the changes the person drops and their publish, or none of it (#1617)', async () => {
    const { page: at, seen, before } = published({ typedAfter: true });
    const dropping: Case = {
      before,
      change: (queue) =>
        queue.delete({
          spaceId: at.spaceId,
          id: at.pageId,
          node: 'page',
          name: 'Plan',
          dropDraft: seen.version,
        }),
    };
    await lockedAtEachStep(dropping);
    await failingAtEachWrite(dropping);
    // Killed part way, the draft dropped is never published.
    const states = await afterEachWrite(dropping);
    for (const entries of states) {
      const publish = entries.find((entry) => entry.kind === 'publish');
      expect(publish?.failure).not.toBeNull();
    }
    expect(states.at(-1)?.map((entry) => entry.kind)).toEqual(['delete']);
  });
});
