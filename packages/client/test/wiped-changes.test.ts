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
  await queue.newFolder({
    spaceId,
    parentId: null,
    metadata: newFolderMetadata('Made'),
    // Its answer lost, so it may be on the server.
    tried: true,
  });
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

/**
 * `store` as left by the released app, its keys wiped so that a change of
 * `kind` was lost: under its own name (`inPlace`), as where the keys went
 * once the run had read everything, else under one worked out without them.
 */
async function lostIn(
  who: Person,
  store: KeptStore,
  { kind = 'page', inPlace = false }: { kind?: QueueEntry['kind']; inPlace?: boolean } = {},
): Promise<void> {
  // Another change goes first, or the last read and the first seal are one step.
  const { queue } = await open(store, who.first);
  const others = (await store.queue.list()).map(({ name }) => name);
  const first = await queue.newFolder({
    spaceId: newId(SpaceId),
    parentId: null,
    metadata: newFolderMetadata('First'),
  });
  for (const name of others) {
    const sealed = (await store.queue.read(name))!;
    await memoryRemove(store, name);
    await store.queue.write(name, sealed);
  }
  const before = (await sealedWiped(who, store)).length;
  const wiped = wipedSealer({ identity: who.second, installationId });
  for (let step = 1; ; step += 1) {
    const copy = await copyOf(store);
    if (!(await wipedAt(who, copy, step))) throw new Error('Nothing was lost so');
    const lost = (await sealedWiped(who, copy)).filter(({ name, plaintext }) => {
      if (!name.startsWith('e')) return false;
      const entry = entryIn(plaintext);
      return entry.kind === kind && (name !== nameOf(wiped, entry)) === inPlace;
    });
    if (lost.length === 0 || (await sealedWiped(who, copy)).length === before) continue;
    await wipedAt(who, store, step);
    break;
  }
  const names = [who.first, who.second].map((identity) =>
    nameOf(keptSealer({ identity, installationId }), first),
  );
  for (const name of names) await memoryRemove(store, name);
}

// Past a `remove` a test made fail.
const memoryRemove = (store: KeptStore, name: string) =>
  (removes.get(store) ?? store.queue.remove)([name]);
const removes = new WeakMap<KeptStore, KeptStore['queue']['remove']>();

/** The name `entry` is kept under, by `sealer`. */
const nameOf = (sealer: { name(what: string): string }, { kind, id }: QueueEntry) =>
  `e${sealer.name(kind === 'page' || kind === 'folder' ? `queued ${id}` : `queued ${kind} ${id}`)}`;

/** `run` with nothing there now removed from the queue, as when another program holds its items. */
async function removingNothing(store: KeptStore, run: () => Promise<unknown>): Promise<void> {
  const { remove } = store.queue;
  removes.set(store, remove);
  const held = new Set((await store.queue.list()).map(({ name }) => name));
  store.queue.remove = async (names) => {
    if (names.some((name) => held.has(name))) throw new Error('Held by another program');
    return remove(names);
  };
  await run();
  store.queue.remove = remove;
  removes.delete(store);
}

/** The change as it comes back, where it was lost: stopped, with nothing a later one would take on. */
const broughtBack = (entry: QueueEntry): QueueEntry =>
  entry.kind === 'publish'
    ? { ...entry, draft: null, draftHead: null, sending: null }
    : entry.kind === 'order'
      ? { ...entry, positions: {} }
      : entry;
