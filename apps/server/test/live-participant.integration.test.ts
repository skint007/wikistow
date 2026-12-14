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
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import { listenForTreeChanges } from '@wikistow/server';
import { draftOf } from './support/content.ts';
import { atFurtherJoin, send as sendLive, sharedPage } from './support/live.ts';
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

describe('a window reconnecting across a restore whose writer went (#999)', () => {
  /**
   * `ports`' stream, cut while `cut()` says so, and on opening again with
   * its replay held back `holdMs`: the lines before its first stored
   * message go at once, as the server sends the joins and head first.
   */
  function cutStream(ports: ParticipantPorts, cut: () => boolean, holdMs: number) {
    const send = ports.live?.fetch;
    if (!send) throw new Error('no live fetch');
    let opened = 0;
    ports.live = {
      ...ports.live,
      fetch: async (url, init) => {
        const stream = String(url).includes('/stream?');
        if (stream && cut()) throw new TypeError('offline');
        const response = await send(url, init);
        // The first stream is the join's own; the next opens again.
        if (!stream || opened++ === 0 || !response.body) return response;
        let held: Promise<void> | null = null;
        let rest = '';
        const lines = new TransformStream<Uint8Array, Uint8Array>({
          async transform(chunk, out) {
            rest += new TextDecoder().decode(chunk);
            const parts = rest.split('\n');
            rest = parts.pop() ?? '';
            for (const line of parts) {
              if (!held && line.startsWith('{"message"')) {
                held = new Promise((resolve) => setTimeout(resolve, holdMs));
              }
              if (held) await held;
              out.enqueue(new TextEncoder().encode(`${line}\n`));
            }
          },
          flush(out) {
            if (rest) out.enqueue(new TextEncoder().encode(rest));
          },
        });
        return new Response(response.body.pipeThrough(lines), {
          status: response.status,
          headers: response.headers,
        });
      },
    };
  }

  it('takes a gone writer’s restore from the replay, never folding it in', async () => {
    const { owner, page } = await sharedPage(t);
    await pages.publishPage(owner.ctx, page);
    const { publishedHead } = (await pages.loadPage(owner.ctx, page.pageId)).heads;
    if (!publishedHead) throw new Error('not published');
    const published = (await draftOf(owner.ctx, page)).payload.markdown;

    let cut = false;
    // Joined first, the saver, which would fold the restore in.
    const folds: unknown[] = [];
    const away = await join(owner, page, (ports) => {
      cutStream(ports, () => cut, 12_000);
      // Any fold grant it asks for.
      const api = ports.ctx.api;
      const call = ((route, ...args) => {
        const [input] = args as unknown as [{ body?: { fold?: unknown } }?];
        if ((route as unknown) === liveRoutes.sendMessages && input?.body?.fold) {
          folds.push(input.body.fold);
        }
        return api.call(route, ...args);
      }) as typeof api.call;
      ports.ctx = { ...ports.ctx, api: { ...api, call } };
    });
    const third = await join(owner, page);
    const restorer = await join(owner, page, (ports) => {
      // In process, a request body can't be `keepalive`, which leaving
      // sends; without it, the leave reaches the server.
      const send = ports.live?.fetch;
      if (!send) throw new Error('no live fetch');
      ports.live = {
        ...ports.live,
        fetch: (url, init) => send(url, init && { ...init, keepalive: false }),
      };
    });
    // The restorer's own typing, which its restore takes out: all the
    // restored draft claims is the restorer's, filed at once once it went.
    type(restorer, 'Typed.\n');
    for (const one of [away, third, restorer]) {
      await expect.poll(() => body(one), { timeout: 30_000 }).toBe(`${published}Typed.\n`);
    }
    await expect
      .poll(async () => (await draftOf(owner.ctx, page)).payload.markdown, { timeout: 30_000 })
      .toBe(`${published}Typed.\n`);
    await expect.poll(() => restorer.status().saved, { timeout: 30_000 }).toBe(true);

    // The saver's stream breaks; the restore goes out, and its writer leaves.
    cut = true;
    away.offline();
    const restored = await restorer.restoreThrough((input) =>
      pages.restorePublished(owner.ctx, page, publishedHead, input),
    );
    expect(restored).toBe(true);
    await expect.poll(() => body(third), { timeout: 30_000 }).toBe(published);
    expect(await restorer.leave()).toBe(true);
    // Listed as gone, the restorer's joins: the other two are all that are
    // present, the saver's still (its stream broke only now).
    const present = async () =>
      ((await liveOf(owner, page.pageId)).open?.joins ?? []).filter((one) => one.present).length;
    await expect.poll(present, { timeout: 20_000 }).toBe(2);

    // Back: the restore comes in its replay, after the joins list its writer gone.
    cut = false;
    await expect.poll(() => body(away), { timeout: 30_000 }).toBe(published);
    await expect.poll(() => away.status().saved, { timeout: 30_000 }).toBe(true);
    for (const one of [away, third]) expect(one.status().state).toEqual({ kind: 'live' });
    type(third, 'More.\n');
    await expect
      .poll(async () => (await draftOf(owner.ctx, page)).payload.markdown, { timeout: 30_000 })
      .toBe(`${published}More.\n`);
    for (const one of [away, third]) {
      await expect.poll(() => body(one), { timeout: 30_000 }).toBe(`${published}More.\n`);
      expect(one.status().state).toEqual({ kind: 'live' });
    }
    // It took the restore from the replay: it never asked to fold anything in.
    expect(folds).toEqual([]);
  }, 150_000);
});

