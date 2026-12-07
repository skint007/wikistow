// A live session's participant, through the real server: who a session's
// drafts say edited since the latest publication (#511), a file's change
// saved while another app saves (#492), and a newer format, which asks to
// update without ending the session (#504).
import { linkKey, linkTableOf, pageOperations as pages } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import {
  changeText,
  joinLive,
  LIVE_NAMESPACE,
  liveBinding,
  liveTransport,
  participantPorts,
  sealLiveMessage,
  startPageSession,
  type LiveParticipant,
  type ParticipantPorts,
} from '@wikistow/client/live';
import { liveRoutes, type PageId, type RevisionId, type SpaceId } from '@wikistow/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import { listenForTreeChanges } from '@wikistow/server';
import { draftOf } from './support/content.ts';
import { sharedPage } from './support/live.ts';
import { createTestApp, type TestApp } from './support/harness.ts';
import { type Person } from './support/sharing.ts';

let t: TestApp;
let listening: Awaited<ReturnType<typeof listenForTreeChanges>>;
const open: LiveParticipant[] = [];
beforeAll(async () => {
  t = await createTestApp();
  listening = await listenForTreeChanges(t.config.databaseUrl, () => {}, {
    onLive: (payload) => t.live.notified(payload),
  });
});
afterAll(async () => {
  for (const participant of open) participant.close();
  await listening.close();
  await t.drop();
});

type Page = { spaceId: SpaceId; pageId: PageId };

function portsOf(person: Person, page: Page, draft: Awaited<ReturnType<typeof draftOf>>) {
  return participantPorts(person.ctx, page, () => draft.region, {
    live: { fetch: person.browser.fetch },
  });
}

async function join(
  person: Person,
  page: Page,
  change: (ports: ParticipantPorts) => void = () => {},
) {
  const draft = await draftOf(person.ctx, page);
  const ports = portsOf(person, page, draft);
  change(ports);
  const joined = await joinLive(ports, draft);
  if (!('start' in joined)) throw new Error(`not joined: ${JSON.stringify(joined)}`);
  joined.start();
  open.push(joined);
  return joined;
}

const body = (participant: LiveParticipant) => participant.document.text('body').toJSON();

const type = (participant: LiveParticipant, text: string) =>
  participant.edit((document) => {
    const now = document.text('body').toJSON();
    changeText(document.text('body'), now + text);
  });

/** Who the draft head's `wikistow.live` says edited it. */
async function withOf(person: Person, page: Page) {
  const head = await draftOf(person.ctx, page);
  const live = head.payload.extensions[LIVE_NAMESPACE] as { with?: string[] } | undefined;
  return [...(live?.with ?? [])].sort();
}

/** Publish `draftHead` as `person`, only while it is the draft head. */
const publishAs = (person: Person, page: Page) => async (draftHead: RevisionId) => {
  const { heads } = await pages.loadPage(person.ctx, page.pageId);
  return pages.publishPage(person.ctx, page, {
    expected: { draftHead, publishedHead: heads.publishedHead },
  });
};

const liveOf = (person: Person, pageId: PageId) =>
  person.ctx.api.call(liveRoutes.getLive, { params: { pageId } });

describe('who edited since the latest publication (#511)', () => {
  it('names only those who typed since, after another app published', async () => {
    const { owner, editor, page } = await sharedPage(t);
    // The editor's app saves; the owner publishes.
    const theirs = await join(editor, page);
    const mine = await join(owner, page);
    await expect.poll(() => theirs.status().people.length).toBe(1);
    type(mine, ' before publishing');
    await mine.flush();
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    expect(await withOf(owner, page)).toEqual([owner.ctx.identity.public.id]);
    await mine.publish((draft) => publishAs(owner, page)(draft));

    type(theirs, ' after publishing');
    await theirs.flush();
    await expect.poll(() => body(mine)).toContain('after publishing');
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    expect((await draftOf(owner.ctx, page)).payload.markdown).toContain('after publishing');
    expect(await withOf(owner, page)).toEqual([editor.ctx.identity.public.id]);
  });

  it('names only those who typed since, after its own app published', async () => {
    const { owner, editor, page } = await sharedPage(t);
    // The owner's app saves and publishes.
    const mine = await join(owner, page);
    const theirs = await join(editor, page);
    await expect.poll(() => mine.status().people.length).toBe(1);
    type(mine, ' before publishing');
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    await mine.publish((draft) => publishAs(owner, page)(draft));

    type(theirs, ' after publishing');
    await theirs.flush();
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    expect(await withOf(owner, page)).toEqual([editor.ctx.identity.public.id]);
  });

  it('carries nobody from a draft published before the app joined', async () => {
    const { owner, editor, page } = await sharedPage(t);
    const mine = await join(owner, page);
    type(mine, ' before publishing');
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    expect(await withOf(owner, page)).toEqual([owner.ctx.identity.public.id]);
    // Published from outside the session, with nobody's publish to see.
    await pages.publishPage(owner.ctx, page);
    expect(await mine.leave()).toBe(true);

    const theirs = await join(editor, page);
    type(theirs, ' after publishing');
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    expect((await draftOf(owner.ctx, page)).payload.markdown).toContain('after publishing');
    expect(await withOf(owner, page)).toEqual([editor.ctx.identity.public.id]);
  });
});

