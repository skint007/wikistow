// Writers outside a live session (ADR 0015 decision 8, step 7): a draft
// saved from outside while people edit is folded into the session by its
// saver, through the server's fold grant, with the session's text kept
// where both changed one part and a note for Review.
import {
  agentTools,
  createApiClient,
  moveOperations as moves,
  pageMerge,
  pageOperations as pages,
  withoutLinkTable,
} from '@wikistow/client';
import {
  changeText,
  joinLive,
  LivePublishStopped,
  participantPorts,
  sessionState,
  type LiveParticipant,
  withoutLive,
  type ParticipantPorts,
} from '@wikistow/client/live';
import {
  liveRoutes,
  pageRoutes,
  type PageId,
  type RevisionId,
  type SpaceId,
} from '@wikistow/contracts';
import { ApiError } from '@wikistow/client/api';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { listenForTreeChanges } from '@wikistow/server';
import { draftOf } from './support/content.ts';
import { atFurtherJoin, sharedPage } from './support/live.ts';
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

/** Saves held back until `release`, so a save from outside lands first. */
function gate() {
  let release = () => {};
  const open = new Promise<void>((resolve) => (release = resolve));
  return { open, release };
}

async function join(
  person: Person,
  page: Page,
  {
    held,
    landed,
    ctx = person.ctx,
    leaves = false,
    ports: change = () => {},
  }: {
    held?: Promise<void>;
    landed?: () => void;
    ctx?: Person['ctx'];
    /** Whether its leave reaches the server: in process, a `keepalive` body can't be sent. */
    leaves?: boolean;
    /** A change to its ports, made before it joins. */
    ports?: (ports: ParticipantPorts) => void;
  } = {},
) {
  const draft = await draftOf(person.ctx, page);
  const send = person.browser.fetch;
  const ports = participantPorts(ctx, page, () => draft.region, {
    live: {
      fetch: leaves ? (url, init) => send(url, init && { ...init, keepalive: false }) : send,
    },
  });
  if (held || landed) {
    const save = ports.saveDraft.bind(ports);
    ports.saveDraft = async (input) => {
      await held;
      const result = await save(input);
      landed?.();
      return result;
    };
  }
  change(ports);
  const joined = await joinLive(ports, draft);
  if (!('start' in joined)) throw new Error(`not joined: ${JSON.stringify(joined)}`);
  joined.start();
  open.push(joined);
  return joined;
}

const body = (participant: LiveParticipant) => participant.document.text('body').toJSON();

/** A payload's size as a version's limit counts it: its JSON, in UTF-8 bytes. */
const size = (payload: object) => new TextEncoder().encode(JSON.stringify(payload)).length;

const setBody = (participant: LiveParticipant, text: string) =>
  participant.edit((document) => changeText(document.text('body'), text));

/** A save from outside the session, as the CLI or an agent makes one: on the head, as it is. */
async function saveOutside(person: Person, page: Page, markdown: (now: string) => string) {
  const head = await draftOf(person.ctx, page);
  const written = await pages.saveDraft(person.ctx, {
    page,
    basedOn: head.revisionId,
    payload: { ...head.payload, markdown: markdown(head.payload.markdown) },
  });
  return written.revisionId;
}