describe('a window typing as a closed join’s draft goes out of step (#1000)', () => {
  /**
   * A survivor and a restorer, one of which types (`typedBy`), saved; the
   * restorer restores the publication, and its window closes without leaving
   * `closesAfter` ms after the save lands, or once it has sent a presence
   * that long after, before its change goes out. With
   * `hearsLate`, the survivor hears that a join went 15 s after the server
   * says so: its joins lapse as early as 15 s after it closed, their latest
   * presence 15 s before that, so even then it hears so only once the
   * restored draft is out of step by the 30 s rule, however late it opened
   * the draft. The survivor types a paragraph a second from 24 s to
   * `typesUntil` s after the save, across the moment the restored draft is
   * out of step by the 30 s rule and the one it hears the restorer's joins
   * went; it stays live, and folds the restore in beside its typing. With
   * `reconnects`, its stream breaks that many seconds after the save, and
   * opens again at once; or, with `untilGone`, it first hears nothing more on
   * it until the server lists the restorer's joins as gone. It types nothing
   * meanwhile.
   */
  async function typesAcross({
    closesAfter,
    closesOnPresence = false,
    typesUntil,
    typedBy = 'restorer',
    hearsLate = true,
    reconnects,
  }: {
    closesAfter: number;
    closesOnPresence?: boolean;
    typesUntil: number;
    typedBy?: 'restorer' | 'survivor';
    hearsLate?: boolean;
    reconnects?: { at: number; untilGone: boolean };
  }) {
    const { owner, lib } = await sharedPage(t);
    const page = lib.beside;
    await pages.publishPage(owner.ctx, page);
    const { publishedHead } = (await pages.loadPage(owner.ctx, page.pageId)).heads;
    if (!publishedHead) throw new Error('not published');
    const published = (await draftOf(owner.ctx, page)).payload.markdown;

    // Once the restore has landed, hears that a join went 15 s after the
    // server says so, as on a slow connection; and hears nothing while
    // `stalled`, a stream that has stopped without breaking.
    let landed = 0;
    let stalled = false;
    const survivor = await join(owner, page, (ports) => {
      const send = ports.live?.fetch;
      if (!send) throw new Error('no live fetch');
      ports.live = {
        ...ports.live,
        fetch: async (url, init) => {
          const response = await send(url, init);
          if (!String(url).includes('/stream?') || !response.body) return response;
          let rest = '';
          const lines = new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, out) {
              rest += new TextDecoder().decode(chunk);
              const parts = rest.split('\n');
              rest = parts.pop() ?? '';
              for (const line of parts) {
                if (stalled) continue;
                const bytes = new TextEncoder().encode(`${line}\n`);
                const departs = line.startsWith('{"joins"') && line.includes('"present":false');
                if (!hearsLate || !landed || !departs) {
                  out.enqueue(bytes);
                  continue;
                }
                // Every join it lists, as still present for now, so a join
                // it lists first still counts; as it is, 15 s on.
                out.enqueue(
                  new TextEncoder().encode(
                    `${line.replaceAll('"present":false', '"present":true')}\n`,
                  ),
                );
                setTimeout(() => {
                  try {
                    out.enqueue(bytes);
                  } catch {
                    // The stream closed meanwhile.
                  }
                }, 15_000);
              }
            },
          });
          return new Response(response.body.pipeThrough(lines), {
            status: response.status,
            headers: response.headers,
          });
        },
      };
    });
    // Closes without leaving: listed as gone only once its join lapses,
    // 30 s after its latest presence.
    let presenceAt = 0;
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
      const api = ports.ctx.api;
      const call = (async (route, ...args) => {
        const answer = await api.call(route, ...args);
        const [input] = args as unknown as [
          { body?: { messages?: { message: { kind: string } }[] } }?,
        ];
        if (
          (route as unknown) === liveRoutes.sendMessages &&
          input?.body?.messages?.some(({ message }) => message.kind === 'presence')
        ) {
          presenceAt = Date.now();
        }
        return answer;
      }) as typeof api.call;
      ports.ctx = { ...ports.ctx, api: { ...api, call } };
    });
    type(typedBy === 'restorer' ? restorer : survivor, 'Typed.\n');
    for (const one of [survivor, restorer]) {
      await expect.poll(() => body(one), { timeout: 30_000 }).toBe(`${published}Typed.\n`);
    }
    await expect
      .poll(async () => (await draftOf(owner.ctx, page)).payload.markdown, { timeout: 30_000 })
      .toBe(`${published}Typed.\n`);
    for (const one of [survivor, restorer]) {
      await expect.poll(() => one.status().saved, { timeout: 30_000 }).toBe(true);
    }
    // A wait: an app opens a new draft head at most every 10 s, which has no
    // signal; past that, the survivor opens the restored draft as it lands.
    await new Promise((resolve) => setTimeout(resolve, 11_000));
    const restored = await restorer.restoreThrough(async (input) => {
      const written = await pages.restorePublished(owner.ctx, page, publishedHead, input);
      landed = Date.now();
      await new Promise((resolve) => setTimeout(resolve, closesAfter));
      // A presence is due every 15 s.
      if (closesOnPresence) {
        await expect
          .poll(() => presenceAt, { timeout: 20_000 })
          .toBeGreaterThan(landed + closesAfter);
      }
      restorer.close();
      return written;
    });
    expect(restored).toBe(true);
    // Waits for the second to come: none of them has a signal.
    const until = (at: number) =>
      new Promise((resolve) => setTimeout(resolve, Math.max(0, landed + at * 1_000 - Date.now())));
    const typed: string[] = [];
    for (let at = 24; at <= typesUntil; at++) {
      await until(at);
      if (reconnects?.at === at) {
        if (reconnects.untilGone) {
          stalled = true;
          // The survivor alone is listed as present.
          await expect
            .poll(
              async () =>
                ((await liveOf(owner, page.pageId)).open?.joins ?? []).filter((one) => one.present)
                  .length,
              { timeout: 30_000 },
            )
            .toBe(1);
        }
        survivor.offline();
        stalled = false;
        continue;
      }
      const line = `\nLine ${at}.\n`;
      type(survivor, line);
      typed.push(line);
      expect(survivor.status().state).toEqual({ kind: 'live' });
    }
    // The restore is in, the survivor's typing beside it, all saved.
    const expected = `${published}${typed.join('')}`;
    await expect.poll(() => body(survivor), { timeout: 30_000 }).toBe(expected);
    await expect
      .poll(async () => (await draftOf(owner.ctx, page)).payload.markdown, { timeout: 30_000 })
      .toBe(expected);
    expect(survivor.status().state).toEqual({ kind: 'live' });
  }

  // Its joins are listed as gone 20 to 35 s after the save, which the
  // survivor hears at 35 to 50 s.
  it('waits for the join to be listed as gone, and folds the draft in', async () => {
    await typesAcross({ closesAfter: 5_000, typesUntil: 52 });
  }, 180_000);

  // Heard from up to 14 s after the save, and listed as gone 29 to 44 s
  // after it, which the survivor hears at 44 to 59 s.
  it('waits for a join heard from just before it closed', async () => {
    await typesAcross({ closesAfter: 14_000, typesUntil: 62 });
  }, 180_000);

  // The restorer closes once it has sent a presence 10 to 25 s after the
  // save, so its joins are listed as gone 40 to 57 s after it. The
  // survivor's stream opens again 33 s after the save, the stop held back,
  // while the restorer is still listed as present: the server sends that
  // presence again, from before it closed, which isn't hearing from it.
  it('waits on across a stream opened again, whose presences are from before', async () => {
    await typesAcross({
      closesAfter: 10_000,
      closesOnPresence: true,
      typesUntil: 60,
      hearsLate: false,
      reconnects: { at: 33, untilGone: false },
    });
  }, 180_000);

  // The restore deletes the survivor's typing beside a change of its own.
  // The restorer closes as above. The survivor hears nothing from 33 s after
  // the save, the stop held back, until the restorer is listed as gone; its
  // stream then opens again: those deletions count as the gone join's only
  // 30 s into the new stream (#995), and the restored draft is folded in then.
  it('folds in after a stream opened again a draft deleting the survivor’s typing', async () => {
    await typesAcross({
      closesAfter: 10_000,
      closesOnPresence: true,
      typesUntil: 100,
      typedBy: 'survivor',
      hearsLate: false,
      reconnects: { at: 33, untilGone: true },
    });
  }, 240_000);
});

