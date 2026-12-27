// Changes made offline that an app from before #1693 sealed with keys wiped
// part way, brought back at the next unlock (#1720). The state is made by
// running the sealing again with that app's sealer, its keys wiped at each
// step in turn, so it is what such a device really holds.
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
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
  utf8,
  type KeptStore,
  type PrivateIdentity,
  type queueOperations,
} from '../src/index.ts';
import { JoinId, LiveSessionId, MetadataRevisionId } from '@wikistow/contracts';
import { keptSealer, wipedSealer } from '../src/kept-store.ts';

type QueueEntry = queueOperations.QueueEntry;

/** While `on`, items are sealed as an app from before #1693 did: with wiped keys too. */
const released = vi.hoisted(() => ({ on: false }));
vi.mock('../src/device-seal.ts', async (original) => {
  const { releasedSealer } = await import('./support/released-sealer.ts');
  return releasedSealer(await original(), released);
});

const installationId = newId(InstallationId);
const LOOK = /some time ago/;
beforeEach(() => void (released.on = false));

const person = () => {
  const first = generateIdentity({ kind: 'human', id: newId(IdentityId) });
  const second = generateIdentity({ kind: 'human', id: first.public.id, keyVersion: 2 });
  return { first, second };
};
type Person = ReturnType<typeof person>;

const open = (store: KeptStore, identity: PrivateIdentity) =>
  keptOperations.KeptContent.open(store, { identity, installationId });

const unlock = ({ first, second }: Person, store: KeptStore) =>
  keptOperations.sealKeptAgain(store, { identity: second, installationId, retired: [first] });

async function copyOf(store: KeptStore): Promise<KeptStore> {
  const copy = memoryKeptStore();
  for (const kind of ['items', 'queue'] as const) {
    for (const { name } of await store[kind].list()) {
      await copy[kind].write(name, (await store[kind].read(name))!);
    }
  }
  return copy;
}

const CALLS = ['read', 'write', 'remove', 'list'] as const;
/** `run`, with `at` called around each of the store's calls, counted from 1. How many there were. */
async function stepping(
  store: KeptStore,
  at: (step: number, when: 'before' | 'after') => void,
  run: () => Promise<unknown>,
): Promise<number> {
  let steps = 0;
  const plain = { items: { ...store.items }, queue: { ...store.queue } };
  for (const kind of ['items', 'queue'] as const) {
    for (const call of CALLS) {
      const real = plain[kind][call] as (...args: unknown[]) => Promise<unknown>;
      Object.assign(store[kind], {
        [call]: async (...args: unknown[]) => {
          const step = ++steps;
          at(step, 'before');
          const done = await real(...args);
          at(step, 'after');
          return done;
        },
      });
    }
  }
  await run().catch(() => {});
  for (const kind of ['items', 'queue'] as const) Object.assign(store[kind], plain[kind]);
  return steps;
}

/** The released app sealing again, its keys wiped around the store's `step`th call. False if it had fewer. */
async function wipedAt(
  { first, second }: Person,
  store: KeptStore,
  step: number,
  when: 'before' | 'after' = 'before',
): Promise<boolean> {
  const keys = [second, first].map((key) => ({ ...key, boxSecretKey: key.boxSecretKey.slice() }));
  released.on = true;
  const steps = await stepping(
    store,
    (now, moment) => {
      if (now === step && moment === when) for (const key of keys) key.boxSecretKey.fill(0);
    },
    () =>
      keptOperations.sealKeptAgain(store, {
        identity: keys[0]!,
        installationId,
        retired: [keys[1]!],
      }),
  );
  released.on = false;
  return steps >= step;
}