describe('a draft saved from outside a live session', () => {
  it('is folded in, and nobody leaves the session', async () => {
    const { owner, editor, page } = await sharedPage(t);
    const mine = await join(owner, page);
    const theirs = await join(editor, page);
    setBody(mine, 'Inside.\n\ndraft words\n');
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);

    const outside = await saveOutside(owner, page, (now) => `${now}\nFrom outside.\n`);
    await expect.poll(() => body(mine), { timeout: 30_000 }).toContain('From outside.');
    await expect.poll(() => body(theirs), { timeout: 30_000 }).toBe(body(mine));
    expect(body(mine)).toMatch(/^Inside\.\n\ndraft words\n+From outside\.\n$/);
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    expect(mine.status().state).toEqual({ kind: 'live' });
    expect(theirs.status().state).toEqual({ kind: 'live' });
    // Nothing overlapped: no note.
    expect(mine.status().notes).toEqual([]);
    // The head is the outsider's draft itself, or a session draft on top of it.
    const head = await draftOf(editor.ctx, page);
    expect(head.payload.markdown).toBe(body(mine));
    if (head.revisionId !== outside) {
      expect(sessionState(head.payload, head.revisionId, mine.sessionId)).not.toBeNull();
    }

    // Typing goes on in the session as before.
    setBody(theirs, `${body(theirs)}After.\n`);
    await expect.poll(() => body(mine)).toContain('After.');
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
  });

  it('a newcomer counts a fold placed without a save, and saves on top of it', async () => {
    const { owner, editor, page } = await sharedPage(t);
    const mine = await join(owner, page);
    const theirs = await join(editor, page);
    await expect.poll(() => mine.status().people.length).toBe(1);
    const outside = await saveOutside(editor, page, (now) => `${now}\n\nAdded outside.\n`);
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    await expect.poll(() => body(theirs), { timeout: 30_000 }).toContain('Added outside.');
    expect((await draftOf(owner.ctx, page)).revisionId).toBe(outside);
    const late = await join(owner, page);
    expect(body(late)).toBe(body(theirs));
    await mine.leave();
    await theirs.leave();
    setBody(late, `${body(late)}Late.\n`);
    await expect.poll(() => late.status().saved, { timeout: 40_000 }).toBe(true);
    expect((await draftOf(owner.ctx, page)).payload.markdown).toContain('Late.');
  });

  it('folds in a session draft whose writer went without sending what it holds', async () => {
    const { owner, editor, page } = await sharedPage(t);
    let crash = () => {};
    const mine = await join(owner, page, { landed: () => crash() });
    const theirs = await join(editor, page);
    await expect.poll(() => mine.status().people.length).toBe(1);
    // Its save lands, and the app is gone before it sends the change: the
    // draft holds it all the same (#522).
    crash = () => mine.close();
    expect(await mine.commitOwn({ texts: { body: `${body(mine)}\n\nSaved, never sent.\n` } })).toBe(
      'landed',
    );
    await expect.poll(() => body(theirs), { timeout: 60_000 }).toContain('Saved, never sent.');
    expect(theirs.status().state).toEqual({ kind: 'live' });
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    const settled = await draftOf(editor.ctx, page);
    expect(settled.payload.markdown).toContain('Saved, never sent.');
    // Folded once, and then quiet: no more saves while nobody types. A wait,
    // as a save that must not come has no signal, and the live participant's
    // timers take no clock: 4 s outlasts its fold and save pauses.
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    expect((await draftOf(editor.ctx, page)).revisionId).toBe(settled.revisionId);
  });

  it('settles on its own file draft when the file’s change can’t be sent', async () => {
    const { owner, editor, page } = await sharedPage(t);
    // Once its save lands, the server refuses what the app sends (#522).
    let refuse = false;
    const api = createApiClient({
      fetch: (input, init) =>
        refuse && String(input).endsWith('/messages')
          ? Promise.resolve(
              Response.json(
                { error: { code: 'not-found', message: 'Not found' } },
                { status: 404 },
              ),
            )
          : owner.browser.fetch(input, init),
    });
    const mine = await join(owner, page, {
      landed: () => (refuse = true),
      ctx: { ...owner.ctx, api },
    });
    const theirs = await join(editor, page);
    await expect.poll(() => mine.status().people.length).toBe(1);
    expect(await mine.commitOwn({ texts: { body: `${body(mine)}\n\nSaved, not sent.\n` } })).toBe(
      'landed',
    );
    expect(mine.status().state.kind).toBe('stopped');
    // It goes on from that draft, which it holds, never from the head before it.
    const landed = await draftOf(owner.ctx, page);
    expect(landed.payload.markdown).toContain('Saved, not sent.');
    const settled = await mine.settle();
    expect(settled.base?.revisionId).toBe(landed.revisionId);
    expect(settled.atHead).toBe(true);
    expect(settled.payload?.markdown).toContain('Saved, not sent.');
    await theirs.leave();
  });

  it('the app that folded a gone writer’s draft can leave and join again', async () => {
    const { owner, editor, page } = await sharedPage(t);
    let crash = () => {};
    const mine = await join(owner, page, { landed: () => crash() });
    let theirs = await join(editor, page);
    await expect.poll(() => mine.status().people.length).toBe(1);
    // A save of the session first, so the draft the crash builds on is one of its own.
    setBody(mine, `${body(mine)}\n\nSaved first.\n`);
    await expect
      .poll(async () => (await draftOf(editor.ctx, page)).payload.markdown, { timeout: 30_000 })
      .toContain('Saved first.');
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    crash = () => mine.close();
    await mine.commitOwn({ texts: { body: `${body(mine)}\n\nNever sent.\n` } });
    await expect.poll(() => body(theirs), { timeout: 60_000 }).toContain('Never sent.');
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    await theirs.leave();
    theirs = await join(editor, page);
    expect(body(theirs)).toContain('Never sent.');
    // A wait: that the join stays live has no signal, and the participant's
    // timers take no clock. 6 s lets those a join starts run.
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    expect(theirs.status().state).toEqual({ kind: 'live' });
    setBody(theirs, `${body(theirs)}Back.\n`);
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
  }, 180_000);

  it('a newcomer after a gone writer’s draft was folded stays in the session', async () => {
    const { owner, editor, page } = await sharedPage(t);
    let crash = () => {};
    const mine = await join(owner, page, { landed: () => crash() });
    const theirs = await join(editor, page);
    await expect.poll(() => mine.status().people.length).toBe(1);
    crash = () => mine.close();
    await mine.commitOwn({ texts: { body: `${body(mine)}\n\nNever sent.\n` } });
    await expect.poll(() => body(theirs), { timeout: 60_000 }).toContain('Never sent.');
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    const late = await join(owner, page);
    expect(body(late)).toBe(body(theirs));
    // A wait: that the join stays live has no signal, and the participant's
    // timers take no clock. 35 s outlasts its 30 s hold.
    await new Promise((resolve) => setTimeout(resolve, 35_000));
    expect(JSON.stringify(late.status().state)).toBe(JSON.stringify({ kind: 'live' }));
    setBody(late, `${body(late)}Later.\n`);
    await expect.poll(() => late.status().saved, { timeout: 30_000 }).toBe(true);
  }, 180_000);

  it('folds in a gone writer’s draft that deleted text a window still present typed (#995)', async () => {
    const { owner, editor, page } = await sharedPage(t);
    let crash = () => {};
    const mine = await join(owner, page, { landed: () => crash() });
    const theirs = await join(editor, page);
    await expect.poll(() => mine.status().people.length).toBe(1);
    setBody(theirs, `${body(theirs)}\n\nTheirs.\n`);
    await expect.poll(() => body(mine), { timeout: 30_000 }).toBe(body(theirs));
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    // Its draft deletes the other window's line, and it goes before sending that.
    crash = () => mine.close();
    const left = `${body(mine).replace('Theirs.\n', '')}Never sent.\n`;
    expect(await mine.commitOwn({ texts: { body: left } })).toBe('landed');
    await expect.poll(() => body(theirs), { timeout: 90_000 }).toBe(left);
    expect(theirs.status().state).toEqual({ kind: 'live' });
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    expect((await draftOf(editor.ctx, page)).payload.markdown).toBe(left);
    // A newcomer counts that fold, and stays.
    const late = await join(owner, page);
    expect(body(late)).toBe(left);
    // A wait: that the join stays live has no signal, and the participant's
    // timers take no clock. 35 s outlasts its 30 s hold.
    await new Promise((resolve) => setTimeout(resolve, 35_000));
    expect(JSON.stringify(late.status().state)).toBe(JSON.stringify({ kind: 'live' }));
    setBody(late, `${body(late)}Later.\n`);
    await expect.poll(() => late.status().saved, { timeout: 30_000 }).toBe(true);
    expect(theirs.status().state).toEqual({ kind: 'live' });
  }, 240_000);

  for (const seen of ['seen as head', 'never seen as head'] as const) {
    it(`a window that opened a gone writer’s draft later folds a save from outside after another’s saved fold of it, that save ${seen} (#1203)`, async () => {
      const { owner, editor, page } = await sharedPage(t);
      // The saver, which folds; the writer, which goes; and a slower window.
      const theirs = await join(editor, page, { leaves: true });
      let crash = () => {};
      // Its leave reaches the server, so it is listed gone at once.
      const mine = await join(owner, page, { landed: () => crash(), leaves: true });
      let slow = false;
      let gone: RevisionId | null = null;
      let release = () => {};
      const released = new Promise<void>((resolve) => (release = resolve));
      let held = false;
      const late = await join(owner, page, {
        ports: (ports) => {
          const openDraft = ports.openDraft.bind(ports);
          ports.openDraft = async (revision) => {
            // It opens the gone writer's draft 12 s after the saver does, so
            // its own 30 s rule for that draft ends after the saver's fold.
            // A wait, as nothing the test can see marks a window's opening.
            if (slow) {
              slow = false;
              await new Promise((resolve) => setTimeout(resolve, 12_000));
            }
            const opened = await openDraft(revision);
            // The saver's save on its fold, read only once a save from
            // outside is on it: never seen as head.
            if (seen === 'never seen as head' && gone && opened.basedOn === gone && !held) {
              held = true;
              await released;
            }
            return opened;
          };
        },
      });
      await expect.poll(() => theirs.status().people.length).toBe(1);
      await expect.poll(() => late.status().people.length).toBe(1);
      setBody(theirs, `${body(theirs)}\n\nTheirs.\n`);
      await expect.poll(() => body(mine), { timeout: 30_000 }).toBe(body(theirs));
      await expect.poll(() => body(late), { timeout: 30_000 }).toBe(body(theirs));
      for (const window of [theirs, mine, late]) {
        await expect.poll(() => window.status().saved, { timeout: 30_000 }).toBe(true);
      }
      // Its draft deletes the saver's line, and it goes before sending that.
      crash = () => mine.close();
      slow = true;
      const left = `${body(mine).replace('Theirs.\n', '')}Never sent.\n`;
      expect(await mine.commitOwn({ texts: { body: left } })).toBe('landed');
      gone = (await draftOf(owner.ctx, page)).revisionId;
      // The saver types apart from it, so its fold saves a draft of the session on it.
      setBody(theirs, `Saver.\n\n${body(theirs)}`);
      await expect.poll(() => body(theirs), { timeout: 90_000 }).toContain('Never sent.');
      await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
      await expect.poll(() => body(late), { timeout: 30_000 }).toBe(body(theirs));
      if (seen === 'seen as head') {
        // The slower window took the saver's save on the fold as its head,
        // which it held back against the gone writer's draft on `main`.
        const saved = (await draftOf(owner.ctx, page)).revisionId;
        await expect
          .poll(async () => (await late.headDraft())?.revisionId, { timeout: 60_000 })
          .toBe(saved);
      }
      await theirs.leave();
      // A save from outside on the saver's: the slower window, alone now, folds it in.
      const outside = await saveOutside(editor, page, (now) => `${now}\nOutside.\n`);
      if (seen === 'never seen as head') {
        await expect.poll(() => late.status().head, { timeout: 30_000 }).toBe(outside);
        await expect.poll(() => held, { timeout: 60_000 }).toBe(true);
      }
      release();
      await expect.poll(() => body(late), { timeout: 90_000 }).toContain('Outside.');
      expect(late.status().state).toEqual({ kind: 'live' });
      await expect.poll(() => late.status().saved, { timeout: 30_000 }).toBe(true);
    }, 240_000);
  }

  it('folds in a saved fold that only deleted text, its writer gone before sending it (#1073)', async () => {
    const { owner, editor, page } = await sharedPage(t);
    // The saver holds its autosave of the other window's latest typing, so
    // the fold saves; and it goes once the fold's save lands, before sending
    // the fold's change, which only deletes.
    let mine: LiveParticipant | null = null;
    let typedMore = false;
    mine = await join(owner, page, {
      ports: (ports) => {
        const save = ports.saveDraft.bind(ports);
        ports.saveDraft = async (input) => {
          const { markdown } = input.payload;
          if (typedMore && markdown.includes('Theirs.')) await new Promise(() => {});
          const saved = await save(input);
          if (typedMore && !markdown.includes('Theirs.')) mine?.close();
          return saved;
        };
      },
    });
    const theirs = await join(editor, page);
    await expect.poll(() => mine.status().people.length).toBe(1);
    setBody(theirs, `${body(theirs)}\n\nTheirs.\n`);
    await expect.poll(() => body(mine), { timeout: 30_000 }).toBe(body(theirs));
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    typedMore = true;
    setBody(theirs, `More.\n\n${body(theirs)}`);
    await expect.poll(() => body(mine), { timeout: 30_000 }).toBe(body(theirs));

    // From outside, on the head without `More.`, the other window's line goes.
    await saveOutside(owner, page, (now) => now.replace('Theirs.\n', ''));
    const left = body(theirs).replace('Theirs.\n', '');
    await expect.poll(() => mine.status().state.kind, { timeout: 30_000 }).toBe('left');
    const markdown = async () => (await draftOf(editor.ctx, page)).payload.markdown;
    expect(await markdown()).toBe(left);
    // Folded in once the saver's join lapses, the session going on.
    await expect
      .poll(() => ({ body: body(theirs), state: theirs.status().state }), { timeout: 90_000 })
      .toEqual({ body: left, state: { kind: 'live' } });
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    expect(theirs.status().state).toEqual({ kind: 'live' });
    expect(await markdown()).toBe(left);
  }, 180_000);

  it('folds without a save when the session changed nothing since', async () => {
    const { owner, editor, page } = await sharedPage(t);
    const mine = await join(owner, page);
    const theirs = await join(editor, page);
    await expect.poll(() => mine.status().people.length).toBe(1);
    const outside = await saveOutside(editor, page, (now) => `${now}\n\nAdded outside.\n`);
    await expect.poll(() => body(theirs), { timeout: 30_000 }).toContain('Added outside.');
    await expect.poll(() => body(mine), { timeout: 30_000 }).toBe(body(theirs));
    // The outsider's draft stays the head, and counts as the session's for both.
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    expect((await draftOf(owner.ctx, page)).revisionId).toBe(outside);
    setBody(theirs, `${body(theirs)}More.\n`);
    await expect.poll(() => theirs.status().saved).toBe(false);
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    expect((await draftOf(owner.ctx, page)).payload.markdown).toContain('More.');
  });

  for (const [order, beneath] of [
    ['its read first', 'from outside'],
    ['the count beneath first', 'from outside'],
    ['the count beneath first', 'a gone writer’s'],
  ] as const) {
    it(`a newcomer counts a fold placed without a save on another, while that one is still being counted, ${order}, the one beneath ${beneath} (#1208)`, async () => {
      const { owner, editor, page } = await sharedPage(t);
      const mine = await join(owner, page);
      const theirs = await join(editor, page);
      await expect.poll(() => mine.status().people.length).toBe(1);
      // Two saves folded in without a save, the second from outside, on the first.
      let first: RevisionId;
      if (beneath === 'from outside') {
        first = await saveOutside(editor, page, (now) => `${now}\n\nFirst outside.\n`);
      } else {
        // A session draft whose writer goes before sending what it holds (#995).
        let crash = () => {};
        const writer = await join(owner, page, { landed: () => crash(), leaves: true });
        await expect.poll(() => body(writer), { timeout: 30_000 }).toBe(body(mine));
        crash = () => writer.close();
        const text = `${body(writer)}\n\nFirst outside.\n`;
        expect(await writer.commitOwn({ texts: { body: text } })).toBe('landed');
        first = (await draftOf(owner.ctx, page)).revisionId;
      }
      await expect.poll(() => body(mine), { timeout: 60_000 }).toContain('First outside.');
      await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
      await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
      const second = await saveOutside(editor, page, (now) => `${now}\nSecond outside.\n`);
      await expect.poll(() => body(mine), { timeout: 30_000 }).toContain('Second outside.');
      await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
      await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
      expect((await draftOf(owner.ctx, page)).revisionId).toBe(second);

      // The newcomer's count of the first fold holds its draft's opening
      // until the second fold's count opens it too, as a slow read does.
      // Then either that second read comes back first, or only once the
      // first has, and its count has settled.
      let opens = 0;
      let secondAsked = () => {};
      const asked = new Promise<void>((resolve) => (secondAsked = resolve));
      let firstRead = () => {};
      const read = new Promise<void>((resolve) => (firstRead = resolve));
      const late = await join(owner, page, {
        ports: (ports) => {
          const openDraft = ports.openDraft.bind(ports);
          ports.openDraft = async (revision) => {
            if (revision !== first) return openDraft(revision);
            if (++opens === 1) {
              await asked;
              const opened = await openDraft(revision);
              firstRead();
              return opened;
            }
            secondAsked();
            if (order === 'the count beneath first' && opens === 2) {
              await read;
              // The count's own steps after its read, which wait on nothing outside.
              await new Promise((resolve) => setTimeout(resolve, 50));
            }
            return openDraft(revision);
          };
        },
      });
      expect(body(late)).toBe(body(mine));
      // Both folds count as their notices say: the head is the session's, and saved.
      await expect.poll(() => late.status().saved, { timeout: 20_000 }).toBe(true);
      expect(opens).toBeGreaterThan(1);
      expect(late.status().state).toEqual({ kind: 'live' });
    });
  }

  it('ends the session when a fold’s save is too large only for the session’s state (#1096)', async () => {
    const { owner, editor, page } = await sharedPage(t);
    // Quotes take two bytes each in the payload: the page some 30 KB under its limit.
    // In an extension, not the body: a fold merges a 251 KB body in about
    // half its one-second budget, and on a loaded machine past it, which
    // stops the session as "couldn't merge" instead (#1193).
    const bulk = '"'.repeat(251_000);
    const start = await draftOf(owner.ctx, page);
    await pages.saveDraft(owner.ctx, {
      page,
      basedOn: start.revisionId,
      payload: {
        ...start.payload,
        markdown: 'Inside.\n',
        extensions: { ...start.payload.extensions, 'example.bulk': bulk },
      },
    });
    // Its own saves held from here on, so the fold's is the first with the state below.
    let holding = false;
    const tried: { whole: number; bare: number }[] = [];
    const mine = await join(owner, page, {
      ports: (ports) => {
        const save = ports.saveDraft.bind(ports);
        ports.saveDraft = async (input) => {
          if (holding && !input.payload.markdown.includes('Outside.')) {
            await new Promise(() => {});
          }
          tried.push({ whole: size(input.payload), bare: size(withoutLive(input.payload)) });
          return save(input);
        };
      },
    });
    holding = true;
    // A field set 10,000 times, each time beside a letter typed: a state of
    // 10,000 deleted ranges, some 50 KB, for a change merged as one.
    mine.edit((document) => {
      const text = document.text('body');
      for (let i = 0; i < 10_000; i++) {
        document.map('fields').set('tries', JSON.stringify(i));
        text.insert('Inside.'.length, 'a');
      }
    });
    await mine.flush();
    // A paragraph of its own: one beside the typed letters overlaps them, and
    // the fold keeps the session's text, without it, which the hold above holds.
    await saveOutside(editor, page, (now) => `${now}\nOutside.\n`);
    await expect
      .poll(() => mine.status().state, { timeout: 30_000 })
      .toEqual({
        kind: 'stopped',
        why: 'the live session grew too large, so it starts again',
        saveOver: null,
        rejoin: true,
      });
    // Tried once: past the limit with its state, within it without.
    const { MAX_PAYLOAD_BYTES } = pageRoutes;
    expect(tried).toHaveLength(1);
    expect(tried[0]?.whole).toBeGreaterThan(MAX_PAYLOAD_BYTES);
    expect(tried[0]?.bare).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
  });

  it('saves typing made while a fold without a save waits for its answer only once that typing is sent (#1088)', async () => {
    const { owner, editor, page } = await sharedPage(t);
    // Published as the typing is made, too: its save is held to the same rule.
    let publishing: Promise<unknown> = Promise.resolve();
    // The folding window's request placing the fold lands, and its answer
    // comes 8 s later: longer than a save waits for what it holds to go out.
    // A timed hold, as no signal says when a save would have gone.
    let typed = false;
    const sent: string[] = [];
    let mine: LiveParticipant | null = null;
    mine = await join(owner, page, {
      ports: (ports) => {
        const api = ports.ctx.api;
        const call = (async (route, ...args) => {
          const [input] = args as unknown as [
            {
              body?: {
                joinId?: string;
                parent?: unknown;
                fold?: unknown;
                messages?: { message: { kind: string } }[];
              };
            }?,
          ];
          const body = input?.body;
          const isSend = (route as unknown) === liveRoutes.sendMessages;
          if (isSend && typed && body?.joinId === mine?.ownJoin) {
            for (const { message } of body?.messages ?? []) {
              if (message.kind !== 'presence') sent.push(message.kind);
            }
          }
          const result = await api.call(route, ...args);
          if (isSend && body?.parent && body.fold) {
            mine?.edit((document) => document.text('body').insert(0, 'Typed. '));
            typed = true;
            publishing = (
              mine?.publish(async (draft) => {
                const { heads } = await pages.loadPage(owner.ctx, page.pageId);
                return pages.publishPage(owner.ctx, page, {
                  expected: { draftHead: draft, publishedHead: heads.publishedHead },
                });
              }) ?? Promise.resolve()
            ).catch(() => {});
            await new Promise((resolve) => setTimeout(resolve, 8_000));
          }
          return result;
        }) as typeof api.call;
        ports.ctx = { ...ports.ctx, api: { ...api, call } };
      },
    });
    const theirs = await join(editor, page);
    await expect.poll(() => mine.status().people.length).toBe(1);
    await saveOutside(editor, page, (now) => `${now}\n\nAdded outside.\n`);
    await expect.poll(() => typed, { timeout: 30_000 }).toBe(true);
    await expect.poll(() => body(theirs), { timeout: 40_000 }).toContain('Typed. ');
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    await publishing;
    // The typing went out before any notice of a save holding it.
    expect(sent[0]).toBe('update');
    expect(mine.status().state).toEqual({ kind: 'live' });
  }, 90_000);

  it('sends typing before a save of it while its fold waits for its answer, once another window saved on the fold (#1088)', async () => {
    const { owner, editor, page } = await sharedPage(t);
    // The folding window's request placing the fold lands, and its answer
    // comes 10 s later. Meanwhile the other window counts the fold, types
    // and saves on it, and this one types on that and publishes. A timed
    // hold, as no signal says when a save would have gone.
    let held = false;
    let typed = false;
    const sent: string[] = [];
    let mine: LiveParticipant | null = null;
    mine = await join(owner, page, {
      ports: (ports) => {
        const api = ports.ctx.api;
        const call = (async (route, ...args) => {
          const [input] = args as unknown as [
            {
              body?: {
                joinId?: string;
                parent?: unknown;
                fold?: unknown;
                messages?: { message: { kind: string } }[];
              };
            }?,
          ];
          const body = input?.body;
          const isSend = (route as unknown) === liveRoutes.sendMessages;
          if (isSend && typed && body?.joinId === mine?.ownJoin) {
            for (const { message } of body?.messages ?? []) {
              if (message.kind !== 'presence') sent.push(message.kind);
            }
          }
          const result = await api.call(route, ...args);
          if (isSend && body?.parent && body.fold) {
            held = true;
            await new Promise((resolve) => setTimeout(resolve, 10_000));
          }
          return result;
        }) as typeof api.call;
        ports.ctx = { ...ports.ctx, api: { ...api, call } };
      },
    });
    const theirs = await join(editor, page);
    await expect.poll(() => mine.status().people.length).toBe(1);
    await saveOutside(editor, page, (now) => `${now}\n\nAdded outside.\n`);
    await expect.poll(() => held, { timeout: 30_000 }).toBe(true);
    await expect.poll(() => body(theirs), { timeout: 30_000 }).toContain('Added outside.');
    setBody(theirs, `Theirs. ${body(theirs)}`);
    expect(await theirs.saveNow()).toBe(true);
    await expect.poll(() => mine.status().head).toBe(theirs.status().head);
    await expect.poll(() => body(mine)).toContain('Theirs. ');
    mine.edit((document) => document.text('body').insert(0, 'Mine. '));
    typed = true;
    await mine
      .publish(async (draft) => {
        const { heads } = await pages.loadPage(owner.ctx, page.pageId);
        return pages.publishPage(owner.ctx, page, {
          expected: { draftHead: draft, publishedHead: heads.publishedHead },
        });
      })
      .catch((error: unknown) => {
        // Published, or refused as the page moved on meanwhile: never anything else.
        if (!(error instanceof LivePublishStopped)) throw error;
      });
    await expect.poll(() => body(theirs), { timeout: 30_000 }).toContain('Mine. ');
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    // The typing went out before the notice of a save holding it, which went too.
    await expect.poll(() => sent, { timeout: 30_000 }).toContain('saved');
    expect(sent[0]).toBe('update');
    for (const one of [mine, theirs]) expect(one.status().state).toEqual({ kind: 'live' });
  }, 90_000);

  it('counts a fold placed without a save on its own fold while that one waits for its answer (#1224)', async () => {
    const { owner, editor, page } = await sharedPage(t);
    // Neither window is visible at first, so the one listed longest saves
    // and folds. Its request placing its fold lands, and its answer waits
    // until the other window, visible from then on and so the saver, has
    // folded a second save from outside on that fold, and a moment more for
    // that fold's lines to come here. A timed hold, as nothing this window
    // shows marks a line's arrival.
    let held = false;
    let visible = false;
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    let mine: LiveParticipant | null = null;
    let theirs: LiveParticipant | null = null;
    mine = await join(owner, page, {
      ports: (ports) => {
        ports.visible = () => false;
        const api = ports.ctx.api;
        const call = (async (route, ...args) => {
          const [input] = args as unknown as [{ body?: { parent?: unknown; fold?: unknown } }?];
          const body = input?.body;
          const result = await api.call(route, ...args);
          if (
            (route as unknown) === liveRoutes.sendMessages &&
            body?.parent &&
            body.fold &&
            !held
          ) {
            held = true;
            visible = true;
            theirs?.presenceChanged();
            await answered;
          }
          return result;
        }) as typeof api.call;
        ports.ctx = { ...ports.ctx, api: { ...api, call } };
      },
    });
    theirs = await join(editor, page, {
      ports: (ports) => {
        ports.visible = () => visible;
      },
    });
    const other = theirs;
    await expect.poll(() => mine.status().people.length).toBe(1);
    await saveOutside(editor, page, (now) => `${now}\n\nFirst outside.\n`);
    await expect.poll(() => held, { timeout: 30_000 }).toBe(true);
    // The other window counts that fold by its notice.
    await expect.poll(() => body(other), { timeout: 30_000 }).toContain('First outside.');
    await expect.poll(() => other.status().saved, { timeout: 30_000 }).toBe(true);
    // A second save from outside, on the first, which the other window folds.
    const second = await saveOutside(editor, page, (now) => `${now}\nSecond outside.\n`);
    await expect.poll(() => body(other), { timeout: 30_000 }).toContain('Second outside.');
    await expect.poll(() => other.status().saved, { timeout: 30_000 }).toBe(true);
    expect((await draftOf(owner.ctx, page)).revisionId).toBe(second);
    await expect.poll(() => mine.status().head, { timeout: 30_000 }).toBe(second);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    answer();
    // Both folds count here as their notices say: the head is the session's, and saved.
    await expect.poll(() => body(mine), { timeout: 30_000 }).toBe(body(other));
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    // A wait: that the window stays live has no signal. 35 s outlasts the
    // 30 s a fold placed without a save waits for its notice.
    await new Promise((resolve) => setTimeout(resolve, 35_000));
    expect(mine.status().state).toEqual({ kind: 'live' });
    setBody(other, `${body(other)}More.\n`);
    await expect.poll(() => body(mine), { timeout: 30_000 }).toContain('More.');
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
  }, 180_000);

  it('says a fold without a save is saved when the folding window stops as its answer is lost (#1088)', async () => {
    const { owner, editor, page } = await sharedPage(t);
    // The folding window's request placing the fold lands, its answer is
    // lost, and the page moves to another region as it waits to send again.
    let mine: LiveParticipant | null = null;
    const placing: string[][] = [];
    mine = await join(owner, page, {
      ports: (ports) => {
        const api = ports.ctx.api;
        const call = (async (route, ...args) => {
          const [input] = args as unknown as [
            {
              body?: {
                parent?: unknown;
                fold?: unknown;
                messages?: { message: { kind: string } }[];
              };
            }?,
          ];
          const body = input?.body;
          const result = await api.call(route, ...args);
          if ((route as unknown) === liveRoutes.sendMessages && body?.parent && body.fold) {
            placing.push((body.messages ?? []).map(({ message }) => message.kind));
            mine?.regionIs({ kind: 'owner' });
            throw new ApiError(0, 'network', 'The answer was lost');
          }
          return result;
        }) as typeof api.call;
        ports.ctx = { ...ports.ctx, api: { ...api, call } };
      },
    });
    const theirs = await join(editor, page);
    await expect.poll(() => mine.status().people.length).toBe(1);
    const outside = await saveOutside(editor, page, (now) => `${now}\n\nAdded outside.\n`);
    await expect.poll(() => mine.status().state.kind, { timeout: 30_000 }).toBe('stopped');
    // The change went with its notice, once, and the other window counts it.
    expect(placing).toEqual([['update', 'saved']]);
    await expect.poll(() => body(theirs), { timeout: 30_000 }).toContain('Added outside.');
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    expect((await draftOf(owner.ctx, page)).revisionId).toBe(outside);
    expect(theirs.status().state).toEqual({ kind: 'live' });
  });

  it('keeps the session’s text where both changed a part, and offers it for Review', async () => {
    const { owner, editor, page } = await sharedPage(t);
    await saveOutside(owner, page, () => 'First line.\n\nSecond line.\n');
    const saves = gate();
    const mine = await join(owner, page, { held: saves.open });
    const theirs = await join(editor, page, { held: saves.open });

    // The session changes the first paragraph, and an outsider changes it too, before a save.
    setBody(mine, 'First line, from the session.\n\nSecond line.\n');
    await expect.poll(() => body(theirs)).toBe(body(mine));
    const outside = await saveOutside(owner, page, (now) =>
      now.replace('First line.', 'First line, from outside.'),
    );
    saves.release();
    await expect.poll(() => mine.status().notes.length, { timeout: 30_000 }).toBe(1);
    await expect.poll(() => theirs.status().notes.length, { timeout: 30_000 }).toBe(1);
    const [note] = theirs.status().notes;
    expect(note?.revision).toBe(outside);
    expect(note?.parts).toEqual(['body:0-1']);
    expect(body(mine)).toBe('First line, from the session.\n\nSecond line.\n');
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    // The draft carries the note, so whoever opens it later sees it too.
    const head = await draftOf(editor.ctx, page);
    expect(head.payload.extensions['wikistow.overlaps']).toEqual({
      format: 1,
      revisions: [{ revision: outside, parts: ['body:0-1'] }],
    });

    // Review offers that part, and taking theirs is the person's own change.
    const opened = await theirs.openNote(outside);
    if (!opened) throw new Error('the note didn’t open');
    const merge = theirs.reviewMerge(opened);
    expect(merge.overlaps).toHaveLength(1);
    const [overlap] = merge.overlaps;
    if (overlap?.part !== 'body') throw new Error('not a body overlap');
    expect(overlap.theirs).toContain('from outside');
    expect(theirs.applyReview(opened, merge, { [overlap.id]: 'theirs' })).toBe(true);
    await expect.poll(() => body(mine)).toBe('First line, from outside.\n\nSecond line.\n');
    await expect.poll(() => mine.status().notes).toEqual([]);
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    const after = await draftOf(owner.ctx, page);
    expect(after.payload.extensions['wikistow.overlaps']).toBeUndefined();
  });

  it('dismissing a note drops theirs there for good', async () => {
    const { owner, editor, page } = await sharedPage(t);
    await saveOutside(owner, page, () => 'Only line.\n');
    const saves = gate();
    const mine = await join(owner, page, { held: saves.open });
    const theirs = await join(editor, page, { held: saves.open });
    setBody(mine, 'Only line, ours.\n');
    await expect.poll(() => body(theirs)).toBe(body(mine));
    const outside = await saveOutside(owner, page, () => 'Only line, theirs.\n');
    saves.release();
    await expect.poll(() => theirs.status().notes.length, { timeout: 30_000 }).toBe(1);
    theirs.dismissNote(outside);
    await expect.poll(() => mine.status().notes).toEqual([]);
    expect(body(mine)).toBe('Only line, ours.\n');
    // A note deleted never comes back, whoever writes it again.
    mine.change({
      entries: [
        {
          root: 'overlaps',
          key: outside,
          value: JSON.stringify({ revision: outside, parts: ['body:0-1'] }),
        },
      ],
    });
    await expect.poll(() => body(theirs)).toBe(body(mine));
    // A wait, as a note that must not come back has no signal.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(theirs.status().notes).toEqual([]);
  });
});