describe('the person’s edit while a copy’s change goes in (#1001)', () => {
  /**
   * A window on a page whose body, saved, reads `xx`, and whose publication
   * reads `x`; `landed` runs as each of its saves lands.
   */
  async function onRun(landed = () => {}) {
    const { owner, page, shareId } = await sharedPage(t);
    const draft = await draftOf(owner.ctx, page);
    await pages.saveDraft(owner.ctx, {
      page,
      basedOn: draft.revisionId,
      payload: { ...draft.payload, markdown: 'x\n' },
    });
    await pages.publishPage(owner.ctx, page);
    const { publishedHead } = (await pages.loadPage(owner.ctx, page.pageId)).heads;
    if (!publishedHead) throw new Error('not published');
    // The copy's further join first sends after the copy is made.
    const hook = atFurtherJoin(owner);
    const mine = await join({ ...owner, ctx: hook.ctx }, page, (ports) => {
      const save = ports.saveDraft.bind(ports);
      ports.saveDraft = async (input) => {
        const result = await save(input);
        landed();
        return result;
      };
    });
    mine.edit((document) => changeText(document.text('body'), 'xx\n'));
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    // The person deletes the first x as the copy is saved.
    hook.arm(() => mine.edit((document) => document.text('body').delete(0, 1)));
    const settles = async () => {
      expect(hook.ran()).toBe(true);
      expect(body(mine)).toBe('x\n');
      await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
      expect((await draftOf(owner.ctx, page)).payload.markdown).toBe('x\n');
      expect(mine.status().state).toEqual({ kind: 'live' });
    };
    return { owner, page, shareId, publishedHead, hook, mine, settles };
  }

  it('keeps a restore and an edit meanwhile from deleting more than either meant', async () => {
    const { owner, page, publishedHead, mine, settles } = await onRun();
    // The restore deletes the second x.
    const restored = await mine.restoreThrough((input) =>
      pages.restorePublished(owner.ctx, page, publishedHead, input),
    );
    expect(restored).toBe(true);
    await settles();
  });

  it('keeps a file’s change and an edit meanwhile from deleting more than either meant', async () => {
    const { mine, settles } = await onRun();
    // The copy's change deletes the second x.
    expect(await mine.commitOwn((document) => document.text('body').delete(1, 1))).toBe(true);
    await settles();
  });

  it('tells each subscriber of every state in turn outside a put-back, as before', async () => {
    const { mine } = await onRun();
    // On an edit, one subscriber stops the session and then closes it.
    let acted = false;
    mine.subscribe(() => {
      if (acted || mine.status().state.kind !== 'live') return;
      acted = true;
      mine.regionIs({ kind: 'owner' });
      mine.close();
    });
    const heard: string[] = [];
    mine.subscribe((told) => heard.push(told.state.kind));
    mine.edit((document) => document.text('body').insert(0, 'A'));
    // The second is told of the edit, then the stop, then the close (#1105).
    expect(heard.slice(0, 3)).toEqual(['live', 'stopped', 'left']);
  });
  /**
   * The session stops as a copy's change goes in (#1076): `how`, as the
   * copy's save lands (`landed`, a change of the share starting), as a
   * listener hears of the change (`hears`), or as one is told just before
   * it goes in (`before`). What goes back still goes into the document it
   * stopped with, never sent, so settling writes one `x`.
   */
  async function stopsAsCopyGoesIn(
    copy: 'file' | 'restore',
    how: 'doubt' | 'region' | 'close',
    when: 'landed' | 'hears' | 'before',
  ) {
    let typed = false;
    let changing = false;
    // Its save landed: a further join's first, empty, change is heard before.
    let landed = false;
    const { owner, page, shareId, publishedHead, hook, mine } = await onRun(() => {
      if (!typed) return;
      landed = true;
      if (when === 'landed') changing = true;
    });
    const marks = owner.ctx.marks as { pending?: () => readonly unknown[] };
    marks.pending = () => (changing ? [{ spaceId: page.spaceId, shareId }] : []);
    let acted = false;
    const act = () => {
      if (acted || !landed) return;
      acted = true;
      if (how === 'doubt') changing = true;
      if (how === 'region') mine.regionIs({ kind: 'owner' });
      if (how === 'close') mine.close();
    };
    if (when === 'hears') mine.onChange((local) => !local && act());
    if (when === 'before') mine.onBeforeRemote(act);
    const heard: { kind: string; body: string }[] = [];
    mine.subscribe(() => {
      const { kind } = mine.status().state;
      if (kind !== 'live') heard.push({ kind, body: body(mine) });
    });
    hook.arm(() => {
      mine.edit((document) => document.text('body').delete(0, 1));
      typed = true;
    });
    const went =
      copy === 'file'
        ? await mine.commitOwn((document) => document.text('body').delete(1, 1))
        : await mine.restoreThrough(async (input) => {
            const written = await pages.restorePublished(owner.ctx, page, publishedHead, input);
            landed = typed;
            return written;
          });
    if (when === 'landed') acted = changing;
    expect(acted).toBe(true);
    if (how === 'doubt') {
      // Not stopped yet as it goes in: what goes back is sealed alone, never
      // sent as the session stops at the copy path's send (#1146).
      expect((await draftOf(owner.ctx, page)).payload.markdown).toBe('x\n');
      expect(body(mine)).toBe('x\n');
      expect(mine.settled()).toMatchObject({ payload: { markdown: 'x\n' }, saved: false });
      const taken = mine.putBack();
      expect(taken.seq).toBeGreaterThan(taken.outsideSeq);
      return { went, state: mine.status().state };
    }
    // Its save holds the copy's change; the document, what both meant.
    expect((await draftOf(owner.ctx, page)).payload.markdown).toBe('x\n');
    expect(body(mine)).toBe('x\n');
    expect(mine.putBack().unsealed).toBe(true);
    expect(mine.settled()).toMatchObject({ payload: { markdown: 'x\n' }, saved: false });
    expect(heard[0]).toEqual({ kind: mine.status().state.kind, body: 'x\n' });
    return { went, state: mine.status().state };
  }

  it('counts a deletion alone an editor writes once stopped as the person’s', async () => {
    const { owner, page } = await sharedPage(t);
    const draft = await draftOf(owner.ctx, page);
    await pages.saveDraft(owner.ctx, {
      page,
      basedOn: draft.revisionId,
      payload: { ...draft.payload, markdown: 'xx\n' },
    });
    const mine = await join(owner, page);
    mine.regionIs({ kind: 'owner' });
    expect((await mine.settle()).mine).toBe(false);
    // As an editor binding writes what it held, after the stop.
    mine.document.edit(() => mine.document.text('body').delete(0, 1), mine.localOrigin);
    expect(await mine.settle()).toMatchObject({ mine: true, saved: false });
    expect(mine.putBack().unsealed).toBe(true);
  });

  it('counts typing an editor writes into the document once closed as unsealed', async () => {
    const { mine } = await onRun();
    mine.close();
    expect(mine.putBack().unsealed).toBe(false);
    // As an editor binding writes what it held, after the close.
    mine.document.edit(() => mine.document.text('body').insert(0, 'A'), mine.localOrigin);
    expect(mine.putBack().unsealed).toBe(true);
    expect(mine.settled()).toMatchObject({ payload: { markdown: 'Axx\n' }, saved: false });
  });

  it('puts back while access is in doubt as a file’s change goes in, never sent once it stops (#1146)', async () => {
    expect(await stopsAsCopyGoesIn('file', 'doubt', 'landed')).toEqual({
      went: 'landed',
      state: {
        kind: 'stopped',
        why: 'A change of the share is waiting for its answer',
        saveOver: null,
        rejoin: true,
      },
    });
  });

  it('puts back while access is in doubt as a file’s change goes in, sent once the doubt clears (#1146)', async () => {
    // In doubt from the copy's save landing, once the person's edit is in,
    // until what goes back goes in.
    let typed = false;
    let raised = false;
    let changing = false;
    const { owner, page, shareId, hook, mine, settles } = await onRun(() => {
      // The copy's save, once: later saves land once it cleared.
      if (!typed || raised) return;
      raised = true;
      changing = true;
    });
    const marks = owner.ctx.marks as { pending?: () => readonly unknown[] };
    marks.pending = () => (changing ? [{ spaceId: page.spaceId, shareId }] : []);
    let heard = 0;
    mine.onChange((local) => {
      // The copy's change, then what goes back.
      if (!local && hook.ran() && ++heard === 2) changing = false;
    });
    hook.arm(() => {
      mine.edit((document) => document.text('body').delete(0, 1));
      typed = true;
    });
    expect(await mine.commitOwn((document) => document.text('body').delete(1, 1))).toBe(true);
    expect(heard).toBe(2);
    await settles();
  });

  it('puts back into the closed document when a listener closes the window as it hears a file’s change', async () => {
    const { state } = await stopsAsCopyGoesIn('file', 'close', 'hears');
    expect(state.kind).toBe('left');
  });

  it('puts back into the stopped document when a listener stops the session just before a restore goes in', async () => {
    const { went, state } = await stopsAsCopyGoesIn('restore', 'region', 'before');
    expect(went).toBe(true);
    expect(state.kind).toBe('stopped');
  });

  it('puts back into the closed document when a listener closes the window as it hears a restore', async () => {
    const { went, state } = await stopsAsCopyGoesIn('restore', 'close', 'hears');
    expect(went).toBe(true);
    expect(state.kind).toBe('left');
  });
});