describe('a file’s change while another app saves (#492)', () => {
  it('saves again on the new head when another app saved first', async () => {
    const { owner, editor, page } = await sharedPage(t);
    // The editor's app saves.
    const theirs = await join(editor, page);
    let raced = false;
    const mine = await join(owner, page, (ports) => {
      const save = ports.saveDraft.bind(ports);
      ports.saveDraft = async (input) => {
        if (!raced) {
          // Another app's save lands first, with typing on another line: this one meets `stale-head`.
          raced = true;
          theirs.edit((document) => document.text('body').insert(0, 'Typed meanwhile.\n'));
          expect(await theirs.saveNow()).toBe(true);
        }
        return save(input);
      };
    });
    await expect.poll(() => theirs.status().people.length).toBe(1);
    const target = `${body(mine)} ![photo](attachment:photo)`;
    expect(await mine.commitOwn({ texts: { body: target } })).toBe(true);
    expect(raced).toBe(true);
    const both = 'Typed meanwhile.\ndraft words ![photo](attachment:photo)';
    await expect.poll(() => body(theirs)).toBe(both);
    expect(body(mine)).toBe(both);
    expect((await draftOf(owner.ctx, page)).payload.markdown).toBe(both);
    expect(mine.status().state).toEqual({ kind: 'live' });
    expect(theirs.status().state).toEqual({ kind: 'live' });
  });

  it('never saves again over text another app changed meanwhile', async () => {
    const { owner, editor, page } = await sharedPage(t);
    const theirs = await join(editor, page);
    let raced = false;
    const mine = await join(owner, page, (ports) => {
      const save = ports.saveDraft.bind(ports);
      ports.saveDraft = async (input) => {
        if (!raced) {
          // Another app saves first, with typing inside the text this change replaces.
          raced = true;
          theirs.edit((document) => document.text('body').insert('draft wo'.length, 'X'));
          expect(await theirs.saveNow()).toBe(true);
        }
        return save(input);
      };
    });
    await expect.poll(() => theirs.status().people.length).toBe(1);
    expect(await mine.commitOwn({ texts: { body: 'draft pages' } })).toBe(false);
    expect(raced).toBe(true);
    await expect.poll(() => body(mine)).toBe('draft woXrds');
    expect(body(theirs)).toBe('draft woXrds');
    expect(mine.status().state).toEqual({ kind: 'live' });
  });

  it('never makes again a change another app made meanwhile', async () => {
    const { owner, editor, page } = await sharedPage(t);
    const theirs = await join(editor, page);
    let raced = false;
    const mine = await join(owner, page, (ports) => {
      const save = ports.saveDraft.bind(ports);
      ports.saveDraft = async (input) => {
        if (!raced) {
          // Another app makes the same insertion first, and saves it.
          raced = true;
          type(theirs, 's');
          expect(await theirs.saveNow()).toBe(true);
        }
        return save(input);
      };
    });
    await expect.poll(() => theirs.status().people.length).toBe(1);
    expect(await mine.commitOwn({ texts: { body: 'draft wordss' } })).toBe(false);
    expect(raced).toBe(true);
    await expect.poll(() => body(mine)).toBe('draft wordss');
    expect(body(theirs)).toBe('draft wordss');
  });
  it('never makes again a change another app made meanwhile beside an edit of its own', async () => {
    const { owner, editor, page } = await sharedPage(t);
    const theirs = await join(editor, page);
    let raced = false;
    const mine = await join(owner, page, (ports) => {
      const save = ports.saveDraft.bind(ports);
      ports.saveDraft = async (input) => {
        if (!raced) {
          // Another app makes the same insertion first, beside a change of its own, and saves it.
          raced = true;
          theirs.edit((document) => {
            const text = document.text('body');
            text.insert(text.length, 'Xs');
            text.delete(0, 1);
            text.insert(0, 'D');
          });
          expect(await theirs.saveNow()).toBe(true);
        }
        return save(input);
      };
    });
    await expect.poll(() => theirs.status().people.length).toBe(1);
    expect(await mine.commitOwn({ texts: { body: 'draft wordss' } })).toBe(false);
    expect(raced).toBe(true);
    await expect.poll(() => body(mine)).toBe('Draft wordsXs');
    expect(body(theirs)).toBe('Draft wordsXs');
  });

  it('never makes again a line another app inserted at its place meanwhile', async () => {
    const { owner, editor, page } = await sharedPage(t);
    const theirs = await join(editor, page);
    const line = '![photo](attachment:photo)\n';
    let armed = false;
    let raced = false;
    const mine = await join(owner, page, (ports) => {
      const save = ports.saveDraft.bind(ports);
      ports.saveDraft = async (input) => {
        if (armed && !raced) {
          // Another app inserts the same line first, where this one goes, and saves it.
          raced = true;
          theirs.edit((document) => document.text('body').insert('draft words\n'.length, line));
          expect(await theirs.saveNow()).toBe(true);
        }
        return save(input);
      };
    });
    await expect.poll(() => theirs.status().people.length).toBe(1);
    type(theirs, '\nlast line');
    await expect.poll(() => body(mine)).toBe('draft words\nlast line');
    const target = `draft words\n${line}last line`;
    armed = true;
    expect(await mine.commitOwn({ texts: { body: target } })).toBe(false);
    expect(raced).toBe(true);
    await expect.poll(() => body(mine)).toBe(target);
    expect(body(theirs)).toBe(target);
  });
});