describe('a live session’s saves', () => {
  it('rename a link to its page’s new title, in a save’s own join', async () => {
    const { owner, editor, lib, page } = await sharedPage(t);
    const target = {
      spaceId: lib.spaceId,
      pageId: await pages.createPage(owner.ctx, {
        spaceId: lib.spaceId,
        parentId: lib.shared,
        title: 'Recipes',
      }),
    };
    await pages.publishPage(owner.ctx, target);
    await saveOutside(owner, page, () => 'See [[Recipes]].\n');
    // The editor's app saves, and reads the tree once the page is renamed.
    const theirs = await join(editor, page);
    const mine = await join(owner, page);
    await pages.editDraft(owner.ctx, target, { title: 'Dinners' });
    await pages.publishPage(owner.ctx, target);

    setBody(mine, 'See [[Recipes]].\n\nMore.\n');
    await expect.poll(() => body(mine), { timeout: 30_000 }).toBe('See [[Dinners]].\n\nMore.\n');
    await expect.poll(() => body(theirs)).toBe(body(mine));
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    const head = await draftOf(editor.ctx, page);
    expect(head.payload.markdown).toBe('See [[Dinners]].\n\nMore.\n');
    expect(sessionState(head.payload, head.revisionId, mine.sessionId)).not.toBeNull();
    expect(mine.status().state).toEqual({ kind: 'live' });
  });

  it('go on, saying the page is too large, when only its link table takes it past the limit (#1096)', async () => {
    const { owner, lib, page } = await sharedPage(t);
    const target = {
      spaceId: lib.spaceId,
      pageId: await pages.createPage(owner.ctx, {
        spaceId: lib.spaceId,
        parentId: lib.shared,
        title: 'Recipes',
      }),
    };
    await pages.publishPage(owner.ctx, target);
    // Quotes take two bytes each in the payload.
    await saveOutside(owner, page, () => `See [[Recipes]].\n\n${'"'.repeat(255_000)}\n`);
    // A save held while `hold` is, `holding` once one waits.
    let hold: Promise<void> | null = null;
    let holding = false;
    const mine = await join(owner, page, {
      ports: (ports) => {
        const save = ports.saveDraft.bind(ports);
        ports.saveDraft = async (input) => {
          if (hold) {
            holding = true;
            await hold;
            hold = null;
          }
          return save(input);
        };
      },
    });
    setBody(mine, `More.\n\n${body(mine)}`);
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    const saved = (await draftOf(owner.ctx, page)).payload;
    const table = size(saved) - size(withoutLinkTable(saved));
    expect(table).toBeGreaterThan(40);
    // Quotes typed so the page fits without its table, and is past the limit with it.
    const { MAX_PAYLOAD_BYTES, MAX_MARKDOWN_BYTES } = pageRoutes;
    const more = Math.floor(
      (MAX_PAYLOAD_BYTES - size(withoutLive(withoutLinkTable(saved))) - table / 2) / 2,
    );
    expect(saved.markdown.length + more).toBeLessThan(MAX_MARKDOWN_BYTES);
    mine.edit((document) => document.text('body').insert(0, '"'.repeat(more)));
    await expect
      .poll(() => mine.status().tooLarge, { timeout: 30_000 })
      .toMatch(/more than the 512 KB a page can hold/);
    expect(mine.status().state).toEqual({ kind: 'live' });
    expect((await draftOf(owner.ctx, page)).payload.markdown).toBe(saved.markdown);
    // Made to fit as a save of it, still too large, is under way: saved as it is now.
    let release = () => {};
    hold = new Promise<void>((resolve) => (release = resolve));
    mine.edit((document) => document.text('body').insert(0, '"'));
    await expect.poll(() => holding, { timeout: 30_000 }).toBe(true);
    mine.edit((document) => document.text('body').delete(0, more + 1));
    release();
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    expect(mine.status().tooLarge).toBeNull();
    expect((await draftOf(owner.ctx, page)).payload.markdown).toBe(saved.markdown);
  });

  it('restore a version through the session, as the restorer’s own change', async () => {
    const { owner, editor, page } = await sharedPage(t);
    const mine = await join(owner, page);
    const theirs = await join(editor, page);
    setBody(mine, 'Version one.\n');
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    await pages.publishPage(owner.ctx, page);
    const published = (await pages.loadPage(owner.ctx, page.pageId)).heads.publishedHead;
    if (!published) throw new Error('not published');
    setBody(mine, 'Version two.\n');
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    // The editor's app restores on the head it last heard, so it waits to hear
    // this one: on a stale head the restore is refused, and nothing goes in.
    const saved = mine.status().checked;
    await expect.poll(() => theirs.status().checked, { timeout: 30_000 }).toBe(saved);

    const restored = await theirs.restoreThrough((input) =>
      pages.restorePublished(editor.ctx, page, published, input),
    );
    expect(restored).toBe(true);
    await expect.poll(() => body(mine)).toBe('Version one.\n');
    expect(body(theirs)).toBe('Version one.\n');
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    const head = await draftOf(owner.ctx, page);
    expect(head.payload.markdown).toBe('Version one.\n');
    expect(sessionState(head.payload, head.revisionId, mine.sessionId)).not.toBeNull();
    expect(mine.status().state).toEqual({ kind: 'live' });
    // Typing goes on after it, saved as the session's.
    setBody(mine, 'Version one, and more.\n');
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    expect(theirs.status().state).toEqual({ kind: 'live' });
  });
});