describe('a further join’s send asked to wait as the session stops (#1074)', () => {
  /**
   * A window whose file change has its further join's first `kind` message
   * refused, as by a server asking it to slow down; as it waits to send it
   * again, the page moves to another region. `sent` lists the seq of each
   * such message sent.
   */
  async function refusedOnce(kind: 'update' | 'saved') {
    const { owner, page } = await sharedPage(t);
    const sent: number[] = [];
    let mine: LiveParticipant | null = null;
    let refused = false;
    mine = await join(owner, page, (ports) => {
      const api = ports.ctx.api;
      const call = ((route, ...args) => {
        const [input] = args as unknown as [
          { body?: { parent?: unknown; messages?: { message: { kind: string; seq: number } }[] } }?,
        ];
        const message = input?.body?.messages?.[0]?.message;
        if (
          (route as unknown) === liveRoutes.sendMessages &&
          input?.body?.parent &&
          message?.kind === kind &&
          message.seq > 1
        ) {
          sent.push(message.seq);
          if (!refused) {
            refused = true;
            setTimeout(() => mine?.regionIs({ kind: 'owner' }), 50);
            return Promise.reject(new ApiError(429, 'rate-limited', 'Too many'));
          }
        }
        return api.call(route, ...args);
      }) as typeof api.call;
      ports.ctx = { ...ports.ctx, api: { ...api, call } };
    });
    type(mine, 'Typed.\n');
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    const went = await mine.commitOwn((document) => document.text('body').insert(0, 'File. '));
    expect(mine.status().state).toEqual({
      kind: 'stopped',
      why: 'the page moved to another region',
      saveOver: null,
      rejoin: true,
    });
    return { went, sent };
  }

  it('never sends a change again after a stop that leaves access as it was', async () => {
    const { went, sent } = await refusedOnce('update');
    expect(went).toBe('landed');
    // Sent once, refused, and never again once stopped.
    expect(sent).toEqual([2]);
  });

  it('sends a Saved notice again after such a stop, as its change is in', async () => {
    const { went, sent } = await refusedOnce('saved');
    // Its further join still there: in process, the stopped window's leave
    // never reaches the server, as a `keepalive` body can't be sent.
    expect(went).toBe(true);
    expect(sent).toEqual([3, 3]);
  });
});

