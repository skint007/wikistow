// What a live session may have taken of a change typed in it (#1988), kept
// beside the queue for the change as it waits and for the draft it became.
import { JoinId, LiveSessionId, PageId, RevisionId } from '@wikistow/contracts';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { memoryKeptStore, newPayload } from '../src/index.ts';
import type { KeptSealer } from '../src/kept-store.ts';
import { TypedLive } from '../src/operations/typed-live.ts';

const sealer = {
  name: (what: string) => what,
  seal: (_name: string, plaintext: Uint8Array) => plaintext,
  open: (_name: string, sealed: Uint8Array) => sealed,
} as unknown as KeptSealer;
const text = (markdown: string) => newPayload({ title: 'Notes', markdown, extensions: {} });
const served = [{ seq: 3, base: text('One. Mid') }];
const live = {
  sessionId: LiveSessionId.parse('session'),
  joinId: JoinId.parse('join'),
  baseSeq: 2,
  seq: null,
  putIn: null,
  typed: text('One. Mid Two.'),
};
const entry = { id: PageId.parse('p1'), version: 10, live };
const landed = RevisionId.parse('r1');

let store: ReturnType<typeof memoryKeptStore>;
let typed: TypedLive;
beforeEach(() => {
  store = memoryKeptStore();
  typed = new TypedLive(store.queue, sealer);
});

describe('the texts a live session may share with a change typed in it', () => {
  it('are there for the change, typed on since, and for the draft it lands as', async () => {
    await typed.keep(entry, served);
    expect(await typed.servedOf({ ...entry, version: 12 })).toEqual(served);
    expect(await typed.ofDraft(entry.id, landed)).toBeNull();
    await typed.landed({ ...entry, version: 12 }, 12, landed);
    const from = { sessionId: live.sessionId, joinId: live.joinId, served };
    // Every tab and window reads it, and so does the app loaded again.
    expect(await new TypedLive(store.queue, sealer).ofDraft(entry.id, landed)).toEqual(from);
    expect(await typed.ofDraft(entry.id, RevisionId.parse('r2'))).toBeNull();
  });

  it('say nothing of a draft sent before they were kept, which may lack what they hold', async () => {
    await typed.keep(entry, served);
    await typed.landed(entry, entry.version - 1, landed);
    expect(await typed.ofDraft(entry.id, landed)).toBeNull();
  });

  it.each([
    ['put on another base since', { live: null }],
    ['kept from another join since, as by an older app', { live: { ...live, baseSeq: 5 } }],
    ['made again from an older text', { live: { ...live, typed: text('One. Two.') } }],
    ['put into a session since', { live: { ...live, putIn: {} } }],
  ])('say nothing of a change %s', async (_, since) => {
    await typed.keep(entry, served);
    const now = { ...entry, version: 11, ...since };
    expect(await typed.servedOf(now)).toEqual([]);
    await typed.landed(now, 11, landed);
    expect(await typed.ofDraft(entry.id, landed)).toBeNull();
  });

  it('go once the change is kept with none, after a day, and past the latest few pages', async () => {
    await typed.keep(entry, served);
    await typed.keep({ ...entry, version: 11 }, []);
    expect(await typed.servedOf(entry)).toEqual([]);
    const ids = ['a', 'b', 'c', 'd', 'e'].map((id) => PageId.parse(id));
    vi.useFakeTimers();
    try {
      for (const id of ids) {
        vi.advanceTimersByTime(1000);
        await typed.keep({ ...entry, id }, served);
      }
      const kept = async () =>
        (await Promise.all(ids.map((id) => typed.servedOf({ ...entry, id })))).map(
          (each) => each.length,
        );
      expect(await kept()).toEqual([0, 1, 1, 1, 1]);
      vi.advanceTimersByTime(25 * 60 * 60 * 1000);
      expect(await kept()).toEqual([0, 0, 0, 0, 0]);
      await typed.keep({ ...entry, id: ids[0]! }, served);
      expect(await kept()).toEqual([1, 0, 0, 0, 0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('count as none where they can’t be read or kept, so the change itself is never held up', async () => {
    store.queue.read = () => Promise.reject(new Error('Not now'));
    store.queue.write = () => Promise.reject(new Error('Full'));
    await typed.keep(entry, served);
    await typed.landed(entry, entry.version, landed);
    expect([await typed.servedOf(entry), await typed.ofDraft(entry.id, landed)]).toEqual([
      [],
      null,
    ]);
  });
});
