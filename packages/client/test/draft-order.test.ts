import { importRoutes, liveRoutes, pageRoutes, structureRoutes } from '@wikistow/contracts';
import { expect, describe, it } from 'vite-plus/test';
import { ApiError, DraftOrder, PageId, RevisionId, SpaceId, type ApiClient } from '../src/index.ts';

const pageId = PageId.parse('plan');
const spaceId = SpaceId.parse('home');
const id = (name: string) => RevisionId.parse(name);

/**
 * A server with one page, whose drafts it takes as the real one does: only
 * on top of the head, answering one sent again as a replay. What it answers
 * can be lost, or held till later.
 */
function world() {
  let head = id('first');
  const taken = new Set([head]);
  const order = new DraftOrder();
  let lose = false;
  let holding: Promise<void> | null = null;
  const take = (revisionId: RevisionId, basedOn: RevisionId) => {
    if (taken.has(revisionId)) return { revisionId, replayed: true };
    if (basedOn !== head) throw new ApiError(409, 'stale-head', 'Saved since', { draftHead: head });
    taken.add(revisionId);
    head = revisionId;
    return { revisionId, replayed: false };
  };
  const answer = (route: unknown, input: { body?: unknown }) => {
    if (route === pageRoutes.saveDraft) {
      const { record } = (input.body as { revision: { record: Record<string, RevisionId> } })
        .revision;
      return take(record['revisionId']!, record['basedOn']!);
    }
    if (route === pageRoutes.getPage) return { pageId, heads: { draftHead: head } };
    if (route === liveRoutes.getLive) return { open: null, ended: null, draftHead: head };
    if (route === importRoutes.batch) return { folders: [], pages: [{ pageId, draftHead: head }] };
    return { pages: [{ id: pageId, draftHead: head }] };
  };
  const api = order.following({
    call: async (route: unknown, input: { body?: unknown }) => {
      const answered = answer(route, input);
      const held = holding;
      if (lose) throw new ApiError(0, 'network', 'No answer');
      await held;
      return answered;
    },
  } as unknown as ApiClient);
  const call = api.call as (route: unknown, input: unknown, options?: unknown) => Promise<unknown>;
  return {
    order,
    /** This session saves `name` on top of `on`. */
    save: (name: string, on: string, options?: { idempotencyKey: string }) =>
      call(
        pageRoutes.saveDraft,
        {
          params: { pageId },
          body: { revision: { record: { revisionId: id(name), basedOn: id(on) } } },
        },
        options,
      ),
    /** Another device saves `name` on top of whatever is the head. */
    theirs: (name: string) => void take(id(name), head),
    load: () => call(pageRoutes.getPage, { params: { pageId } }),
    list: () => call(structureRoutes.tree, { params: { spaceId } }),
    batch: () => call(importRoutes.batch, { params: { spaceId } }),
    live: () => call(liveRoutes.getLive, { params: { pageId } }),
    /** What is asked during `asking` is answered, and every answer lost. */
    async losing(asking: () => Promise<unknown>) {
      lose = true;
      await expect(asking()).rejects.toThrow('No answer');
      lose = false;
    },
    /** What `asking` asks is worked out now, and answered once the result is called. */
    slowly(asking: () => Promise<unknown>) {
      let release = () => {};
      holding = new Promise((resolve) => (release = resolve));
      const asked = asking();
      holding = null;
      return async () => {
        release();
        await asked;
      };
    },
    /** Whether `head`, kept on the device, is no news to a change waiting on `base`. */
    older: (head: string, base: string) => order.isOlder(pageId, id(head), id(base)),
  };
}

describe('which drafts are older than one this session saved (#1844)', () => {
  it('counts each that its own saves went on top of, however many the keeper missed', async () => {
    const w = world();
    await w.load();
    await w.save('one', 'first');
    await w.save('two', 'one');
    await w.load();
    await w.list();
    await w.save('three', 'two');
    for (const kept of ['first', 'one', 'two']) expect(w.older(kept, 'three')).toBe(true);
    // Itself, one it knows nothing of, and one saved since are not.
    for (const kept of ['three', 'unknown']) expect(w.older(kept, 'three')).toBe(false);
    expect(w.older('three', 'two')).toBe(false);
    // Nor is any older while a save of its own went on top of that base.
    expect(w.older('one', 'two')).toBe(false);
  });

  it('knows nothing of a base this session didn’t save, as after loading the app again', async () => {
    const w = world();
    await w.save('one', 'first');
    w.theirs('theirs');
    await w.save('two', 'theirs');
    expect(w.older('theirs', 'two')).toBe(true);
    expect(w.older('one', 'two')).toBe(false);
    expect(w.older('first', 'theirs')).toBe(false);
    expect(new DraftOrder().isOlder(pageId, id('first'), id('one'))).toBe(false);
  });

  for (const how of ['load', 'list', 'live', 'batch'] as const) {
    it(`calls nothing older once the server named someone else’s draft (${how})`, async () => {
      const w = world();
      await w.save('one', 'first');
      w.theirs('theirs');
      await w[how]();
      expect(w.older('first', 'one')).toBe(false);
    });
  }

  it('calls nothing older once a save was refused for someone else’s draft', async () => {
    const w = world();
    await w.save('one', 'first');
    w.theirs('theirs');
    await expect(w.save('mine', 'one')).rejects.toThrow('Saved since');
    expect(w.older('first', 'one')).toBe(false);
    // Settled on top of theirs, that one is older, and what it knew of before is no news.
    await w.save('mine', 'theirs');
    expect(w.older('theirs', 'mine')).toBe(true);
  });

  for (const later of [['theirs'], ['theirs', 'theirs-too']]) {
    it(`never hides ${later.length} of someone else’s on top of a save whose answer was lost`, async () => {
      const w = world();
      await w.save('one', 'first');
      await w.losing(() => w.save('lost', 'one'));
      // Known to nobody here yet, and then named, it isn't told from someone else's.
      await w.load();
      expect(w.older('first', 'one')).toBe(false);
      for (const name of later) {
        w.theirs(name);
        await w.load();
        expect(w.older('first', 'one')).toBe(false);
      }
      // Sent again, the server says it has it: a success, but no word of what came since.
      await w.save('lost', 'one');
      expect(w.older('one', 'lost')).toBe(false);
      expect(w.older('first', 'lost')).toBe(false);
    });
  }

  it('takes an answer to an earlier request under the same key for no word of what came since', async () => {
    const w = world();
    await w.save('one', 'first');
    // As the server answers a key it has seen, whatever was saved since.
    await w.save('restored', 'one', { idempotencyKey: 'key' });
    expect(w.older('one', 'restored')).toBe(false);
    expect(w.older('first', 'one')).toBe(false);
  });

  it('lets a slow answer from before a save change nothing, and one from after it count', async () => {
    const w = world();
    await w.save('one', 'first');
    const old = w.slowly(w.load);
    await w.save('two', 'one');
    await old();
    expect(w.older('first', 'two')).toBe(true);
    // The save's own answer the slow one: what was named meanwhile went on top of it.
    const saved = w.slowly(() => w.save('three', 'two'));
    w.theirs('theirs');
    await w.load();
    await saved();
    expect(w.older('two', 'three')).toBe(false);
  });

  it('keeps each page’s drafts apart', async () => {
    const w = world();
    await w.save('one', 'first');
    w.order.named(PageId.parse('other'), id('theirs'));
    expect(w.older('first', 'one')).toBe(true);
    expect(w.order.isOlder(PageId.parse('other'), id('first'), id('one'))).toBe(false);
  });
});