describe('a file’s change that only deletes, its save landed but never sent (#1073)', () => {
  it('is folded in by the window still there, which stays live', async () => {
    const { owner, page } = await sharedPage(t);
    // The filing window closes without leaving, as a crash does, once the
    // save taking out an `x` lands: before its change goes out.
    let filer: LiveParticipant | null = null;
    filer = await join(owner, page, (ports) => {
      const send = ports.live?.fetch;
      if (!send) throw new Error('no live fetch');
      ports.live = {
        ...ports.live,
        fetch: (url, init) =>
          String(url).endsWith('/leave')
            ? Promise.reject(new TypeError('closed'))
            : send(url, init),
      };
      const save = ports.saveDraft.bind(ports);
      ports.saveDraft = async (input) => {
        const saved = await save(input);
        if (input.payload.markdown.includes('[[x]]')) filer?.close();
        return saved;
      };
    });
    // The other window types the text the change deletes from.
    const other = await join(owner, page);
    type(other, '[[xx]]\n');
    const markdown = async () => (await draftOf(owner.ctx, page)).payload.markdown;
    await expect.poll(markdown, { timeout: 30_000 }).toContain('[[xx]]');
    for (const one of [filer, other]) {
      await expect.poll(() => body(one), { timeout: 30_000 }).toContain('[[xx]]');
      await expect.poll(() => one.status().saved, { timeout: 30_000 }).toBe(true);
    }
    const typed = body(other);

    expect(
      await filer.commitOwn((document) => {
        const text = document.text('body');
        text.delete(text.toJSON().indexOf('[[xx]]') + 2, 1);
      }),
    ).toBe('landed');
    // Folded in once the filer's join lapses, and saved, the session going on.
    const filed = typed.replace('[[xx]]', '[[x]]');
    await expect
      .poll(() => ({ body: body(other), state: other.status().state }), { timeout: 90_000 })
      .toEqual({ body: filed, state: { kind: 'live' } });
    await expect.poll(() => other.status().saved, { timeout: 30_000 }).toBe(true);
    expect(other.status().state).toEqual({ kind: 'live' });
    expect(await markdown()).toBe(filed);
  }, 150_000);
});