/** The queue's items sealed with wiped keys, by the kind of item, and whether named by good keys. */
async function sealedWiped({ second }: Person, store: KeptStore) {
  const wiped = wipedSealer({ identity: second, installationId });
  const found: { name: string; plaintext: Uint8Array }[] = [];
  for (const { name } of await store.queue.list()) {
    const plaintext = wiped.open(name, (await store.queue.read(name))!);
    if (plaintext) found.push({ name, plaintext });
  }
  return found;
}
const entryIn = (plaintext: Uint8Array) =>
  JSON.parse(new TextDecoder().decode(plaintext)) as QueueEntry;

/** One change of each kind, as made offline under the first key. */
async function everyKind(who: Person) {
  const store = memoryKeptStore();
  const kept = await open(store, who.first);
  await kept.keepList({ spaces: [], order: { homeId: null, spaceIds: [] }, shared: [] });
  const { queue } = kept;
  const spaceId = newId(SpaceId);
  const page = { spaceId, pageId: newId(PageId) };
  const file = await queue.attach(page, {
    name: 'a.txt',
    mediaType: 'text/plain',
    bytes: utf8('Added offline'),
  });
  const payload = {
    ...newPayload({ title: 'Mine', markdown: 'Typed offline' }),
    attachments: [file],
  };
  const draftHead = newId(RevisionId);
  await queue.saveDraft({
    page,
    basedOn: draftHead,
    region: { kind: 'owner' },
    payload,
    seen: null,
    live: {
      base: newPayload({ title: 'Mine', markdown: '' }),
      typed: payload,
      sessionId: LiveSessionId.parse('session-1'),
      joinId: JoinId.parse('join-1'),
      baseSeq: 0,
      seq: 1,
      putIn: null,
    },
    liveInDoubt: true,
  });
  await queue.publish({ page, title: 'Mine', draftHead });
  await queue.newFolder({ spaceId, parentId: null, metadata: newFolderMetadata('Made') });
  await queue.newPage({
    spaceId,
    parentId: null,
    payload: newPayload({ title: 'New', markdown: 'New words' }),
  });
  await queue.rename({
    spaceId,
    folderId: newId(FolderId),
    current: {
      head: newId(MetadataRevisionId),
      opened: { kind: 'current', metadata: newFolderMetadata('Before') },
      region: { kind: 'owner' },
    },
    changes: { name: 'After' },
  });
  await queue.delete({ spaceId, id: newId(PageId), node: 'page', name: 'Deleted' });
  await queue.move({ spaceId, id: newId(PageId), node: 'page', name: 'Moved', parentId: null });
  await queue.order({
    spaceId,
    parentId: newId(FolderId),
    name: 'Ordered',
    positions: [{ nodeId: newId(PageId), position: null }],
  });
  return { store, spaceId, page, payload, file, entries: await queue.entries() };
}

/** A page's change alone, under the first key. */
async function onePage(who: Person, markdown = 'Typed offline') {
  const store = memoryKeptStore();
  const { queue } = await open(store, who.first);
  const page = { spaceId: newId(SpaceId), pageId: newId(PageId) };
  const basedOn = newId(RevisionId);
  const save = (at: typeof queue, text: string, seen: number | null) =>
    at.saveDraft({
      page,
      basedOn,
      region: { kind: 'owner' },
      payload: newPayload({ title: 'Mine', markdown: text }),
      seen,
    });
  await save(queue, markdown, null);
  return { store, page, save };
}

/** `store` as left by the released app, its keys wiped just before it wrote its first change again. */
async function lostIn(who: Person, store: KeptStore): Promise<void> {
  for (let step = 1; ; step += 1) {
    const copy = await copyOf(store);
    if (!(await wipedAt(who, copy, step))) throw new Error('Nothing was sealed with wiped keys');
    if ((await sealedWiped(who, copy)).length === 0) continue;
    await wipedAt(who, store, step);
    return;
  }
}

const keyOf = ({ kind, id }: QueueEntry) => `${kind} ${id}`;
const text = (entry: QueueEntry | null | undefined) =>
  entry?.kind === 'page' ? entry.payload.markdown : undefined;