describe('a newer format (#504)', () => {
  it('of `wikistow.live` asks to update and leaves the session open', async () => {
    const { owner, editor, page } = await sharedPage(t);
    const mine = await join(owner, page);
    const theirs = await join(editor, page);
    await expect.poll(() => mine.status().people.length).toBe(1);
    // A newer app saves the session's draft.
    const head = await draftOf(owner.ctx, page);
    await pages.saveDraft(owner.ctx, {
      page,
      basedOn: head.revisionId,
      payload: {
        ...head.payload,
        markdown: `${head.payload.markdown} from a newer app`,
        extensions: { ...head.payload.extensions, [LIVE_NAMESPACE]: { format: 2 } },
      },
    });
    for (const participant of [mine, theirs]) {
      await expect.poll(() => participant.status().state.kind, { timeout: 20_000 }).toBe('stopped');
      const { state } = participant.status();
      expect(state.kind === 'stopped' && state.why).toContain('Update the app to edit with others');
    }
    expect((await liveOf(owner, page.pageId)).open?.sessionId).toBe(mine.sessionId);
    // Joining again says to update, rather than joining it.
    const draft = await draftOf(editor.ctx, page);
    expect(await joinLive(portsOf(editor, page, draft), draft)).toEqual({ kind: 'update-app' });
  });

  it('of a Saved notice asks to update and leaves the session open', async () => {
    const { owner, editor, page } = await sharedPage(t);
    // A newer app's session, started as any app starts one.
    const draft = await draftOf(owner.ctx, page);
    const started = await startPageSession(owner.ctx, { page, ...draft });
    const theirs = await join(editor, page);
    const sessionId = started.opened.record.subjectId;
    expect(theirs.sessionId).toBe(sessionId);
    const content = new TextEncoder().encode(JSON.stringify({ format: { major: 2, minor: 0 } }));
    const saved = sealLiveMessage({
      sender: owner.ctx.identity,
      binding: liveBinding(started.opened),
      kind: 'saved',
      joinId: started.joinId,
      seq: 2,
      clock: started.document.state().vector.get(started.document.clientId) ?? 0,
      content,
    });
    await liveTransport(owner.ctx, sessionId, { fetch: owner.browser.fetch }).send({
      joinId: started.joinId,
      messages: [{ message: saved, covers: started.position }],
    });
    await expect.poll(() => theirs.status().state.kind, { timeout: 20_000 }).toBe('stopped');
    const { state } = theirs.status();
    expect(state.kind === 'stopped' && state.why).toContain('Update the app to edit with others');
    expect((await liveOf(owner, page.pageId)).open?.sessionId).toBe(sessionId);
  });
});

/**
 * `person` in a session on `page`, its further joins' requests never
 * answered once `stuck.now`, as by a stuck server: each given up only when
 * its signal aborts. `beat` resolves once a keep-present request (one with
 * no messages) is stuck, at `stuck.beganAt`, the fake clock's second.
 */