describe('a save from outside on a gone filer’s deletion-only draft (#1098)', () => {
  /**
   * The filing window closes without leaving, as a crash does, once the
   * save taking out an `x` lands: before its change goes out. Just then
   * the other window takes out the same `x` itself, `whileHead` runs while
   * the filer's draft is still the head, and a writer outside the session
   * saves on that draft. `more` joins further windows after the other.
   */
  async function filerGoes(
    more: (owner: Person, page: Page) => Promise<LiveParticipant[]> = async () => [],
    whileHead: (saved: RevisionId, owner: Person) => Promise<void> = async () => {},
  ) {
    const { owner, editor, page } = await sharedPage(t);
    let filer: LiveParticipant | null = null;
    let other: LiveParticipant | null = null;
    const outside: { save: Promise<unknown> | null } = { save: null };
    filer = await join(owner, page, (ports) => {
      const send = ports.live?.fetch;
      if (!send) throw new Error('no live fetch');
      ports.live = {
        ...ports.live,
        fetch: (url, init) =>
          String(url).endsWith('/leave')
            ? Promise.reject(new TypeError('closed'))
            : send(url, init),
      };
      const save = ports.saveDraft.bind(ports);
      ports.saveDraft = async (input) => {
        const saved = await save(input);
        if (input.payload.markdown.includes('[[x]]')) {
          filer?.close();
          other?.edit((document) => {
            const text = document.text('body');
            text.delete(text.toJSON().indexOf('[[xx]]') + 2, 1);
          });
          await whileHead(saved.revisionId, owner);
          outside.save = pages.saveDraft(editor.ctx, {
            page,
            basedOn: saved.revisionId,
            payload: { ...input.payload, markdown: `${input.payload.markdown}\nOutside.\n` },
          });
        }
        return saved;
      };
    });
    other = await join(owner, page);
    const others = await more(owner, page);
    // A paragraph between, so the outside writer's adds nothing beside the deletion.
    type(other, '[[xx]]\n\nMiddle.\n');
    const markdown = async () => (await draftOf(owner.ctx, page)).payload.markdown;
    await expect.poll(markdown, { timeout: 30_000 }).toContain('[[xx]]');
    for (const one of [filer, other, ...others]) {
      await expect.poll(() => body(one), { timeout: 30_000 }).toContain('[[xx]]');
      await expect.poll(() => one.status().saved, { timeout: 30_000 }).toBe(true);
    }
    const typed = body(other);
    expect(
      await filer.commitOwn((document) => {
        const text = document.text('body');
        text.delete(text.toJSON().indexOf('[[xx]]') + 2, 1);
      }),
    ).toBe('landed');
    expect(outside.save).not.toBeNull();
    await outside.save;
    const filed = `${typed.replace('[[xx]]', '[[x]]')}\nOutside.\n`;
    return { owner, editor, page, filer, other, others, markdown, filed };
  }

  it('folds it in on the draft beneath, the window still there staying live', async () => {
    // A third window, which follows the fold another saved.
    const { owner, editor, page, other, others, markdown, filed } = await filerGoes(
      async (owner, page) => [await join(owner, page)],
    );
    const [third] = others;
    // Folded in once the filer's join lapses, on the draft the filer's was
    // saved on, and saved, the session going on.
    await expect
      .poll(() => ({ body: body(other), state: other.status().state }), { timeout: 90_000 })
      .toEqual({ body: filed, state: { kind: 'live' } });
    await expect.poll(() => other.status().saved, { timeout: 30_000 }).toBe(true);
    expect(other.status().state).toEqual({ kind: 'live' });
    expect(await markdown()).toBe(filed);
    await expect
      .poll(() => ({ body: body(third!), state: third!.status().state }), { timeout: 30_000 })
      .toEqual({ body: filed, state: { kind: 'live' } });
    // A later save from outside is folded in too: no window takes the gone
    // filer's draft as a head the session's come back to.
    const head = await draftOf(owner.ctx, page);
    await pages.saveDraft(editor.ctx, {
      page,
      basedOn: head.revisionId,
      payload: { ...head.payload, markdown: `${head.payload.markdown}\nAgain.\n` },
    });
    const again = `${filed}\nAgain.\n`;
    for (const one of [other, third!]) {
      await expect
        .poll(() => ({ body: body(one), state: one.status().state }), { timeout: 60_000 })
        .toEqual({ body: again, state: { kind: 'live' } });
    }
  }, 240_000);

  it('waits while a grant of that draft may still be placed, and folds once it lapses', async () => {
    // A window that took a fold grant of the filer's draft while it was
    // head, and which folds nothing else: its grant may be placed late, so
    // nobody folds the outside save beneath it meanwhile.
    let holder: LiveParticipant | null = null;
    let granted: liveRoutes.Grant | null | undefined;
    const { owner, page, filer, other, filed } = await filerGoes(
      async (owner, page) => [
        (holder = await join(owner, page, (ports) => {
          const api = ports.ctx.api;
          const call = (async (route, ...args) => {
            const [input] = args as unknown as [{ body?: { parent?: unknown; fold?: unknown } }?];
            if ((route as unknown) === liveRoutes.sendMessages && input?.body?.fold) {
              throw new ApiError(409, 'stale-head', 'Only the draft head is folded in');
            }
            return api.call(route, ...args);
          }) as typeof api.call;
          ports.ctx = { ...ports.ctx, api: { ...api, call } };
        })),
      ],
      async (saved, owner) => {
        if (!holder) throw new Error('no holder');
        ({ grant: granted } = await sendLive(
          owner,
          { sessionId: holder.sessionId } as never,
          holder.ownJoin,
          [],
          { fold: saved },
        ));
      },
    );
    expect(granted).toMatchObject({ position: null, lapsed: false });
    const joinOf = async (joinId: string) =>
      (await liveOf(owner, page.pageId)).open?.joins.find((one) => one.joinId === joinId);
    await expect
      .poll(async () => (await joinOf(filer.ownJoin))?.present, { timeout: 90_000 })
      .toBe(false);
    // No signal tells that each window looked and held back: the others
    // look every 2 s, and without the grant would fold within that.
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    expect(body(other)).not.toContain('Outside.');
    expect(other.status().state).toEqual({ kind: 'live' });
    // The holder leaves: its grant lapses, and the fold goes in.
    holder!.close();
    await expect
      .poll(() => ({ body: body(other), state: other.status().state }), { timeout: 60_000 })
      .toEqual({ body: filed, state: { kind: 'live' } });
  }, 240_000);
});

