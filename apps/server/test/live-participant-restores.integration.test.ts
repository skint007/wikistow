// A restore through a live session whose window went before the others heard
// of it (#986). Apart from live-participant.integration.test.ts for its time:
// each test waits for the window to be listed as gone.
import { linkKey, linkTableOf, pageOperations as pages } from '@wikistow/client';
import type { ParticipantPorts } from '@wikistow/client/live';
import { liveRoutes } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { draftOf } from './support/content.ts';
import { body, join, liveOf, type } from './support/live-participant.ts';
import { t, withLiveServer } from './support/live-server.ts';
import { sharedPage } from './support/live.ts';

withLiveServer();

describe('a restore whose change never reached the session (#986)', () => {
  /**
   * Two windows in a session on a page whose publication links `[[Notes]]`
   * to the first of the pages titled Notes; the restoring window, or the
   * other as `by` says, points it at the second (or nobody does), and one
   * types, all saved.
   * Then the restoring window restores the publication and closes once the
   * restore's save lands, before its change goes out; or, with `stays`, the
   * save's answer is held up until `release`, its window still there.
   */
  async function restoredUnsent(
    otherPorts: (ports: ParticipantPorts) => void = () => {},
    by: { picks: 'restorer' | 'other' | 'nobody'; types: 'restorer' | 'other' } = {
      picks: 'restorer',
      types: 'restorer',
    },
    { stays = false }: { stays?: boolean } = {},
  ) {
    const { owner, lib } = await sharedPage(t);
    const page = lib.beside;
    const notes = async () => {
      const ref = {
        spaceId: lib.spaceId,
        pageId: await pages.createPage(owner.ctx, {
          spaceId: lib.spaceId,
          parentId: lib.above,
          title: 'Notes',
        }),
      };
      await pages.publishPage(owner.ctx, ref);
      return ref.pageId;
    };
    const first = await notes();
    const second = await notes();
    const third = await notes();
    const key = linkKey({ target: 'Notes' });
    const draft = await draftOf(owner.ctx, page);
    await pages.saveDraft(owner.ctx, {
      page,
      basedOn: draft.revisionId,
      payload: { ...draft.payload, markdown: 'See [[Notes]].\n' },
      linkChoices: new Map([[key, first]]),
    });
    await pages.publishPage(owner.ctx, page);
    const { publishedHead } = (await pages.loadPage(owner.ctx, page.pageId)).heads;
    if (!publishedHead) throw new Error('not published');
    const linked = async () => linkTableOf((await draftOf(owner.ctx, page)).payload).get(key);

    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    // With `stays`, the other window joins first, so it is the saver that would fold.
    const other = stays ? await join(owner, page, otherPorts) : null;
    // Its window closes without leaving, as a crash or a lost connection
    // does: listed as gone only once its join lapses, 30 s on.
    const restorer = await join(owner, page, (ports) => {
      const send = ports.live?.fetch;
      if (!send) throw new Error('no live fetch');
      ports.live = {
        ...ports.live,
        fetch: (url, init) =>
          String(url).endsWith('/leave')
            ? Promise.reject(new TypeError('closed'))
            : send(url, init),
      };
    });
    const otherWindow = other ?? (await join(owner, page, otherPorts));
    const window = { restorer, other: otherWindow };
    const picked = by.picks === 'nobody' ? first : second;
    if (by.picks !== 'nobody') {
      window[by.picks].change({ entries: [{ root: 'links', key, value: JSON.stringify(second) }] });
    }
    type(window[by.types], 'Typed.\n');
    // Both in the draft the restore goes on from, and in both windows.
    await expect.poll(linked, { timeout: 30_000 }).toBe(picked);
    await expect
      .poll(async () => (await draftOf(owner.ctx, page)).payload.markdown, { timeout: 30_000 })
      .toBe('See [[Notes]].\nTyped.\n');
    for (const one of [otherWindow, restorer]) {
      await expect.poll(() => body(one), { timeout: 30_000 }).toBe('See [[Notes]].\nTyped.\n');
      if (by.picks === 'nobody') continue;
      await expect
        .poll(() => one.document.map('links').get(key), { timeout: 30_000 })
        .toBe(JSON.stringify(second));
    }
    await expect.poll(() => restorer.status().saved, { timeout: 30_000 }).toBe(true);

    const restoring = restorer.restoreThrough(async (input) => {
      const written = await pages.restorePublished(owner.ctx, page, publishedHead, input);
      // Landed, its answer held up until `release`; or its window closes.
      if (stays) await held;
      else restorer.close();
      return written;
    });
    if (!stays) expect(await restoring).toBe(true);
    await expect.poll(linked, { timeout: 30_000 }).toBe(first);
    return {
      owner,
      page,
      other: otherWindow,
      restorer,
      restoring,
      release,
      key,
      first,
      second,
      third,
      linked,
    };
  }

  /** `other` folds the restored draft in, then makes a small edit, saved. */
  async function foldedAndEdited({
    owner,
    page,
    other,
  }: Awaited<ReturnType<typeof restoredUnsent>>) {
    await expect.poll(() => body(other), { timeout: 60_000 }).toBe('See [[Notes]].\n');
    type(other, 'More.\n');
    await expect
      .poll(async () => (await draftOf(owner.ctx, page)).payload.markdown, { timeout: 60_000 })
      .toBe('See [[Notes]].\nMore.\n');
  }

  it('takes the restore’s link choices in once another window folds the restored draft in', async () => {
    const s = await restoredUnsent();
    await foldedAndEdited(s);
    expect(await s.linked()).toBe(s.first);
    expect(s.other.document.map('links').get(s.key)).toBe(JSON.stringify(s.first));
  }, 150_000);

  it('keeps a choice made while the fold is under way', async () => {
    // Run as the other window's fold first sends from its further join.
    let onFold: (() => void) | null = null;
    const s = await restoredUnsent((ports) => {
      const api = ports.ctx.api;
      const call = ((route, ...args) => {
        const [input] = args as unknown as [{ body?: { parent?: unknown } }?];
        if ((route as unknown) === liveRoutes.sendMessages && input?.body?.parent && onFold) {
          const run = onFold;
          onFold = null;
          run();
        }
        return api.call(route, ...args);
      }) as typeof api.call;
      ports.ctx = { ...ports.ctx, api: { ...api, call } };
    });
    let picked = false;
    onFold = () => {
      s.other.change({ entries: [{ root: 'links', key: s.key, value: JSON.stringify(s.third) }] });
      picked = true;
    };
    await foldedAndEdited(s);
    expect(picked).toBe(true);
    expect(await s.linked()).toBe(s.third);
    expect(s.other.document.map('links').get(s.key)).toBe(JSON.stringify(s.third));
  }, 150_000);

  it('keeps a choice the session made after the restore’s base', async () => {
    const s = await restoredUnsent();
    // Before the restored draft is folded in, the other window points the link at a third page.
    s.other.change({ entries: [{ root: 'links', key: s.key, value: JSON.stringify(s.third) }] });
    await foldedAndEdited(s);
    expect(await s.linked()).toBe(s.third);
    expect(s.other.document.map('links').get(s.key)).toBe(JSON.stringify(s.third));
  }, 150_000);

  // The restore's change deletes what a window still present made: its
  // choice, or its text (#995).
  it('folds the restored draft in when the window still present made the choice it replaced', async () => {
    const s = await restoredUnsent(undefined, { picks: 'other', types: 'restorer' });
    await foldedAndEdited(s);
    expect(await s.linked()).toBe(s.first);
    expect(s.other.document.map('links').get(s.key)).toBe(JSON.stringify(s.first));
  }, 150_000);

  it('folds the restored draft in when the window still present typed the text it replaced', async () => {
    const s = await restoredUnsent(undefined, { picks: 'restorer', types: 'other' });
    await foldedAndEdited(s);
    expect(await s.linked()).toBe(s.first);
    expect(s.other.document.map('links').get(s.key)).toBe(JSON.stringify(s.first));
  }, 150_000);

  // The restore's change deletes only text a window still present typed, and
  // no choice changes (#998).
  it('folds the restored draft in when it only deleted text the window still present typed', async () => {
    const s = await restoredUnsent(undefined, { picks: 'nobody', types: 'other' });
    // A third window, opened 10 s after the restore landed, counts its 30 s
    // from then: the fold reaches it while it still files the restored draft
    // as the session's, and the fold's change holds exactly its deletions.
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    const third = await join(s.owner, s.page);
    expect(body(third)).toBe('See [[Notes]].\nTyped.\n');
    // Folded in, and counted as saved by both before anyone types on.
    for (const one of [s.other, third]) {
      await expect.poll(() => body(one), { timeout: 60_000 }).toBe('See [[Notes]].\n');
      await expect.poll(() => one.status().saved, { timeout: 30_000 }).toBe(true);
    }
    expect(await s.linked()).toBe(s.first);
    // A newcomer after the fold counts it too, and stays. A wait: that a join
    // stays live has no signal, and 35 s outlasts the participant's 30 s.
    const late = await join(s.owner, s.page);
    expect(body(late)).toBe('See [[Notes]].\n');
    await expect.poll(() => late.status().saved, { timeout: 30_000 }).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 35_000));
    type(late, 'Later.\n');
    await expect
      .poll(async () => (await draftOf(s.owner.ctx, s.page)).payload.markdown, { timeout: 30_000 })
      .toBe('See [[Notes]].\nLater.\n');
    for (const one of [s.other, third, late]) {
      await expect.poll(() => body(one), { timeout: 30_000 }).toBe('See [[Notes]].\nLater.\n');
      expect(one.status().state).toEqual({ kind: 'live' });
    }
  }, 240_000);

  // A third window counts the fold of the restored draft it filed as head (#1004).
  it('folds a save from outside in after a third window counted the restore’s fold', async () => {
    const s = await restoredUnsent(
      (ports) => {
        // In process, a request body can't be `keepalive`, which leaving
        // sends; without it, the leave reaches the server.
        const send = ports.live?.fetch;
        if (!send) throw new Error('no live fetch');
        ports.live = {
          ...ports.live,
          fetch: (url, init) => send(url, init && { ...init, keepalive: false }),
        };
      },
      { picks: 'nobody', types: 'other' },
    );
    // Opened 10 s after the restore landed, it files the restored draft as
    // the session's, and head, when the saver's fold reaches it.
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    const third = await join(s.owner, s.page);
    expect(body(third)).toBe('See [[Notes]].\nTyped.\n');
    for (const one of [s.other, third]) {
      await expect.poll(() => body(one), { timeout: 60_000 }).toBe('See [[Notes]].\n');
      await expect.poll(() => one.status().saved, { timeout: 30_000 }).toBe(true);
    }
    // The saver goes: the third window folds what comes from outside.
    expect(await s.other.leave()).toBe(true);
    const present = async () =>
      ((await liveOf(s.owner, s.page.pageId)).open?.joins ?? []).filter((one) => one.present)
        .length;
    await expect.poll(present, { timeout: 20_000 }).toBe(1);
    const markdown = async () => (await draftOf(s.owner.ctx, s.page)).payload.markdown;
    // An ordinary save, then one from outside on top of it.
    type(third, 'More.\n');
    await expect.poll(markdown, { timeout: 30_000 }).toBe('See [[Notes]].\nMore.\n');
    await expect.poll(() => third.status().saved, { timeout: 30_000 }).toBe(true);
    const head = await draftOf(s.owner.ctx, s.page);
    // A head to put typing back onto, not a rollback.
    expect((await third.headDraft())?.revisionId).toBe(head.revisionId);
    await pages.saveDraft(s.owner.ctx, {
      page: s.page,
      basedOn: head.revisionId,
      payload: { ...head.payload, markdown: `${head.payload.markdown}Outside.\n` },
    });
    await expect
      .poll(() => body(third), { timeout: 60_000 })
      .toBe('See [[Notes]].\nMore.\nOutside.\n');
    await expect.poll(() => third.status().saved, { timeout: 30_000 }).toBe(true);
    expect(third.status().state).toEqual({ kind: 'live' });
    expect(await s.linked()).toBe(s.first);
  }, 240_000);

  it('waits for a restore that only deleted text while its writer is still there', async () => {
    const s = await restoredUnsent(undefined, { picks: 'nobody', types: 'other' }, { stays: true });
    // The restored draft is head, which the other window doesn't hold yet.
    await expect.poll(() => s.other.status().saved, { timeout: 30_000 }).toBe(false);
    // A wait: a fold that never comes has no signal. 40 s outlasts the 30 s
    // after which a draft is out of step, and so a fold of it.
    await new Promise((resolve) => setTimeout(resolve, 40_000));
    expect(body(s.other)).toBe('See [[Notes]].\nTyped.\n');
    expect(s.other.status().state).toEqual({ kind: 'live' });
    s.release();
    expect(await s.restoring).toBe(true);
    await expect.poll(() => body(s.other), { timeout: 30_000 }).toBe('See [[Notes]].\n');
    await expect.poll(() => s.other.status().saved, { timeout: 30_000 }).toBe(true);
    expect(s.other.status().state).toEqual({ kind: 'live' });
    expect(s.restorer.status().state).toEqual({ kind: 'live' });
  }, 180_000);
});