describe('an approved chat edit', () => {
  const proposal = async (person: Person, page: Page, markdown: (now: string) => string) => {
    const head = await draftOf(person.ctx, page);
    return {
      kind: 'edit-page' as const,
      spaceId: page.spaceId,
      pageId: page.pageId,
      base: head.revisionId,
      shareId: head.region.kind === 'share' ? head.region.shareId : null,
      before: { title: head.payload.title, markdown: head.payload.markdown },
      title: head.payload.title,
      markdown: markdown(head.payload.markdown),
    };
  };

  it('is merged onto a head that moved on since it was proposed', async () => {
    const { owner, page } = await sharedPage(t);
    await saveOutside(owner, page, () => 'One.\n\nTwo.\n');
    const edit = await proposal(owner, page, () => 'One, edited.\n\nTwo.\n');
    await saveOutside(owner, page, () => 'One.\n\nTwo, typed meanwhile.\n');
    const applied = await agentTools.applyProposal(owner.ctx, edit);
    expect(applied.status).toBe('done');
    expect((await draftOf(owner.ctx, page)).payload.markdown).toBe(
      'One, edited.\n\nTwo, typed meanwhile.\n',
    );
  });

  it('is refused as stale where it overlaps what changed meanwhile', async () => {
    const { owner, page } = await sharedPage(t);
    await saveOutside(owner, page, () => 'One.\n');
    const edit = await proposal(owner, page, () => 'One, edited.\n');
    await saveOutside(owner, page, () => 'One, typed meanwhile.\n');
    const applied = await agentTools.applyProposal(owner.ctx, edit);
    expect(applied.status).toBe('stale');
    expect((await draftOf(owner.ctx, page)).payload.markdown).toBe('One, typed meanwhile.\n');
  });

  /** The person's choice at every overlap, as Merge… settles it. */
  const settle = (opened: agentTools.ProposalMerge, choice: 'yours' | 'theirs') => {
    const choices = Object.fromEntries(opened.merge.overlaps.map((o) => [o.id, choice]));
    const resolved = pageMerge.resolve(opened.merge, choices);
    if (!resolved.ok) throw new Error('not settled');
    return resolved.payload;
  };

  it('opens Merge… where it overlaps, and saves what the person settled', async () => {
    const { owner, page } = await sharedPage(t);
    await saveOutside(owner, page, () => 'One.\n\nTwo.\n');
    const edit = await proposal(owner, page, () => 'One, edited.\n\nTwo.\n');
    const typed = await saveOutside(owner, page, () => 'One, typed meanwhile.\n\nTwo, too.\n');
    const asked: agentTools.ProposalMerge[] = [];
    const applied = await agentTools.applyProposal(owner.ctx, edit, {
      merge: async (opened) => {
        asked.push(opened);
        return settle(opened, 'yours');
      },
    });
    expect(applied.status).toBe('done');
    expect(asked).toHaveLength(1);
    expect(asked[0]?.head).toBe(typed);
    expect(asked[0]?.theirs).toEqual({ authorId: owner.ctx.identity.public.id, live: false });
    expect(asked[0]?.merge.overlaps.map((o) => [o.part, 'yours' in o && o.yours])).toEqual([
      ['body', 'One, edited.\n'],
    ]);
    const head = await draftOf(owner.ctx, page);
    expect(head.payload.markdown).toBe('One, edited.\n\nTwo, too.\n');
    expect((await pages.loadPage(owner.ctx, page.pageId)).heads.draftHead).not.toBe(typed);
  });

  it('writes nothing when the person cancels Merge…', async () => {
    const { owner, page } = await sharedPage(t);
    await saveOutside(owner, page, () => 'One.\n');
    const edit = await proposal(owner, page, () => 'One, edited.\n');
    const typed = await saveOutside(owner, page, () => 'One, typed meanwhile.\n');
    const applied = await agentTools.applyProposal(owner.ctx, edit, { merge: async () => null });
    expect(applied.status).toBe('cancelled');
    expect((await draftOf(owner.ctx, page)).revisionId).toBe(typed);
  });

  it('keeps the choice made when the head moves on while Merge… is open', async () => {
    const { owner, page } = await sharedPage(t);
    await saveOutside(owner, page, () => 'One.\n\nTwo.\n');
    const edit = await proposal(owner, page, () => 'One, edited.\n\nTwo.\n');
    await saveOutside(owner, page, (now) => now.replace('One.', 'One, typed meanwhile.'));
    let asked = 0;
    const applied = await agentTools.applyProposal(owner.ctx, edit, {
      merge: async (opened) => {
        asked++;
        // Someone saves elsewhere in the page before the person is done.
        await saveOutside(owner, page, (now) => now.replace('Two.', 'Two, typed later.'));
        return settle(opened, 'yours');
      },
    });
    expect(applied.status).toBe('done');
    expect(asked).toBe(1);
    expect((await draftOf(owner.ctx, page)).payload.markdown).toBe(
      'One, edited.\n\nTwo, typed later.\n',
    );
  });

  it('opens Merge… again only for a new overlap on the newer head', async () => {
    const { owner, page } = await sharedPage(t);
    await saveOutside(owner, page, () => 'One.\n\nTwo.\n');
    const edit = await proposal(owner, page, () => 'One, edited.\n\nTwo, edited.\n');
    await saveOutside(owner, page, (now) => now.replace('One.', 'One, typed meanwhile.'));
    const asked: string[][] = [];
    const applied = await agentTools.applyProposal(owner.ctx, edit, {
      merge: async (opened) => {
        asked.push(opened.merge.overlaps.map((o) => (o.part === 'body' ? o.yours : o.part)));
        if (asked.length === 1) {
          await saveOutside(owner, page, (now) => now.replace('Two.', 'Two, typed later.'));
          return settle(opened, 'yours');
        }
        return settle(opened, 'theirs');
      },
    });
    expect(applied.status).toBe('done');
    // Only the second block the second time: the first was settled already.
    expect(asked).toEqual([['One, edited.\n'], ['Two, edited.\n']]);
    expect((await draftOf(owner.ctx, page)).payload.markdown).toBe(
      'One, edited.\n\nTwo, typed later.\n',
    );
  });

  it('is refused when the page leaves its share while Merge… is open', async () => {
    const { owner, lib, page } = await sharedPage(t);
    await saveOutside(owner, page, () => 'One.\n');
    const edit = await proposal(owner, page, () => 'One, edited.\n');
    const typed = await saveOutside(owner, page, () => 'One, typed meanwhile.\n');
    const applied = await agentTools.applyProposal(owner.ctx, edit, {
      merge: async (opened) => {
        // Moved out of the shared folder: other people read it there.
        const preview = await moves.previewMove(owner.ctx, {
          spaceId: page.spaceId,
          nodeId: page.pageId,
          parentId: lib.above,
        });
        await moves.moveNode(owner.ctx, { preview });
        return settle(opened, 'yours');
      },
    });
    expect(applied.status).toBe('stale');
    expect((await draftOf(owner.ctx, page)).revisionId).toBe(typed);
  });

  it('is refused when the page leaves its share just before it is saved', async () => {
    const { owner, lib, page } = await sharedPage(t);
    await saveOutside(owner, page, () => 'One.\n');
    const edit = await proposal(owner, page, () => 'One, edited.\n');
    const before = (await draftOf(owner.ctx, page)).revisionId;
    // The page moves out of the shared folder after the checks, as the draft it revises opens.
    const send = owner.ctx.api.call.bind(owner.ctx.api);
    let moved = false;
    const call = (async (route: unknown, input: unknown) => {
      if (route === pageRoutes.fetchRevisions && !moved) {
        moved = true;
        const preview = await moves.previewMove(owner.ctx, {
          spaceId: page.spaceId,
          nodeId: page.pageId,
          parentId: lib.above,
        });
        await moves.moveNode(owner.ctx, { preview });
      }
      return (send as (r: unknown, i: unknown) => Promise<unknown>)(route, input);
    }) as typeof owner.ctx.api.call;
    const ctx = { ...owner.ctx, api: { ...owner.ctx.api, call } };
    const applied = await agentTools.applyProposal(ctx, edit);
    expect(moved).toBe(true);
    expect(applied.status).toBe('stale');
    expect((await draftOf(owner.ctx, page)).revisionId).toBe(before);
  });

  it('names a live session’s draft as the live page, and the session folds in the merge', async () => {
    const { owner, editor, page } = await sharedPage(t);
    const mine = await join(owner, page);
    setBody(mine, 'One.\n\nTwo.\n');
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    const edit = await proposal(editor, page, () => 'One, edited.\n\nTwo.\n');
    setBody(mine, 'One, typed live.\n\nTwo.\n');
    await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
    const asked: agentTools.ProposalMerge[] = [];
    const applied = await agentTools.applyProposal(editor.ctx, edit, {
      merge: async (opened) => {
        asked.push(opened);
        return settle(opened, 'yours');
      },
    });
    expect(applied.status).toBe('done');
    expect(asked.map((opened) => opened.theirs.live)).toEqual([true]);
    await expect.poll(() => body(mine), { timeout: 30_000 }).toBe('One, edited.\n\nTwo.\n');
  });
});