describe('a local edit a Yjs observer makes as another’s change goes in (#1077)', () => {
  /**
   * A window whose body observer appends `new` as it first sees a change of
   * `origin`'s, and takes `putBack()` once that change is in, before
   * anything more is sent.
   */
  async function observing(origin: 'live-copy' | 'live-remote') {
    const { owner, page } = await sharedPage(t);
    const mine = await join(owner, page);
    type(mine, 'Typed.\n');
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    let taken: ReturnType<LiveParticipant['putBack']> | null = null;
    mine.document.text('body').observe((event) => {
      const seen = event.transaction.origin as { description?: string } | null;
      if (taken || seen?.description !== origin) return;
      mine.edit((document) => {
        const text = document.text('body');
        text.insert(text.length, 'new');
      });
      void Promise.resolve().then(() => (taken = mine.putBack()));
    });
    return { owner, page, mine, taken: () => taken };
  }

  it('counts it as the person’s own, never as the copy’s', async () => {
    const { mine, taken } = await observing('live-copy');
    expect(await mine.commitOwn((document) => document.text('body').insert(0, 'File. '))).toBe(
      true,
    );
    await expect.poll(taken).not.toBeNull();
    // Not sent yet: none of the latest draft, and waiting unsealed.
    expect(taken()?.outside?.markdown).not.toContain('new');
    expect(taken()?.unsealed).toBe(true);
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    expect(body(mine)).toMatch(/^File\. .*new$/s);
  });

  it('counts it as the person’s own, never as the other window’s', async () => {
    const { owner, page, mine, taken } = await observing('live-remote');
    const theirs = await join(owner, page);
    type(theirs, 'Theirs.\n');
    await expect.poll(taken, { timeout: 30_000 }).not.toBeNull();
    expect(taken()?.outside?.markdown).not.toContain('new');
    expect(taken()?.unsealed).toBe(true);
    await expect.poll(() => body(theirs), { timeout: 30_000 }).toBe(body(mine));
    expect(body(mine)).toContain('new');
  });
});

describe('a status subscriber that throws as the document changes (#1078)', () => {
  it('sends every edit when a status subscriber throws on each notice', async () => {
    const { owner, page } = await sharedPage(t);
    const mine = await join(owner, page);
    const theirs = await join(owner, page);
    mine.subscribe(() => {
      throw new Error('a subscriber’s own failure');
    });
    type(mine, 'One.\n');
    await expect.poll(() => body(theirs), { timeout: 30_000 }).toContain('One.');
    type(mine, 'Two.\n');
    await expect.poll(() => body(theirs), { timeout: 30_000 }).toContain('Two.');
    expect(mine.status().state).toEqual({ kind: 'live' });
  });
});

describe('a subscriber that closes as it hears the session stop (#1105)', () => {
  it('tells every later subscriber of the stop before the close', async () => {
    const { owner, page } = await sharedPage(t);
    const mine = await join(owner, page);
    const first: string[] = [];
    const again = (told: { state: { kind: string } }) => {
      first.push(told.state.kind);
      if (told.state.kind !== 'stopped') return;
      mine.close();
      // Subscribed again as it hears it: told of it once all the same.
      stop();
      stop = mine.subscribe(again);
    };
    let stop = mine.subscribe(again);
    const heard: string[] = [];
    mine.subscribe((told) => heard.push(told.state.kind));
    mine.regionIs({ kind: 'owner' });
    expect(first).toEqual(['stopped', 'left']);
    expect(heard).toEqual(['stopped', 'left']);
    expect(mine.status().state.kind).toBe('left');
  });

  it('tells every subscriber of a stop made as one hears an edit before the stop returns', async () => {
    const { owner, page } = await sharedPage(t);
    const mine = await join(owner, page);
    // As a draft session acts on a stop at once: what a later subscriber
    // heard by the time the stop returned.
    let byThen: string[] | null = null;
    mine.subscribe((told) => {
      if (byThen || told.state.kind !== 'live') return;
      mine.regionIs({ kind: 'owner' });
      byThen = [...heard];
    });
    const heard: string[] = [];
    mine.subscribe((told) => heard.push(told.state.kind));
    type(mine, 'One.\n');
    expect(byThen).toEqual(['live', 'stopped']);
  });
});