async function stuckFurther(person: Person, page: Page) {
  const stuck = { now: false, seconds: 0, beganAt: null as number | null, givenUp: 0 };
  let beating: () => void = () => {};
  const beat = new Promise<void>((resolve) => (beating = resolve));
  const mine = await join(person, page, (ports) => {
    const api = ports.ctx.api;
    const call = ((route, ...args) => {
      const [input, options] = args as [
        { body?: { messages?: unknown[]; parent?: unknown } }?,
        { signal?: AbortSignal }?,
      ];
      const body = input?.body;
      if ((route as unknown) !== liveRoutes.sendMessages || !body?.parent || !stuck.now)
        return api.call(route, ...args);
      if (body.messages?.length === 0) {
        stuck.beganAt ??= stuck.seconds;
        beating();
      }
      return new Promise((_, reject) => {
        const giveUp = () => {
          stuck.givenUp++;
          reject(new ApiError(0, 'network', 'The request was given up'));
        };
        if (options?.signal?.aborted) giveUp();
        else options?.signal?.addEventListener('abort', giveUp);
      });
    }) as typeof api.call;
    ports.ctx = { ...ports.ctx, api: { ...api, call } };
  });
  return { mine, stuck, beat };
}

/**
 * `run`'s outcome, on a fake clock moved a second at a time (`stuck.seconds`),
 * with real time between for the server's answers; null if it took two minutes.
 */
async function onFakeClock<T>(stuck: { seconds: number }, run: () => Promise<T>) {
  const realTimeout = globalThis.setTimeout;
  const answers = () => new Promise((next) => realTimeout(next, 25));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let outcome: { went: T } | null = null;
  try {
    void run().then((went) => (outcome = { went }));
    for (; stuck.seconds < 120 && outcome === null; stuck.seconds++) {
      await answers();
      await vi.advanceTimersByTimeAsync(1_000);
    }
  } finally {
    vi.useRealTimers();
  }
  return outcome as { went: T } | null;
}

describe('a restore through the session on a stuck server (#975)', () => {
  it('stops waiting on a keep-present request once its save can’t be told', async () => {
    const { owner, page } = await sharedPage(t);
    const { mine, stuck, beat } = await stuckFurther(owner, page);
    // The restore's save loses its answer, and its resend is given up,
    // while a keep-present request is stuck.
    const outcome = await onFakeClock(stuck, () =>
      mine.restoreThrough(async () => {
        stuck.now = true;
        await beat;
        throw new ApiError(0, 'network', 'The request was given up');
      }),
    );
    expect(stuck.beganAt).not.toBeNull();
    expect(outcome).toEqual({ went: false });
    // At once, the stuck request given up.
    expect(stuck.seconds - stuck.beganAt!).toBeLessThanOrEqual(2);
    expect(stuck.givenUp).toBe(1);
  });

  it('takes a restore found saved as done within a minute, though nothing more goes out', async () => {
    const { owner, page } = await sharedPage(t);
    const { publishedHead } = (await pages.loadPage(owner.ctx, page.pageId)).heads;
    if (!publishedHead) throw new Error('not published');
    const { mine, stuck, beat } = await stuckFurther(owner, page);
    let savedAt: number | null = null;
    const outcome = await onFakeClock(stuck, () =>
      mine.restoreThrough(async (input) => {
        stuck.now = true;
        await beat;
        const written = await pages.restorePublished(owner.ctx, page, publishedHead, input);
        savedAt = stuck.seconds;
        return written;
      }),
    );
    expect(stuck.beganAt).not.toBeNull();
    expect(outcome).toEqual({ went: true });
    // The stuck request, then the restored change, given up a minute after the save.
    expect(stuck.seconds - savedAt!).toBeLessThanOrEqual(62);
    expect(stuck.givenUp).toBeGreaterThanOrEqual(1);
    expect((await draftOf(owner.ctx, page)).payload.markdown).toBe('published words');
    // The session couldn't hear of it from this app, which edits outside it now.
    expect(mine.status().state.kind).toBe('stopped');
  });
});