describe('the person’s edit while a fold goes in (#1001)', () => {
  /**
   * Two windows on a page whose body, saved, reads `text`: `mine` folds,
   * joined first, through `hook`, which runs what a test arms as its fold's
   * further join first sends, after the fold's copy is made.
   */
  async function foldingOn(text: string, { leaves = false } = {}) {
    const { owner, editor, page, shareId } = await sharedPage(t);
    const hook = atFurtherJoin(owner);
    const mine = await join(owner, page, { ctx: hook.ctx, leaves });
    const theirs = await join(editor, page);
    await expect.poll(() => mine.status().people.length).toBe(1);
    setBody(mine, text);
    await expect.poll(() => body(theirs), { timeout: 30_000 }).toBe(text);
    // Saved: the draft from outside goes on from it, and is merged from it.
    await expect
      .poll(async () => (await draftOf(editor.ctx, page)).payload.markdown, { timeout: 30_000 })
      .toBe(text);
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    // Both windows end on `wanted`, saved, live.
    const settles = async (wanted: string) => {
      await expect.poll(() => hook.ran(), { timeout: 30_000 }).toBe(true);
      await expect.poll(() => body(mine), { timeout: 30_000 }).toBe(wanted);
      await expect.poll(() => body(theirs), { timeout: 30_000 }).toBe(wanted);
      await expect.poll(() => mine.status().saved, { timeout: 30_000 }).toBe(true);
      await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
      expect(body(mine)).toBe(wanted);
      expect(body(theirs)).toBe(wanted);
      expect((await draftOf(owner.ctx, page)).payload.markdown).toBe(wanted);
      for (const one of [mine, theirs]) expect(one.status().state).toEqual({ kind: 'live' });
    };
    return { owner, editor, page, shareId, hook, mine, theirs, settles };
  }

  // Delete one character of `participant`'s body at `at`, as the person.
  const deleteAt = (participant: LiveParticipant, at: number) =>
    participant.edit((document) => document.text('body').delete(at, 1));

  it('keeps an edit made as the fold is saved from deleting more than either meant', async () => {
    const { editor, page, hook, mine, settles } = await foldingOn('Inside.\n\nxx\n');
    // Text the app puts in, and under what origin.
    const putIn: unknown[] = [];
    mine.document.text('body').observe((event, transaction) => {
      if (event.delta.some((op) => typeof op.insert === 'string')) putIn.push(transaction.origin);
    });
    // The person deletes the first x as the fold goes out; the fold deletes the second.
    hook.arm(() => deleteAt(mine, 'Inside.\n\n'.length));
    await saveOutside(editor, page, () => 'Inside.\n\nx\n');
    // Either alone leaves one x; so do both.
    await settles('Inside.\n\nx\n');
    // The x put back goes in as an editor takes others' changes, so the
    // source editor shows it at once rather than holding the text apart.
    expect(putIn).toHaveLength(1);
    expect(putIn[0]).not.toBe(mine.localOrigin);
  });

  it('keeps both replacements where the fold and the person each replaced a character of a run', async () => {
    const { editor, page, hook, mine, settles } = await foldingOn('Inside.\n\nxx\n');
    // The fold makes the second x a z; the person makes the first a y.
    hook.arm(() =>
      mine.edit((document) => {
        const text = document.text('body');
        text.delete('Inside.\n\n'.length, 1);
        text.insert('Inside.\n\n'.length, 'y');
      }),
    );
    await saveOutside(editor, page, () => 'Inside.\n\nxz\n');
    await settles('Inside.\n\nyz\n');
  });

  it('keeps both insertions where the fold and the person put in the same character', async () => {
    const { editor, page, hook, mine, settles } = await foldingOn('Inside.\n\nxx\n');
    // The fold appends an x; the person puts one in before the run.
    hook.arm(() =>
      mine.edit((document) => document.text('body').insert('Inside.\n\n'.length, 'x')),
    );
    await saveOutside(editor, page, () => 'Inside.\n\nxxx\n');
    await settles('Inside.\n\nxxxx\n');
  });

  it('leaves another window’s deletion as Yjs merges it, while this one edits the title', async () => {
    const { editor, page, hook, mine, theirs, settles } = await foldingOn('Inside.\n\nxxx\n');
    // The fold puts a y in after the first x; the other window deletes that x.
    hook.arm(() => {
      deleteAt(theirs, 'Inside.\n\n'.length);
      mine.change({ texts: { title: 'Renamed meanwhile' } });
    });
    await saveOutside(editor, page, () => 'Inside.\n\nxyxx\n');
    await settles('Inside.\n\nyxx\n');
    expect(mine.document.text('title').toJSON()).toBe('Renamed meanwhile');
  });

  it('writes an editor’s held typing just before the fold goes in, on the text it was made on', async () => {
    const { editor, page, hook, mine, settles } = await foldingOn('Inside.\n\nxx\n');
    // As the visual editor writes the edit it holds, just before a change goes in.
    let held = false;
    mine.onBeforeRemote(() => {
      if (!held) return;
      held = false;
      deleteAt(mine, 'Inside.\n\n'.length);
    });
    // Each time it is told, whether the fold's change followed at once, and on what text.
    let told: string | null = null;
    let before: string | null = null;
    mine.onBeforeRemote(() => {
      told = body(mine);
      queueMicrotask(() => (told = null));
    });
    mine.document.text('body').observe((_event, transaction) => {
      if (told !== null && transaction.origin !== mine.localOrigin) before ??= told;
    });
    hook.arm(() => (held = true));
    await saveOutside(editor, page, () => 'Inside.\n\nx\n');
    await settles('Inside.\n\nx\n');
    // Told just before the fold's change went in, with the held edit written.
    expect(before).toBe('Inside.\n\nx\n');
  });

  it('leaves a run another window took out meanwhile as Yjs merges it', async () => {
    const { editor, page, hook, mine, theirs, settles } = await foldingOn('Top\nxx\nBottom\n');
    // The other window deletes the line, and this one its first x, as the
    // fold, deleting the second, goes out: put back, an x would join the next line.
    hook.arm(async () => {
      theirs.edit((document) => document.text('body').delete('Top\n'.length, 'xx\n'.length));
      deleteAt(mine, 'Top\n'.length);
      await expect.poll(() => body(mine), { timeout: 30_000 }).toBe('Top\nBottom\n');
    });
    await saveOutside(editor, page, () => 'Top\nx\nBottom\n');
    await settles('Top\nBottom\n');
  });

  it('leaves a run as Yjs merges it where another window took out the character this one did', async () => {
    const { editor, page, hook, mine, theirs, settles } = await foldingOn('Inside.\n\nxx\n');
    // Both take the first x out at once, as the fold, deleting the second,
    // goes out. This app takes the other window's deletion in after its own,
    // so only the update names it: another window took from the run, which
    // stays as Yjs merges it.
    hook.arm(async () => {
      const at = 'Inside.\n\n'.length;
      // With a title in the same change, which says when it reached this app.
      theirs.edit((document) => {
        document.text('body').delete(at, 1);
        changeText(document.text('title'), 'Both took one');
      });
      deleteAt(mine, at);
      await expect
        .poll(() => mine.document.text('title').toJSON(), { timeout: 30_000 })
        .toBe('Both took one');
    });
    await saveOutside(editor, page, () => 'Inside.\n\nx\n');
    await settles('Inside.\n\n\n');
  });

  it('counts typing an editor writes as it hears the fold go in, and keeps it', async () => {
    const { editor, page, hook, mine, settles } = await foldingOn('old\n\nxx\n\nBody.\n');
    // As the draft view reads the visual editor once it hears the fold's
    // change: typing held on the text before it, carried onto the text after
    // as the change moved it.
    let held: { first: number; period: number } | null = null;
    mine.document.text('body').observe((event, transaction) => {
      if (!held || transaction.origin === mine.localOrigin) return;
      const first = follow(held.first, event.delta);
      const period = follow(held.period, event.delta);
      held = first === null || period === null ? null : { first, period };
    });
    mine.onChange((local) => {
      if (local || !held) return;
      const { first, period } = held;
      held = null;
      mine.edit((document) => {
        const text = document.text('body');
        text.delete(period, 1);
        text.insert(period, '!');
        text.delete(first, 1);
      });
    });
    hook.arm(() => {
      const now = body(mine);
      held = { first: now.indexOf('xx'), period: now.indexOf('.') };
    });
    // The fold changes the first line and deletes the second x.
    await saveOutside(editor, page, () => 'new\n\nx\n\nBody.\n');
    await settles('new\n\nx\n\nBody!\n');
  });

  // The most an update message holds: 512 KiB of ciphertext, less its tag,
  // padded to 128 bytes with a clock and a 0x80 (section 5.10).
  const MOST = 128 * Math.floor((512 * 1024 - 16) / 128) - 9;

  /**
   * The person deletes the first half of a run as the fold, deleting its
   * second half, goes out, then types almost as much as one message holds,
   * but not with what goes back too: `when` the fold's Saved notice goes out,
   * as an editor hears what goes back, as a status subscriber hears of it,
   * or as a Yjs observer of the body sees it. Each window goes on.
   */
  async function typesBeside(when: 'notice' | 'hears' | 'status' | 'observes') {
    const at = 'Inside.\n\n'.length;
    const { editor, page, hook, mine, theirs } = await foldingOn(
      `Inside.\n\n${'x'.repeat(2_000)}\n`,
    );
    // What goes back, as the app puts it in.
    let putBack = 0;
    mine.document.text('body').observe((event, transaction) => {
      if (transaction.origin === mine.localOrigin) return;
      for (const op of event.delta) if (typeof op.insert === 'string') putBack += op.insert.length;
    });
    const typing = 'a'.repeat(MOST - 600);
    // The largest change of the person's own: the typing.
    let typed = 0;
    mine.document.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === mine.localOrigin) typed = Math.max(typed, update.length);
    });
    let typedLots = false;
    const typeLots = () => {
      typedLots = true;
      mine.edit((document) => document.text('body').insert(0, typing));
    };
    if (when === 'hears') {
      // As the draft view writes what the visual editor holds on hearing a change.
      mine.onChange((local) => {
        if (!local && putBack > 0 && !typedLots) typeLots();
      });
    }
    if (when === 'status') {
      mine.subscribe(() => {
        if (putBack > 0 && !typedLots) typeLots();
      });
    }
    if (when === 'observes') {
      // After the counting observer, inside what goes back's transaction.
      mine.document.text('body').observe(() => {
        if (putBack > 0 && !typedLots) typeLots();
      });
    }
    hook.arm(() => {
      mine.edit((document) => document.text('body').delete(at, 1_000));
      if (when === 'notice') hook.arm(typeLots, 'notice');
    });
    await saveOutside(editor, page, () => `Inside.\n\n${'x'.repeat(1_000)}\n`);
    const wanted = `${typing}Inside.\n\n${'x'.repeat(1_000)}\n`;
    // Each window goes on, and the other gets the typing.
    await expect
      .poll(
        () => (mine.status().state.kind === 'live' ? body(theirs) === wanted : mine.status().state),
        { timeout: 30_000 },
      )
      .toBe(true);
    expect(putBack).toBe(1_000);
    expect(typed).toBeGreaterThan(0);
    expect(typed).toBeLessThanOrEqual(MOST);
    expect(typed + putBack).toBeGreaterThan(MOST);
    expect(body(mine)).toBe(wanted);
    for (const one of [mine, theirs]) expect(one.status().state).toEqual({ kind: 'live' });
  }

  it('sends what goes back in a message of its own, apart from typing made as the fold says it is saved', async () => {
    await typesBeside('notice');
  });

  it('sends what goes back in a message of its own, apart from typing an editor writes as it hears it', async () => {
    await typesBeside('hears');
  });

  it('sends what goes back in a message of its own, apart from typing a status subscriber writes as it hears it', async () => {
    await typesBeside('status');
  });

  it('sends what goes back in a message of its own, apart from typing a Yjs observer writes as it sees it', async () => {
    await typesBeside('observes');
  });

  it('sends an edit made as what goes back begins to go in, with it', async () => {
    const at = 'Inside.\n\n'.length;
    const { hook, editor, page, mine, settles } = await foldingOn('Inside.\n\nxx ok\n');
    // As what goes back starts going in, a listener deletes the o, in its transaction.
    let edited = false;
    mine.document.doc.on('beforeTransaction', (transaction: { origin: unknown }) => {
      const origin = transaction.origin;
      if (edited || typeof origin !== 'symbol' || origin.description !== 'live-put-back') return;
      edited = true;
      mine.edit((document) => document.text('body').delete(body(mine).indexOf('o'), 1));
    });
    hook.arm(() => deleteAt(mine, at));
    await saveOutside(editor, page, () => 'Inside.\n\nx ok\n');
    await settles('Inside.\n\nx k\n');
    expect(edited).toBe(true);
  });

  /**
   * As what goes back starts going in, a listener deletes the o, in its
   * transaction, and then `how` appends an A as it hears what goes back:
   * a Yjs observer of the body or a status subscriber. All of it is sent.
   */
  async function joinsAndAppends(how: 'observes' | 'status') {
    const at = 'Inside.\n\n'.length;
    const { hook, editor, page, mine, settles } = await foldingOn('Inside.\n\nxx ok\n');
    let putBack = 0;
    mine.document.text('body').observe((event, transaction) => {
      if (transaction.origin === mine.localOrigin) return;
      for (const op of event.delta) if (typeof op.insert === 'string') putBack += op.insert.length;
    });
    let edited = false;
    mine.document.doc.on('beforeTransaction', (transaction: { origin: unknown }) => {
      const origin = transaction.origin;
      if (edited || typeof origin !== 'symbol' || origin.description !== 'live-put-back') return;
      edited = true;
      mine.edit((document) => document.text('body').delete(body(mine).indexOf('o'), 1));
    });
    let appended = false;
    const append = () => {
      if (putBack === 0 || appended) return;
      appended = true;
      mine.edit((document) => document.text('body').insert(body(mine).length, 'A'));
    };
    if (how === 'observes') mine.document.text('body').observe(append);
    else mine.subscribe(append);
    hook.arm(() => deleteAt(mine, at));
    await saveOutside(editor, page, () => 'Inside.\n\nx ok\n');
    await settles('Inside.\n\nx k\nA');
    expect(edited && appended).toBe(true);
    expect(putBack).toBe(1);
  }

  it('sends an edit made as what goes back begins to go in, and one an observer makes as it sees it, with it', async () => {
    await joinsAndAppends('observes');
  });

  it('sends an edit made as what goes back begins to go in, and one a subscriber makes as it hears it, with it', async () => {
    await joinsAndAppends('status');
  });

  /**
   * `how` throws as it hears what goes back, each time until Yjs has told of
   * its update: a status subscriber or a Yjs observer of the body. The fold
   * still goes out, and both go on.
   */
  async function throwsAsItHears(how: 'status' | 'observes') {
    const at = 'Inside.\n\n'.length;
    const { hook, editor, page, mine, settles } = await foldingOn('Inside.\n\nxx\n');
    let putBack = 0;
    mine.document.text('body').observe((event, transaction) => {
      if (transaction.origin === mine.localOrigin) return;
      for (const op of event.delta) if (typeof op.insert === 'string') putBack += op.insert.length;
    });
    // After the app's own listener: what goes back has been told of.
    let told = false;
    mine.document.doc.on('update', () => {
      if (putBack > 0) told = true;
    });
    let threw = false;
    const fails = () => {
      if (putBack === 0 || told) return;
      threw = true;
      throw new Error('A listener’s own failure');
    };
    if (how === 'observes') mine.document.text('body').observe(fails);
    else mine.subscribe(fails);
    hook.arm(() => deleteAt(mine, at));
    await saveOutside(editor, page, () => 'Inside.\n\nx\n');
    await settles('Inside.\n\nx\n');
    expect(threw).toBe(true);
    // Later edits still go out.
    mine.edit((document) => document.text('body').insert(body(mine).length, 'A'));
    await settles('Inside.\n\nx\nA');
  }

  it('sends the fold and what goes back when a status subscriber throws as it hears it', async () => {
    await throwsAsItHears('status');
  });

  it('sends the fold and what goes back when a Yjs observer throws as it sees it', async () => {
    await throwsAsItHears('observes');
  });

  it('sends an edit made in a transaction of its own under what goes back’s origin once', async () => {
    const at = 'Inside.\n\n'.length;
    const { hook, editor, page, mine, settles } = await foldingOn('Inside.\n\nxx\n');
    // A body observer appends a B as it sees what goes back, in a transaction
    // of its own under the same origin, which Yjs tells of after.
    let appended = false;
    mine.document.text('body').observe((_event, transaction) => {
      const origin = transaction.origin;
      if (appended || typeof origin !== 'symbol' || origin.description !== 'live-put-back') return;
      appended = true;
      mine.document.doc.transact(() => {
        mine.document.text('body').insert(body(mine).length, 'B');
      }, origin);
    });
    hook.arm(() => deleteAt(mine, at));
    await saveOutside(editor, page, () => 'Inside.\n\nx\n');
    // What goes back is sent once, and the B after it.
    await settles('Inside.\n\nx\nB');
    expect(appended).toBe(true);
  });

  /**
   * A doc `how` listener throws once as Yjs tells of what goes back, which
   * leaves Yjs's cleanup unfinished: the document tells of no change after,
   * so the session stops rather than go on sending nothing.
   */
  async function yjsListenerThrows(how: 'update' | 'afterTransactionCleanup') {
    const at = 'Inside.\n\n'.length;
    const { hook, editor, page, mine } = await foldingOn('Inside.\n\nxx\n');
    let threw = false;
    mine.document.doc.on(how, (...args: unknown[]) => {
      // `update` gives the transaction fourth, `afterTransactionCleanup` first.
      const transaction = (how === 'update' ? args[3] : args[0]) as { origin: unknown };
      const origin = transaction.origin;
      if (threw || typeof origin !== 'symbol' || origin.description !== 'live-put-back') return;
      threw = true;
      throw new Error('A listener’s own failure');
    });
    hook.arm(() => deleteAt(mine, at));
    await saveOutside(editor, page, () => 'Inside.\n\nx\n');
    await expect.poll(() => mine.status().state.kind, { timeout: 30_000 }).toBe('stopped');
    expect(threw).toBe(true);
    expect(mine.document.doc._transactionCleanups.length).toBeGreaterThan(0);
  }

  it('stops when a doc update listener throws as Yjs tells of what goes back', async () => {
    await yjsListenerThrows('update');
  });

  it('stops when a doc cleanup listener throws as Yjs tells of what goes back', async () => {
    await yjsListenerThrows('afterTransactionCleanup');
  });

  it('counts what goes back as unsealed for a listener taking the document as it hears it', async () => {
    const at = 'Inside.\n\n'.length;
    const { hook, editor, page, mine, settles } = await foldingOn('Inside.\n\nxx\n');
    let putBack = 0;
    mine.document.text('body').observe((event, transaction) => {
      if (transaction.origin === mine.localOrigin) return;
      for (const op of event.delta) if (typeof op.insert === 'string') putBack += op.insert.length;
    });
    // As recovery would take the document, from a listener hearing what goes back.
    let taken: ReturnType<typeof mine.putBack> | null = null;
    mine.onChange((local) => {
      if (!local && putBack > 0 && !taken) taken = mine.putBack();
    });
    hook.arm(() => deleteAt(mine, at));
    await saveOutside(editor, page, () => 'Inside.\n\nx\n');
    await settles('Inside.\n\nx\n');
    // The document it holds has the x back, which no message sealed yet holds.
    expect(taken).toMatchObject({ ours: { markdown: 'Inside.\n\nx\n' }, unsealed: true });
  });

  it('counts typing made as what goes back is heard as unsealed for a listener taking the document as it hears that', async () => {
    const at = 'Inside.\n\n'.length;
    const { hook, editor, page, mine, settles } = await foldingOn('Inside.\n\nxx\n');
    let putBack = 0;
    mine.document.text('body').observe((event, transaction) => {
      if (transaction.origin === mine.localOrigin) return;
      for (const op of event.delta) if (typeof op.insert === 'string') putBack += op.insert.length;
    });
    // One listener appends an A as it hears what goes back, and another takes
    // the document as recovery would, as it hears that A.
    let appended = false;
    let taken: ReturnType<typeof mine.putBack> | null = null;
    mine.onChange((local) => {
      if (!local && putBack > 0 && !appended) {
        appended = true;
        mine.edit((document) => document.text('body').insert(body(mine).length, 'A'));
      } else if (local && appended && !taken) {
        taken = mine.putBack();
      }
    });
    hook.arm(() => deleteAt(mine, at));
    await saveOutside(editor, page, () => 'Inside.\n\nx\n');
    await settles('Inside.\n\nx\nA');
    // What goes back is sealed by then, but the A isn't yet.
    expect(taken).toMatchObject({ ours: { markdown: 'Inside.\n\nx\nA' }, unsealed: true });
  });

  it('stops when an edit made as what goes back is seen fails as it begins', async () => {
    const at = 'Inside.\n\n'.length;
    const { hook, editor, page, mine } = await foldingOn('Inside.\n\nxx\n');
    // A body observer starts an edit as it sees what goes back, and a
    // `beforeTransaction` listener throws as that edit begins, which leaves
    // Yjs's transaction open for good while its cleanup still finishes.
    let starting = false;
    let threw = false;
    mine.document.doc.on('beforeTransaction', () => {
      if (!starting || threw) return;
      threw = true;
      throw new Error('A listener’s own failure');
    });
    mine.document.text('body').observe((_event, transaction) => {
      const origin = transaction.origin;
      if (starting || typeof origin !== 'symbol' || origin.description !== 'live-put-back') return;
      starting = true;
      mine.edit((document) => document.text('body').insert(body(mine).length, 'A'));
    });
    hook.arm(() => deleteAt(mine, at));
    await saveOutside(editor, page, () => 'Inside.\n\nx\n');
    await expect.poll(() => mine.status().state.kind, { timeout: 30_000 }).toBe('stopped');
    expect(threw).toBe(true);
    expect(mine.document.doc._transaction).not.toBeNull();
    expect(mine.document.doc._transactionCleanups).toEqual([]);
  });

  /**
   * As the visual editor writes the deletion of the first x it holds, just
   * before the fold goes in, `how` throws each time it hears of that edit:
   * a status subscriber, or a doc `update` listener, once.
   */
  async function throwsAsHeldTypingGoesIn(how: 'status' | 'update') {
    const at = 'Inside.\n\n'.length;
    const folding = await foldingOn('Inside.\n\nxx\n');
    const { editor, page, hook, mine } = folding;
    let held = false;
    let writing = false;
    mine.onBeforeRemote((senderId) => {
      if (!held || senderId !== editor.ctx.identity.public.id) return;
      held = false;
      writing = true;
      try {
        deleteAt(mine, at);
      } finally {
        writing = false;
      }
    });
    let threw = false;
    const fails = () => {
      if (!writing || (how === 'update' && threw)) return;
      threw = true;
      throw new Error('A listener’s own failure');
    };
    if (how === 'status') mine.subscribe(fails);
    else mine.document.doc.on('update', fails);
    hook.arm(() => (held = true));
    await saveOutside(editor, page, () => 'Inside.\n\nx\n');
    await expect.poll(() => hook.ran(), { timeout: 30_000 }).toBe(true);
    return { ...folding, threw: () => threw };
  }

  it('sends the fold and what goes back when a status subscriber throws as it hears typing written just before', async () => {
    const { mine, settles, threw } = await throwsAsHeldTypingGoesIn('status');
    await settles('Inside.\n\nx\n');
    expect(threw()).toBe(true);
    // Later edits still go out.
    mine.edit((document) => document.text('body').insert(body(mine).length, 'A'));
    await settles('Inside.\n\nx\nA');
  });

  it('stops when a doc update listener throws as Yjs tells of typing written just before the fold', async () => {
    const { mine, threw } = await throwsAsHeldTypingGoesIn('update');
    await expect
      .poll(() => mine.status().state, { timeout: 30_000 })
      .toEqual({
        kind: 'stopped',
        why: 'a change made outside the live session couldn’t be sent',
        saveOver: null,
        rejoin: true,
      });
    expect(threw()).toBe(true);
    expect(mine.document.doc._transactionCleanups.length).toBeGreaterThan(0);
  });

  it('tells a subscriber of a stop and then a close made as another hears what goes back', async () => {
    const at = 'Inside.\n\n'.length;
    const { hook, editor, page, mine } = await foldingOn('Inside.\n\nxx\n');
    let putBack = 0;
    mine.document.text('body').observe((event, transaction) => {
      if (transaction.origin === mine.localOrigin) return;
      for (const op of event.delta) if (typeof op.insert === 'string') putBack += op.insert.length;
    });
    // The first subscriber stops the session, then closes it, as it hears what goes back.
    let acted = false;
    mine.subscribe(() => {
      if (acted || putBack === 0 || mine.status().state.kind !== 'live') return;
      acted = true;
      mine.regionIs({ kind: 'owner' });
      mine.close();
    });
    const heard: string[] = [];
    mine.subscribe(() => {
      if (acted) heard.push(mine.status().state.kind);
    });
    hook.arm(() => deleteAt(mine, at));
    await saveOutside(editor, page, () => 'Inside.\n\nx\n');
    await expect.poll(() => mine.status().state.kind, { timeout: 30_000 }).toBe('left');
    expect(putBack).toBe(1);
    // In turn: the notice it was being told, then the stop, with what it
    // says of joining again, then the close, once the fold is in (#1076).
    expect(heard.slice(0, 3)).toEqual(['live', 'stopped', 'left']);
  });

  it('keeps an edit a listener makes as it hears what goes back', async () => {
    const at = 'Inside.\n\n'.length;
    const { hook, editor, page, mine, settles } = await foldingOn('Inside.\n\nxx\n');
    let putBack = 0;
    mine.document.text('body').observe((event, transaction) => {
      if (transaction.origin === mine.localOrigin) return;
      for (const op of event.delta) if (typeof op.insert === 'string') putBack += op.insert.length;
    });
    // The first listener appends as it hears what goes back.
    let appended = false;
    mine.onChange((local) => {
      if (local || putBack === 0 || appended) return;
      appended = true;
      mine.edit((document) => document.text('body').insert(body(mine).length, 'A'));
    });
    hook.arm(() => deleteAt(mine, at));
    await saveOutside(editor, page, () => 'Inside.\n\nx\n');
    await settles('Inside.\n\nx\nA');
  });

  it('makes edits written as an editor hears what goes back in order, and keeps a writer’s failure its own', async () => {
    const at = 'Inside.\n\n'.length;
    const { hook, editor, page, mine, settles } = await foldingOn('Inside.\n\nxx\n');
    let putBack = 0;
    mine.document.text('body').observe((event, transaction) => {
      if (transaction.origin === mine.localOrigin) return;
      for (const op of event.delta) if (typeof op.insert === 'string') putBack += op.insert.length;
    });
    let heard = false;
    const hears = (local: boolean) => !local && putBack > 0 && !heard;
    // One writer fails as it hears what goes back.
    mine.onChange((local) => {
      if (hears(local)) {
        mine.edit(() => {
          throw new Error('A writer’s own failure');
        });
      }
    });
    // Another writes twice, each at the end of the text as it is.
    mine.onChange((local) => {
      if (!hears(local)) return;
      heard = true;
      for (const letter of ['A', 'B']) {
        const end = body(mine).length;
        mine.edit((document) => document.text('body').insert(end, letter));
      }
    });
    hook.arm(() => deleteAt(mine, at));
    await saveOutside(editor, page, () => 'Inside.\n\nx\n');
    await settles('Inside.\n\nx\nAB');
    expect(putBack).toBe(1);
  });

  /**
   * The session stops as the fold goes in (#1076): `how`, as a listener
   * hears of the fold's change (`hears`) or is told just before it goes in
   * (`before`). What goes back still goes into the document it stopped
   * with, never sent, and counts as unsealed, so settling writes one `x`;
   * a subscriber hears of the stop only once it is in.
   */
  async function stopsAsItGoesIn(
    how: 'doubt' | 'region' | 'close' | 'recheck',
    when: 'hears' | 'before',
    {
      then = () => {},
      wanted = 'Inside.\n\nx\n',
    }: {
      /** Run as the stop is made: as an editor writes what it holds. */
      then?: (mine: LiveParticipant) => void;
      wanted?: string;
    } = {},
  ) {
    const at = 'Inside.\n\n'.length;
    const { owner, editor, page, shareId, hook, mine } = await foldingOn('Inside.\n\nxx\n');
    let putBack = 0;
    mine.document.text('body').observe((event, transaction) => {
      if (transaction.origin === mine.localOrigin) return;
      for (const op of event.delta) if (typeof op.insert === 'string') putBack += op.insert.length;
    });
    let changing = false;
    const marks = owner.ctx.marks as { pending?: () => readonly unknown[] };
    marks.pending = () => (changing ? [{ spaceId: page.spaceId, shareId }] : []);
    let acted = false;
    const act = () => {
      if (acted) return;
      acted = true;
      if (how === 'doubt' || how === 'recheck') changing = true;
      if (how === 'recheck') void mine.recheck();
      if (how === 'region') mine.regionIs({ kind: 'owner' });
      if (how === 'close') mine.close();
      then(mine);
    };
    if (when === 'hears') {
      mine.onChange((local) => {
        if (!local && hook.ran()) act();
      });
    } else {
      mine.onBeforeRemote((senderId) => {
        if (hook.ran() && senderId === editor.ctx.identity.public.id) act();
      });
    }
    // What a subscriber reads as it hears of the stop.
    const heard: { kind: string; body: string; unsealed: boolean }[] = [];
    mine.subscribe(() => {
      const { kind } = mine.status().state;
      if (kind !== 'live')
        heard.push({ kind, body: body(mine), unsealed: mine.putBack().unsealed });
    });
    hook.arm(async () => {
      deleteAt(mine, at);
      await mine.flush();
    });
    await saveOutside(editor, page, () => 'Inside.\n\nx\n');
    await expect.poll(() => mine.status().state.kind, { timeout: 30_000 }).not.toBe('live');
    expect(acted).toBe(true);
    if (how === 'doubt') {
      // Not stopped yet as it goes in: what goes back is sealed alone, never
      // sent as the session stops at its next send (#1146).
      expect(putBack).toBe(1);
      expect(body(mine)).toBe(wanted);
      expect(mine.settled()).toMatchObject({ payload: { markdown: wanted }, saved: false });
      return { state: mine.status().state, mine };
    }
    expect(putBack).toBe(1);
    expect(body(mine)).toBe(wanted);
    expect(mine.putBack().unsealed).toBe(true);
    expect(mine.settled()).toMatchObject({ payload: { markdown: wanted }, saved: false });
    expect(heard[0]).toEqual({ kind: mine.status().state.kind, body: wanted, unsealed: true });
    return { state: mine.status().state, mine };
  }

  it('puts back while access to the page is in doubt as the fold goes in, never sent once it stops (#1146)', async () => {
    expect((await stopsAsItGoesIn('doubt', 'hears')).state).toEqual({
      kind: 'stopped',
      why: 'A change of the share is waiting for its answer',
      saveOver: null,
      rejoin: true,
    });
  });

  it('puts back into the stopped document when a listener stops the session as it hears the fold', async () => {
    expect((await stopsAsItGoesIn('region', 'hears')).state.kind).toBe('stopped');
  });

  it('puts back into the closed document when a listener closes the window as it hears the fold', async () => {
    expect((await stopsAsItGoesIn('close', 'hears')).state.kind).toBe('left');
  });

  it('puts back into the stopped document when a listener stops the session just before the fold goes in', async () => {
    expect((await stopsAsItGoesIn('region', 'before')).state.kind).toBe('stopped');
  });

  it('puts back into the stopped document when a listener rechecks access just before the fold goes in', async () => {
    expect((await stopsAsItGoesIn('recheck', 'before')).state).toEqual({
      kind: 'stopped',
      why: 'A change of the share is waiting for its answer',
      saveOver: null,
      rejoin: true,
    });
  });

  it('keeps what an editor writes as a listener stops the session just before the fold goes in', async () => {
    const { state } = await stopsAsItGoesIn('region', 'before', {
      then: (mine) => mine.edit((document) => document.text('body').insert(0, 'A')),
      wanted: 'AInside.\n\nx\n',
    });
    expect(state.kind).toBe('stopped');
  });

  it('settles, asked as a listener closes the window hearing the fold, on what goes back', async () => {
    const asked: { settling?: ReturnType<LiveParticipant['settle']> } = {};
    await stopsAsItGoesIn('close', 'hears', { then: (mine) => (asked.settling = mine.settle()) });
    expect(await asked.settling).toMatchObject({ payload: { markdown: 'Inside.\n\nx\n' } });
  });

  it('puts the fold in and says it is saved before stopping over waiting typing too large to send', async () => {
    const at = 'Inside.\n\n'.length;
    const { editor, page, hook, mine, theirs } = await foldingOn('Inside.\n\nxx\n');
    // As the visual editor writes what it holds just before the fold, by
    // the editor, goes in: the first x deleted, and more typed than one
    // message holds, none of it sent yet.
    let held = false;
    mine.onBeforeRemote((senderId) => {
      if (!held || senderId !== editor.ctx.identity.public.id) return;
      held = false;
      mine.edit((document) => {
        const text = document.text('body');
        text.delete(at, 1);
        text.insert(0, 'a'.repeat(MOST + 1));
      });
    });
    hook.arm(() => (held = true));
    await saveOutside(editor, page, () => 'Inside.\n\nx\n');
    await expect
      .poll(() => mine.status().state, { timeout: 30_000 })
      .toEqual({
        kind: 'stopped',
        why: 'a change is too large to send',
        saveOver: null,
        rejoin: false,
      });
    // The fold went in for everyone, said to be saved, before the stop.
    const further = hook.sent.filter((one) => one.further).flatMap((one) => one.kinds);
    expect(further).toEqual(expect.arrayContaining(['update', 'saved']));
    await expect.poll(() => body(theirs), { timeout: 30_000 }).toBe('Inside.\n\nx\n');
    await expect.poll(() => theirs.status().saved, { timeout: 30_000 }).toBe(true);
    expect(theirs.status().state).toEqual({ kind: 'live' });
  });
});

/** Where the character at `at` went, by a Yjs text delta; null once deleted. */
function follow(
  at: number,
  delta: readonly { insert?: unknown; delete?: number | undefined; retain?: number | undefined }[],
): number | null {
  let old = 0;
  let moved = at;
  for (const op of delta) {
    if (old > at) break;
    if (op.retain !== undefined) old += op.retain;
    else if (op.delete !== undefined) {
      if (at < old + op.delete) return null;
      moved -= op.delete;
      old += op.delete;
    } else if (typeof op.insert === 'string') moved += op.insert.length;
  }
  return moved;
}