const unstopped = (entries: readonly QueueEntry[]) =>
  entries.map(({ failure: _failure, ...entry }) => entry);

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
          const well = name !== nameOf(wiped, entryIn(plaintext));
          states.add(well ? 'named well' : 'named wiped');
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
        const expected = made.entries.map((entry) =>
          lostKeys.has(keyOf(entry)) ? broughtBack(entry) : entry,
        );
        expect(unstopped(now), at).toEqual(unstopped(expected));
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

  for (const inPlace of [false, true]) {
    for (const typed of [false, true]) {
      it(`don’t come back beside their original, ${typed ? 'typed on since' : 'as it was'}, the copy ${inPlace ? 'under its own name' : 'under another'}`, async () => {
        const who = person();
        const { store, page, save } = await onePage(who);
        await removingNothing(store, () => lostIn(who, store, { inPlace }));
        expect(await store.queue.list()).toHaveLength(2);
        if (typed) {
          // As in a tab still under the earlier key.
          const { queue } = await open(store, who.first);
          await save(queue, 'Typed on', (await queue.entryNow(page.pageId))!.version);
        }
        await unlock(who, store);
        const { queue } = await open(store, who.second);
        expect(await queue.entries()).toMatchObject([{ failure: null }]);
        expect(text(await queue.entryNow(page.pageId))).toBe(typed ? 'Typed on' : 'Typed offline');
        expect(await store.queue.list()).toHaveLength(1);
      });
    }
  }

  it('don’t come back where their original can’t be read, which goes on once it can', async () => {
    const who = person();
    const { store } = await onePage(who);
    await removingNothing(store, () => lostIn(who, store));
    const wiped = await sealedWiped(who, store);
    const { read } = store.queue;
    store.queue.read = async (name) => {
      if (wiped.every((copy) => copy.name !== name)) throw new Error('Held by another program');
      return read(name);
    };
    await unlock(who, store).catch(() => {});
    store.queue.read = read;
    expect(await (await open(store, who.second)).queue.entries()).toEqual([]);
    await unlock(who, store);
    const { queue } = await open(store, who.second);
    expect(await queue.entries()).toMatchObject([{ failure: null }]);
    expect(await store.queue.list()).toHaveLength(1);
  });

  it('come back though another change beside them can’t be read', async () => {
    const who = person();
    const { store, page } = await onePage(who);
    const { queue: before } = await open(store, who.first);
    await before.newFolder({
      spaceId: newId(SpaceId),
      parentId: null,
      metadata: newFolderMetadata('Held'),
    });
    const held = (await store.queue.list()).at(-1)!.name;
    await lostIn(who, store);
    const { read } = store.queue;
    store.queue.read = async (name) => {
      if (name === held) throw new Error('Held by another program');
      return read(name);
    };
    await unlock(who, store);
    const { queue } = await open(store, who.second);
    expect(text(await queue.entryNow(page.pageId))).toBe('Typed offline');
  });

  for (const newest of ['under its own name', 'elsewhere']) {
    it(`come back as they were last, where two copies were lost, the newest ${newest}`, async () => {
      const who = person();
      const { store, page, save } = await onePage(who);
      const inPlace = newest === 'under its own name';
      await removingNothing(store, () => lostIn(who, store, { inPlace: !inPlace }));
      const { queue: earlier } = await open(store, who.first);
      await save(earlier, 'Typed on', (await earlier.entryNow(page.pageId))!.version);
      await lostIn(who, store, { inPlace });
      const lost = await sealedWiped(who, store);
      expect(lost.map(({ plaintext }) => text(entryIn(plaintext))).sort()).toEqual([
        'Typed offline',
        'Typed on',
      ]);
      expect(await store.queue.list()).toHaveLength(2);
      await unlock(who, store);
      const { queue } = await open(store, who.second);
      expect(text(await queue.entryNow(page.pageId))).toBe('Typed on');
      expect(await store.queue.list()).toHaveLength(1);
    });
  }

  it('come back one after the other, where two changes of a page were lost', async () => {
    const who = person();
    const { store, page, save } = await onePage(who);
    await lostIn(who, store, { inPlace: true });
    // In a tab still under the earlier key, which no longer finds the first.
    await save((await open(store, who.first)).queue, 'Typed after', null);
    await lostIn(who, store);
    expect(await sealedWiped(who, store)).toHaveLength(2);
    await unlock(who, store);
    const { queue } = await open(store, who.second);
    expect(text(await queue.entryNow(page.pageId))).toBe('Typed offline');
    await queue.discard({ kind: 'page', id: page.pageId });
    await unlock(who, store);
    expect(text(await queue.entryNow(page.pageId))).toBe('Typed after');
    expect(await sealedWiped(who, store)).toEqual([]);
  });

  it('come back at once with a file two of them name, left under both keys', async () => {
    const who = person();
    const { store, page, file } = await everyKind(who);
    // The released app closed before it removed the file's original.
    const { remove } = store.queue;
    removes.set(store, remove);
    store.queue.remove = async (names) => {
      if (names.some((name) => name.startsWith('b'))) throw new Error('The app closed');
      return remove(names);
    };
    await lostIn(who, store, { kind: 'order', inPlace: true });
    store.queue.remove = remove;
    await unlock(who, store);
    const { queue } = await open(store, who.second);
    expect(await queue.entries()).toHaveLength(8);
    expect(await sealedWiped(who, store)).toEqual([]);
    expect(await queue.blob(file.blobHash)).not.toBeNull();
    expect(await queue.entryNow(page.pageId)).toMatchObject({ failure: { kind: 'refused' } });
  });

  describe('leave nothing of theirs for what is done next', () => {
    it('no draft of a publish for the page’s change now', async () => {
      const who = person();
      const { store, page, save } = await onePage(who);
      const before = await open(store, who.first);
      await before.queue.publish({ page, title: 'Mine', draftHead: newId(RevisionId) });
      // Its draft on its way as the app closed.
      const sealer = keptSealer({ identity: who.first, installationId });
      const publish = (await before.queue.entries()).find((entry) => entry.kind === 'publish')!;
      const sending = { revisionId: newId(RevisionId) };
      const name = nameOf(sealer, publish);
      await store.queue.write(
        name,
        sealer.seal(name, utf8(JSON.stringify({ ...publish, sending }))),
      );
      await lostIn(who, store);
      await lostIn(who, store, { kind: 'publish', inPlace: true });
      const { queue } = await open(store, who.second);
      await save(queue, 'Typed since', null);
      await unlock(who, store);
      expect((await queue.entries()).map(({ kind }) => kind).sort()).toEqual(['page', 'publish']);
      await queue.discard({ kind: 'publish', id: page.pageId });
      expect(await queue.entries()).toMatchObject([{ kind: 'page', sending: null, failure: null }]);
      expect(text(await queue.entryNow(page.pageId))).toBe('Typed since');
    });

    it('no places of an order for one made again there', async () => {
      const who = person();
      const store = memoryKeptStore();
      const { queue: before } = await open(store, who.first);
      const [spaceId, parentId, a, c] = [
        newId(SpaceId),
        newId(FolderId),
        newId(PageId),
        newId(PageId),
      ];
      const order = { spaceId, parentId, name: 'Folder' };
      await before.order({ ...order, positions: [{ nodeId: a, position: null }] });
      await lostIn(who, store, { kind: 'order', inPlace: true });
      await unlock(who, store);
      const { queue } = await open(store, who.second);
      expect(await queue.entries()).toMatchObject([{ failure: { kind: 'refused' } }]);
      await queue.order({ ...order, positions: [{ nodeId: c, position: null }] });
      expect(await queue.entries()).toMatchObject([{ failure: null, positions: { [c]: null } }]);
      expect(JSON.stringify(await queue.entries())).not.toContain(a);
    });

    it('no page put in the trash with a folder it never got into', async () => {
      const who = person();
      const store = memoryKeptStore();
      const { queue: before } = await open(store, who.first);
      const spaceId = newId(SpaceId);
      const folder = await before.newFolder({
        spaceId,
        parentId: null,
        metadata: newFolderMetadata('Made'),
      });
      const move = { spaceId, node: 'page' as const, name: 'Moved', parentId: folder.id };
      await before.move({ ...move, id: newId(PageId) });
      await lostIn(who, store, { kind: 'move', inPlace: true });
      expect(await sealedWiped(who, store)).toHaveLength(2);
      await unlock(who, store);
      const { queue } = await open(store, who.second);
      expect(await queue.entries()).toHaveLength(2);
      await queue.delete({ spaceId, id: folder.id, node: 'folder', name: 'Made' });
      expect(await queue.entries()).toEqual([]);
    });
  });

  it('come back once, though the run stopped at any step', async () => {
    const who = person();
    const made = await everyKind(who);
    for (let step = 1; ; step += 1) {
      const store = await copyOf(made.store);
      await lostIn(who, store, { kind: 'order', inPlace: true });
      expect(
        (await sealedWiped(who, store)).filter(({ name }) => name.startsWith('e')),
      ).toHaveLength(8);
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
      expect(unstopped(now.map(broughtBack)), `stopped at step ${step}`).toEqual(
        unstopped(made.entries.map(broughtBack)),
      );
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