describe('a restore through the session', () => {
  /**
   * An owner-region page whose publication links `[[Notes]]` to the first
   * of two pages titled Notes (in the owner region a publication keeps the
   * writer's choice), and `linked`, the page the draft head's table names.
   */
  async function notesPage() {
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
    expect(await linked()).toBe(first);
    return { owner, page, first, second, key, publishedHead, linked };
  }

  // A choice for a key no link uses, which the publication's table doesn't hold.
  const STRAY = 'stray';

  it('puts back the publication’s link choices, not the session’s (#969)', async () => {
    const { owner, page, first, second, key, publishedHead, linked } = await notesPage();
    // In the session, the link is pointed at the second, and saved.
    const mine = await join(owner, page);
    mine.change({
      entries: [
        { root: 'links', key, value: JSON.stringify(second) },
        { root: 'links', key: STRAY, value: JSON.stringify(second) },
      ],
    });
    await expect.poll(linked, { timeout: 30_000 }).toBe(second);
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);

    const restored = await mine.restoreThrough((input) =>
      pages.restorePublished(owner.ctx, page, publishedHead, input),
    );
    expect(restored).toBe(true);
    expect(await linked()).toBe(first);
    expect(mine.document.map('links').get(key)).toBe(JSON.stringify(first));
    expect(mine.document.map('links').has(STRAY)).toBe(false);
    // The next save from the session keeps the publication's choice.
    type(mine, 'More.\n');
    await expect.poll(() => body(mine)).toBe('See [[Notes]].\nMore.\n');
    await expect
      .poll(async () => (await draftOf(owner.ctx, page)).payload.markdown, { timeout: 30_000 })
      .toBe('See [[Notes]].\nMore.\n');
    expect(await linked()).toBe(first);
  });
});

describe('a restore whose change never reached the session (#986)', () => {
  /**
   * Two windows in a session on a page whose publication links `[[Notes]]`
   * to the first of the pages titled Notes; the restoring window, or the
   * other as `by` says, points it at the second (or nobody does), and one
   * types, all saved.
   * Then the restoring window restores the publication and closes once the
   * restore's save lands, before its change goes out; or, with `stays`, the
   * save's answer is held up until `release`, its window still there, and a
   * window of the same person closed before anyone typed.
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
    const restorer = await join(owner, page);
    const otherWindow = other ?? (await join(owner, page, otherPorts));
    if (stays) {
      // Gone before the draft the restore is saved on: it can't have saved the restore.
      const present = async () =>
        ((await liveOf(owner, page.pageId)).open?.joins ?? []).filter((one) => one.present).length;
      const before = await join(owner, page);
      // Live, so leaving tells the server at once.
      await expect.poll(present, { timeout: 30_000 }).toBe(3);
      await expect.poll(() => before.status().state.kind, { timeout: 30_000 }).toBe('live');
      expect(await before.leave()).toBe(true);
      // Listed as gone before anyone types, so every window hears that first:
      // at once, or, if its leave was lost, once its join lapses 30 s on.
      await expect.poll(present, { timeout: 45_000 }).toBe(2);
    }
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

  // The restore's change only deletes text a window still present typed: it
  // claims nothing of the restorer's own (#998).
  it('folds the restored draft in when it only deleted text the window still present typed', async () => {
    const s = await restoredUnsent(undefined, { picks: 'nobody', types: 'other' });
    // A third window, opened 10 s after the restore landed, counts its 30 s
    // from then: the fold reaches it while it still files the restored draft
    // as the session's, and the fold's change holds exactly its deletions.
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    const third = await join(s.owner, s.page);
    expect(body(third)).toBe('See [[Notes]].\nTyped.\n');
    await foldedAndEdited(s);
    expect(s.other.status().state).toEqual({ kind: 'live' });
    expect(await s.linked()).toBe(s.first);
    await expect.poll(() => body(third), { timeout: 30_000 }).toBe('See [[Notes]].\nMore.\n');
    await expect.poll(() => third.status().saved, { timeout: 30_000 }).toBe(true);
    expect(third.status().state).toEqual({ kind: 'live' });
    // A newcomer after the fold counts it, and stays. A wait: that a join
    // stays live has no signal, and 35 s outlasts the participant's 30 s.
    const late = await join(s.owner, s.page);
    expect(body(late)).toBe('See [[Notes]].\nMore.\n');
    await new Promise((resolve) => setTimeout(resolve, 35_000));
    expect(late.status().state).toEqual({ kind: 'live' });
    type(late, 'Later.\n');
    await expect
      .poll(async () => (await draftOf(s.owner.ctx, s.page)).payload.markdown, { timeout: 30_000 })
      .toBe('See [[Notes]].\nMore.\nLater.\n');
    for (const one of [s.other, third, late]) {
      expect(one.status().state).toEqual({ kind: 'live' });
    }
  }, 240_000);

  it('waits for a restore that only deleted text while its writer is still there', async () => {
    const s = await restoredUnsent(undefined, { picks: 'nobody', types: 'other' }, { stays: true });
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