describe('changes sealed with wiped keys (#1720)', () => {
  it('all come back, stopped, wherever the keys were wiped, with what goes with them', async () => {
    const who = person();
    const made = await everyKind(who);
    expect(made.entries.map((entry) => entry.kind)).toHaveLength(8);
    const states = new Set<string>();
    let steps = 0;
    for (const when of ['before', 'after'] as const) {
      for (let step = 1; ; step += 1) {
        const store = await copyOf(made.store);
        if (!(await wipedAt(who, store, step, when))) break;
        steps += 1;
        const at = `wiped ${when} step ${step}`;
        const lost = await sealedWiped(who, store);
        const wiped = wipedSealer({ identity: who.second, installationId });
        for (const { name, plaintext } of lost) {
          if (!name.startsWith('e')) continue;
          const { kind, id } = entryIn(plaintext);
          const own =
            kind === 'page' || kind === 'folder' ? `queued ${id}` : `queued ${kind} ${id}`;
          states.add(name === `e${wiped.name(own)}` ? 'named wiped' : 'named well');
        }
        const lostKeys = new Set(
          lost
            .filter(({ name }) => name.startsWith('e'))
            .map(({ plaintext }) => keyOf(entryIn(plaintext))),
        );
        // The file may be gone for good, where the released app dropped it unopened.
        const files = (await store.queue.list()).filter(({ name }) => name.startsWith('b')).length;

        await unlock(who, store);

        const { queue } = await open(store, who.second);
        const now = await queue.entries();
        expect(
          now.map(({ failure: _failure, ...entry }) => entry),
          at,
        ).toEqual(made.entries.map(({ failure: _failure, ...entry }) => entry));
        // Those lost wait for the person; the rest go as they would have.
        const stopped = now.filter((entry) => entry.failure !== null);
        expect(new Set(stopped.map(keyOf)), at).toEqual(lostKeys);
        for (const { kind, failure } of stopped) {
          expect(failure, `${kind}, ${at}`).toMatchObject({
            kind: 'refused',
            message: expect.stringMatching(kind === 'publish' ? /publish it again/ : LOOK),
          });
        }
        const change = await queue.entryNow(made.page.pageId);
        expect(await queue.inDoubt(change!), at).toBe(true);
        expect((await queue.blob(made.file.blobHash)) !== null, at).toBe(files > 0);
        expect(await sealedWiped(who, store), at).toEqual([]);
      }
    }
    expect(steps).toBeGreaterThan(40);
    expect([...states].sort()).toEqual(['named well', 'named wiped']);
  });

  it('stay while a change of the same page waits, which keeps its place, and come back after it', async () => {
    const who = person();
    const { store, page, save } = await onePage(who);
    await lostIn(who, store);
    // As left where its name was worked out with wiped keys: the page takes changes meanwhile.
    const wiped = wipedSealer({ identity: who.second, installationId });
    expect((await sealedWiped(who, store)).map(({ name }) => name)).toEqual([
      `e${wiped.name(`queued ${page.pageId}`)}`,
    ]);
    const { queue } = await open(store, who.second);
    await save(queue, 'Typed since', null);

    await unlock(who, store);
    expect(await queue.entries()).toMatchObject([{ failure: null }]);
    expect(text(await queue.entryNow(page.pageId))).toBe('Typed since');
    expect(await sealedWiped(who, store)).toHaveLength(1);

    // Once that one has gone, as sent or discarded.
    await queue.discard({ kind: 'page', id: page.pageId });
    await unlock(who, store);
    expect(text(await queue.entryNow(page.pageId))).toBe('Typed offline');
    expect(await queue.entries()).toMatchObject([{ failure: { kind: 'refused' } }]);
    expect(await sealedWiped(who, store)).toEqual([]);
    // Discarded, it doesn't come back again.
    await queue.discard({ kind: 'page', id: page.pageId });
    await unlock(who, store);
    expect(await queue.entries()).toEqual([]);
  });

  it('don’t come back beside the same change, sent on its way by its original', async () => {
    const who = person();
    for (const typed of [false, true]) {
      const { store, page, save } = await onePage(who);
      // The original couldn't be removed.
      const { remove } = store.queue;
      store.queue.remove = async () => {
        throw new Error('Held by another program');
      };
      await lostIn(who, store);
      store.queue.remove = remove;
      expect(await store.queue.list()).toHaveLength(2);
      if (typed) {
        // The original was sealed again since, and typed on.
        const keys = { ...who.second };
        const { queue } = await open(store, keys);
        const before = await open(store, who.first);
        const original = await before.queue.entryNow(page.pageId);
        await save(queue, 'x', null);
        await queue.discard({ kind: 'page', id: page.pageId });
        const name = `e${keptSealer({ identity: keys, installationId }).name(`queued ${page.pageId}`)}`;
        const sealer = keptSealer({ identity: keys, installationId });
        await store.queue.write(name, sealer.seal(name, utf8(JSON.stringify(original))));
        await store.queue.remove([
          `e${keptSealer({ identity: who.first, installationId }).name(`queued ${page.pageId}`)}`,
        ]);
        await save(queue, 'Typed on', original!.version);
      }
      await unlock(who, store);
      const { queue } = await open(store, who.second);
      expect(await queue.entries()).toMatchObject([{ failure: null }]);
      expect(text(await queue.entryNow(page.pageId))).toBe(typed ? 'Typed on' : 'Typed offline');
      expect(await sealedWiped(who, store)).toEqual([]);
    }
  });

  it('come back once, though the run stopped at any step', async () => {
    const who = person();
    const made = await everyKind(who);
    for (let step = 1; ; step += 1) {
      const store = await copyOf(made.store);
      // Every change lost, as several unlocks left part way each lose some.
      while ((await store.queue.list()).some(({ name }) => name.startsWith('e'))) {
        const before = (await sealedWiped(who, store)).length;
        await lostIn(who, store).catch(() => {});
        if ((await sealedWiped(who, store)).length === before) break;
      }
      const steps = await stepping(
        store,
        (now, when) => {
          if (now >= step && when === 'before') throw new Error('The app closed');
        },
        () => unlock(who, store),
      );
      await unlock(who, store);
      const { queue } = await open(store, who.second);
      const now = await queue.entries();
      expect(
        now.map(({ failure: _failure, ...entry }) => entry),
        `stopped at step ${step}`,
      ).toEqual(made.entries.map(({ failure: _failure, ...entry }) => entry));
      expect(await sealedWiped(who, store)).toEqual([]);
      if (steps < step) {
        expect(step).toBeGreaterThan(20);
        break;
      }
    }
  });

  it('don’t come back into another account’s session', async () => {
    const who = person();
    const { store } = await onePage(who);
    await lostIn(who, store);
    const other = person();
    await unlock(other, store);
    expect(await (await open(store, other.second)).queue.entries()).toEqual([]);
    expect(await sealedWiped(who, store)).toHaveLength(1);
    // Nor at another installation.
    await keptOperations.sealKeptAgain(store, {
      identity: who.second,
      installationId: newId(InstallationId),
      retired: [who.first],
    });
    expect(await sealedWiped(who, store)).toHaveLength(1);
    await unlock(who, store);
    expect(await (await open(store, who.second)).queue.entries()).toHaveLength(1);
  });

  it('cost an unlock with none of them nothing', async () => {
    const who = person();
    const { store, entries } = await everyKind(who);
    await unlock(who, store);
    const calls: string[] = [];
    for (const call of CALLS) {
      const real = store.queue[call].bind(store.queue) as (...args: unknown[]) => Promise<never>;
      Object.assign(store.queue, {
        [call]: (...args: unknown[]) => {
          calls.push(call);
          return real(...args);
        },
      });
    }
    await unlock(who, store);
    // As before: a listing, and each change waiting read once for the earlier key.
    expect(calls.sort()).toEqual(['list', ...entries.map(() => 'read')]);
  });
});