describe('recovery’s base after a peer types right after unsaved typing (#1100)', () => {
  it('says it may count the peer’s text as the person’s, so nothing merges from it on its own', async () => {
    const { owner, page } = await sharedPage(t);
    // Saves held from a point on, so no compared draft holds what is typed after it.
    let held = false;
    const holding = (ports: ParticipantPorts) => {
      const save = ports.saveDraft.bind(ports);
      ports.saveDraft = (input) => (held ? new Promise<never>(() => {}) : save(input));
    };
    const mine = await join(owner, page, holding);
    const theirs = await join(owner, page, holding);
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    const start = body(mine);
    held = true;
    // Sent, but in no compared draft.
    mine.edit((document) => document.text('body').insert(0, 'Hello'));
    await expect.poll(() => body(theirs), { timeout: 30_000 }).toBe(`Hello${start}`);
    // Elsewhere first: the base holds that as the peer's, and is sure.
    theirs.edit((document) =>
      document.text('body').insert(document.text('body').length, '\n\nEnd.'),
    );
    await expect.poll(() => body(mine), { timeout: 30_000 }).toBe(`Hello${start}\n\nEnd.`);
    expect(mine.putBack()).toMatchObject({
      uncertain: false,
      outside: expect.objectContaining({ markdown: `${start}\n\nEnd.` }),
    });
    // Put in right after the person's typing, so Yjs places it only beside that typing.
    theirs.edit((document) => document.text('body').insert(5, '\n\nPeer.\n\n'));
    await expect
      .poll(() => body(mine), { timeout: 30_000 })
      .toBe(`Hello\n\nPeer.\n\n${start}\n\nEnd.`);
    const taken = mine.putBack();
    expect(taken.seq).toBeGreaterThan(taken.outsideSeq);
    // The base lacks the peer's text, which would read as the person's: it says so.
    expect(taken.uncertain).toBe(true);
    expect(taken.outside?.markdown).toBe(`${start}\n\nEnd.`);
    // Into the session again: as uncertain without the person's typing, sure with it.
    expect(taken.inSession(taken.outsideSeq)).toBeNull();
    expect(taken.inSession(taken.seq)?.markdown).toBe(`Hello\n\nPeer.\n\n${start}\n\nEnd.`);
  });
});

describe('recovery’s base after a peer deletes what this window already deleted (#1099)', () => {
  it('holds the peer’s deletion though Yjs leaves it out of the change it placed', async () => {
    const { owner, page } = await sharedPage(t);
    const mine = await join(owner, page);
    const theirs = await join(owner, page);
    mine.edit((document) => document.text('body').insert(0, 'base'));
    await expect.poll(() => body(theirs), { timeout: 30_000 }).toMatch(/^base/);
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    const start = body(mine);
    let taken: ReturnType<LiveParticipant['putBack']> | null = null;
    let armed = false;
    mine.onBeforeRemote(() => {
      if (!armed) return;
      armed = false;
      // The same `a`, taken out here just before the peer's change goes in, never sent yet.
      mine.edit((document) => document.text('body').delete(1, 1));
      queueMicrotask(() => (taken = mine.putBack()));
    });
    armed = true;
    theirs.edit((document) => {
      const text = document.text('body');
      text.delete(1, 1);
      text.insert(4 - 1, ' peer');
    });
    await expect.poll(() => taken, { timeout: 30_000 }).not.toBeNull();
    const peer = `bse peer${start.slice(4)}`;
    expect(body(mine)).toBe(peer);
    // Of this window's own, only what the compared draft holds, not its
    // deletion; the peer's is there, as is its text.
    expect(taken!.outside?.markdown).toBe(peer);
  });
});

describe('a save from outside on an older session draft, the stream breaking (#1004)', () => {
  it('stops within 30 s though each stream breaks before its backlog is in', async () => {
    const { owner, page } = await sharedPage(t);
    const mine = await join(owner, page, (ports) => {
      // A stream that never marks its backlog's end: it counts as caught up
      // only 30 s after it opened, which a break every few seconds never reaches.
      const send = ports.live?.fetch;
      if (!send) throw new Error('no live fetch');
      ports.live = {
        ...ports.live,
        fetch: (url, init) => send(String(url).replace(/([?&])marks=1&?/, '$1'), init),
      };
    });
    const markdown = async () => (await draftOf(owner.ctx, page)).payload.markdown;
    const start = await markdown();
    type(mine, 'One.\n');
    await expect.poll(markdown, { timeout: 30_000 }).toBe(`${start}One.\n`);
    const older = await draftOf(owner.ctx, page);
    type(mine, 'Two.\n');
    await expect.poll(markdown, { timeout: 30_000 }).toBe(`${start}One.\nTwo.\n`);
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);

    const breaking = setInterval(() => mine.offline(), 4_000);
    try {
      mine.offline();
      // A server put back to the session's older draft, then a save from
      // outside on it: this window saw a later one as head.
      await t.db.execute(sql`
        update page_heads set draft_head = ${older.revisionId} where page_id = ${page.pageId}`);
      await pages.saveDraft(owner.ctx, {
        page,
        basedOn: older.revisionId,
        payload: { ...older.payload, markdown: `${start}One.\nOutside.\n` },
      });
      const savedAt = Date.now();
      await expect.poll(() => mine.status().state.kind, { timeout: 60_000 }).toBe('stopped');
      // Not at once, as the backlog may yet bring the last head's fold; but
      // 30 s from the first look, which a new draft head may take 10 s to reach.
      expect(Date.now() - savedAt).toBeGreaterThan(25_000);
      expect(Date.now() - savedAt).toBeLessThan(50_000);
      expect(mine.status().state).toMatchObject({
        why: 'the server served an older version of this page',
      });
    } finally {
      clearInterval(breaking);
    }
  }, 120_000);
});
