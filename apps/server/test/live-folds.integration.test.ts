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
import { ApiError } from '@wikistow/client/api';
import {
  joinLive,
  type LiveParticipant,
  LivePublishStopped,
  participantPorts,
  sessionState,
  withoutLive,
} from '@wikistow/client/live';
import { liveRoutes, pageRoutes, type RevisionId } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { draftOf } from './support/content.ts';
import { body, gate, join, joinWaiting, saveOutside, setBody, size } from './support/live-folds.ts';
import { liveOf } from './support/live-participant.ts';
import { open, type Page, t, withLiveServer } from './support/live-server.ts';
import { sharedPage } from './support/live.ts';
import type { Person } from './support/sharing.ts';

withLiveServer();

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

  it('merges a draft from the fold beneath it, while that one is still being counted (#1905)', async () => {
    const { owner, page } = await sharedPage(t);
    const before = await join(owner, page, { leaves: true });
    setBody(before, 'One.');
    expect(await before.saveNow()).toBe(true);
    await before.leave();
    // As a person's queue sends two changes made offline, the page opened in between.
    const first = await saveOutside(owner, page, () => 'One. Two.');
    const between = await join(owner, page, { leaves: true });
    await expect.poll(() => between.status().saved, { timeout: 30_000 }).toBe(true);
    expect(body(between)).toBe('One. Two.');
    await between.leave();
    await saveOutside(owner, page, () => 'One. Two. Three.');

    // The count of the first fold reads its draft slowly: only once the
    // second's fold has walked past that draft, or waits for the count.
    let opens = 0;
    let walked = () => {};
    const walk = new Promise<void>((resolve) => (walked = resolve));
    const late = await join(owner, page, {
      leaves: true,
      ports: (ports) => {
        const openDraft = ports.openDraft.bind(ports);
        ports.openDraft = async (revision) => {
          const reading = revision === first ? ++opens : 0;
          if (reading === 1) await walk;
          const opened = await openDraft(revision);
          // The walk's own steps after its read, which wait on nothing outside.
          if (reading === 2) setTimeout(walked, 50);
          return opened;
        };
      },
    });
    await expect.poll(() => late.status().saved, { timeout: 30_000 }).toBe(true);
    expect(opens).toBeGreaterThan(1);
    // Nobody else typed: nothing to review, and the newer text stands.
    expect([body(late), late.status().notes]).toEqual(['One. Two. Three.', []]);
  });

  /** A page whose session holds a fold placed of `first`, with a later draft from outside on top, and nobody in it. */
  async function foldBeneath() {
    const { owner, editor, page } = await sharedPage(t);
    const before = await join(owner, page, { leaves: true });
    setBody(before, 'One.\n');
    expect(await before.saveNow()).toBe(true);
    await before.leave();
    const first = await saveOutside(owner, page, () => 'One. Two.\n');
    const between = await join(owner, page, { leaves: true });
    await expect.poll(() => between.status().saved, { timeout: 30_000 }).toBe(true);
    await between.leave();
    await saveOutside(owner, page, () => 'One. Two. Three.\n');
    return { owner, editor, page, first };
  }

  it('counts a fold beneath again where its draft couldn’t be read at first (#1905)', async () => {
    const { owner, page, first } = await foldBeneath();
    let opens = 0;
    const late = await join(owner, page, {
      leaves: true,
      ports: (ports) => {
        const openDraft = ports.openDraft.bind(ports);
        ports.openDraft = async (revision) => {
          if (revision === first && ++opens === 1) throw new Error('unread');
          return openDraft(revision);
        };
      },
    });
    await expect.poll(() => late.status().saved, { timeout: 30_000 }).toBe(true);
    expect([body(late), late.status().notes]).toEqual(['One. Two. Three.\n', []]);
  });

  it('stays in the session where another app folded the head as it waited (#1905)', async () => {
    const { owner, editor, page, first } = await foldBeneath();
    let read = () => {};
    const reading = new Promise<void>((resolve) => (read = resolve));
    let visible = true;
    let asked = 0;
    const late = await join(owner, page, {
      leaves: true,
      ports: (ports) => {
        const openDraft = ports.openDraft.bind(ports);
        ports.visible = () => visible;
        ports.openDraft = async (revision) => {
          // Its count of the fold beneath holds its own fold of the head.
          if (revision === first && ++asked === 1) await reading;
          return openDraft(revision);
        };
      },
    });
    await expect.poll(() => asked).toBeGreaterThan(1);
    // The other saves now, and folds the head in with its own typing, in a save.
    visible = false;
    late.presenceChanged();
    const other = await join(editor, page, { leaves: true });
    setBody(other, `${body(other)}\nTheirs.\n`);
    await expect.poll(() => other.status().saved, { timeout: 40_000 }).toBe(true);
    expect(body(other)).toBe('One. Two. Three.\n\nTheirs.\n');
    // It has opened that draft, as it does within 10 s, while its own fold waits.
    const { revisionId: folded } = await draftOf(editor.ctx, page);
    await expect.poll(() => late.sessionDrafts(), { timeout: 30_000 }).toContain(folded);
    read();
    await expect.poll(() => body(late), { timeout: 30_000 }).toBe(body(other));
    await expect.poll(() => late.status().saved, { timeout: 30_000 }).toBe(true);
    expect(late.status().state).toEqual({ kind: 'live' });
  });

  describe('with the editor showing that draft as it joins (#1994)', () => {
    /** A page whose session, nobody in it, has the draft `before`, and then `outside` from this device's queue. */
    async function sentAfter(before: string, outside: string) {
      const { owner, editor, page } = await sharedPage(t);
      const first = await join(owner, page, { leaves: true });
      setBody(first, before);
      expect(await first.saveNow()).toBe(true);
      await first.leave();
      await saveOutside(owner, page, () => outside);
      return { owner, editor, page };
    }

    it('binds the editor once the draft counts, alone, where the fold saves nothing', async () => {
      const { owner, page } = await sentAfter('One.', 'One. Two.');
      const { joined, shown, lacks, heard } = await joinWaiting(owner, page);
      expect([lacks, body(joined)]).toEqual([true, 'One.']);
      await expect.poll(() => heard.length).toBe(1);
      expect(heard).toEqual([
        { kind: 'bind', last: true, body: 'One. Two.', head: shown.revisionId },
      ]);
      expect((await draftOf(owner.ctx, page)).revisionId).toBe(shown.revisionId);
    });

    const unevenList = ['- One\n   - Two\n', '- One\n   - Two\n  - Three\n'] as const;

    it('binds it before the fold saves, where the merge writes other text than the draft', async () => {
      const { owner, page } = await sentAfter(...unevenList);
      const { joined, shown, heard } = await joinWaiting(owner, page);
      await expect.poll(() => heard.length).toBe(2);
      expect(heard.map(({ kind, head }) => [kind, head])).toEqual([
        ['bind', shown.revisionId],
        ['save', shown.revisionId],
      ]);
      await expect.poll(() => joined.status().saved).toBe(true);
      expect((await draftOf(owner.ctx, page)).revisionId).not.toBe(shown.revisionId);
      expect(body(joined)).toContain('- Three');
    });

    it('binds it before the fold saves, where the session holds typing no draft has', async () => {
      const { owner, page } = await sharedPage(t);
      const first = await join(owner, page, { leaves: true });
      setBody(first, 'One.\n\nTwo.\n');
      expect(await first.saveNow()).toBe(true);
      setBody(first, 'One. Mid\n\nTwo.\n');
      await first.flush();
      // Gone as a locked vault is, its typing in the session alone.
      first.close();
      await saveOutside(owner, page, () => 'One.\n\nTwo.\n\nThree.\n');
      const { joined, shown, lacks, heard } = await joinWaiting(owner, page);
      expect(lacks).toBe(true);
      await expect.poll(() => heard.length).toBeGreaterThan(1);
      expect(heard.slice(0, 2).map(({ kind, head }) => [kind, head])).toEqual([
        ['bind', shown.revisionId],
        ['save', shown.revisionId],
      ]);
      await expect.poll(() => body(joined)).toBe('One. Mid\n\nTwo.\n\nThree.\n');
    });

    it('folds the draft in again where binding put something in, so the texts keep their order', async () => {
      const { owner, page } = await sentAfter(
        'Top.\n\nOne.\n\n- a\n   - b\n',
        'Top.\n\nOne.\n\n- a\n   - b\n  - c\n',
      );
      const { joined, heard } = await joinWaiting(owner, page, {
        puts: (live) => setBody(live, `${body(live)}\nThree.\n`),
      });
      await expect.poll(() => heard.length).toBeGreaterThan(1);
      // The fold made before that went in is never saved: the one that is holds it.
      expect(heard.map(({ kind }) => kind).slice(0, 2)).toEqual(['bind', 'save']);
      expect(heard[1]?.saved).toContain('Three.');
      expect(heard[1]?.saved).toContain('- c');
      await expect.poll(() => joined.status().saved).toBe(true);
    });

    it('binds nobody while a fold is on its way, so what that puts in keeps its place', async () => {
      const { owner, editor, page } = await sentAfter('One.\n', 'One.\n\nTwo.\n');
      const held = Promise.withResolvers<void>();
      const folding = Promise.withResolvers<void>();
      const api = createApiClient({
        // The fold's own join is made by its first message, which waits here.
        async fetch(input, init) {
          if (typeof init?.body === 'string' && init.body.includes('"parent"')) {
            folding.resolve();
            await held.promise;
          }
          return owner.browser.fetch(input, init);
        },
      });
      const { joined, heard } = await joinWaiting(owner, page, {
        ctx: { ...owner.ctx, api },
        puts: (live) => setBody(live, `${body(live)}\nThree.\n`),
      });
      await folding.promise;
      const other = await join(editor, page, { leaves: true });
      await expect.poll(() => joined.status().people.length).toBe(1);
      expect(heard).toEqual([]);
      held.resolve();
      await expect.poll(() => heard.length).toBeGreaterThan(0);
      expect(heard[0]).toMatchObject({ kind: 'bind', body: 'One.\n\nTwo.\n' });
      await expect.poll(() => body(other)).toBe('One.\n\nTwo.\n\nThree.\n');
      await other.leave();
    });

    it('doesn’t wait for a draft the page has moved on from, which is never folded in', async () => {
      const { owner, page } = await sentAfter(...unevenList);
      const shown = await draftOf(owner.ctx, page);
      // Folded in with a save, and typed on since.
      const between = await join(owner, page, { leaves: true });
      await expect.poll(() => body(between)).toContain('- Three');
      await expect.poll(() => between.status().saved).toBe(true);
      setBody(between, 'Since.');
      expect(await between.saveNow()).toBe(true);
      await between.leave();
      const here = async () =>
        (await liveOf(owner, page.pageId)).open?.joins.filter((listed) => listed.present);
      await expect.poll(here).toEqual([]);
      const ports = participantPorts(owner.ctx, page, () => shown.region, {
        live: { fetch: owner.browser.fetch },
      });
      const joined = await joinLive(ports, shown);
      if (!('start' in joined)) throw new Error('not joined');
      open.push(joined);
      expect([body(joined), joined.lacks(shown)]).toEqual(['Since.', false]);
    });

    it('doesn’t wait for a draft the session started from, whatever it typed since', async () => {
      const { owner, page } = await sharedPage(t);
      const shown = await draftOf(owner.ctx, page);
      const first = await join(owner, page, { leaves: true });
      setBody(first, 'Typed, in no draft.\n');
      await first.flush();
      first.close();
      expect((await draftOf(owner.ctx, page)).revisionId).toBe(shown.revisionId);
      const { joined, lacks } = await joinWaiting(owner, page);
      expect([body(joined), lacks]).toEqual(['Typed, in no draft.\n', false]);
    });

    it('binds the editor after 5 seconds all the same, where the fold can’t be made', async () => {
      const { owner, page } = await sentAfter('One.', 'One. Two.');
      const shown = await draftOf(owner.ctx, page);
      const { lacks, heard } = await joinWaiting(owner, page, {
        // The draft can't be opened, so nothing can be folded in.
        ports: (ports) => {
          const openDraft = ports.openDraft.bind(ports);
          ports.openDraft = (revision) =>
            revision === shown.revisionId
              ? Promise.reject(new Error('unread'))
              : openDraft(revision);
        },
      });
      expect(lacks).toBe(true);
      await expect.poll(() => heard.length).toBe(1);
      expect(heard[0]).toMatchObject({ kind: 'bind', last: true, body: 'One.' });
    });

    it('saves nothing where the editor can’t be bound, and leaves the draft the head', async () => {
      const { owner, page } = await sentAfter(...unevenList);
      const { joined, shown, heard } = await joinWaiting(owner, page, { typed: true });
      await expect.poll(() => joined.status().state.kind).toBe('left');
      expect(heard.map(({ kind, last }) => [kind, last])).toEqual([['bind', true]]);
      expect((await draftOf(owner.ctx, page)).revisionId).toBe(shown.revisionId);
      // The next join folds it in at once: the grant went with the one that left.
      const again = await joinWaiting(owner, page);
      await expect.poll(() => again.joined.status().saved).toBe(true);
      expect(body(again.joined)).toContain('- Three');
    });

    it('never waits beside anyone else, the person’s own other window included', async () => {
      const { owner, page } = await sharedPage(t);
      // The other window can't open the draft that comes, so it hasn't folded it in.
      let unread = false;
      const other = await join(owner, page, {
        leaves: true,
        ports: (ports) => {
          const openDraft = ports.openDraft.bind(ports);
          ports.openDraft = (revision) =>
            unread ? Promise.reject(new Error('unread')) : openDraft(revision);
        },
      });
      setBody(other, 'One.');
      expect(await other.saveNow()).toBe(true);
      unread = true;
      await saveOutside(owner, page, () => 'One. Two.');
      const { joined, lacks, heard } = await joinWaiting(owner, page);
      expect([body(joined), lacks, heard]).toEqual(['One.', false, []]);
    });

    it('asks for the editor at once as someone else joins, and again if it can’t be yet', async () => {
      const { owner, editor, page } = await sentAfter('One.', 'One. Two.');
      const shown = await draftOf(owner.ctx, page);
      let read = () => {};
      const reading = new Promise<void>((resolve) => (read = resolve));
      const ports = participantPorts(owner.ctx, page, () => shown.region, {
        live: { fetch: owner.browser.fetch },
      });
      const openDraft = ports.openDraft.bind(ports);
      let started = false;
      ports.openDraft = async (revision) => {
        // Its own fold waits for this.
        if (started) await reading;
        return openDraft(revision);
      };
      const joined = await joinLive(ports, shown);
      if (!('start' in joined)) throw new Error('not joined');
      open.push(joined);
      expect(joined.lacks(shown)).toBe(true);
      started = true;
      const asked: [boolean, string][] = [];
      joined.start({
        draft: shown.revisionId,
        bind(last) {
          asked.push([last, body(joined)]);
          return last;
        },
      });
      const other = await join(editor, page, { leaves: true });
      await expect.poll(() => asked[0]).toEqual([false, 'One.']);
      read();
      await expect.poll(() => asked.at(-1)).toEqual([true, 'One. Two.']);
      await other.leave();
    });
  });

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
