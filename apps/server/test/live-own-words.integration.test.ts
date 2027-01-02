// A person's own words, typed in a page's live session as the connection
// drops in mid-sentence (#1988): the session took some of them, no draft
// holds those, and the device keeps the whole text and sends it as a draft
// from outside. The next app in the session folds it in, and the words both
// hold are never taken for two people's.
import {
  createApiClient,
  createPageWriter,
  memoryKeptStore,
  openSession,
  serverWrites,
} from '@wikistow/client';
import { joinLive, type LiveParticipant, participantPorts } from '@wikistow/client/live';
import { describe, expect, it } from 'vite-plus/test';
import { draftOf } from './support/content.ts';
import { body, join, saveOutside, setBody } from './support/live-folds.ts';
import { open, type Page, t, withLiveServer } from './support/live-server.ts';
import { sharedPage } from './support/live.ts';
import type { Person } from './support/sharing.ts';

withLiveServer();

/** What became of the last message as the connection went. */
type Last = 'answered' | 'taken, its answer lost' | 'never there';

/** Keep what `joined` holds on `person`'s device, as the page does before a lock, and leave. */
async function keepAndGo(ctx: Person['ctx'], page: Page, joined: LiveParticipant) {
  const putBack = joined.putBack();
  const { sessionId, joinId, ours, outside, outsideSeq, seq, unsealed, uncertain } = putBack;
  const { queue } = ctx.keptContent!;
  await createPageWriter({ queue, server: serverWrites(ctx), isOnline: () => true })
    .draft(page, { seen: null })
    .keep({
      basedOn: joined.status().checked,
      region: null,
      payload: ours!,
      live: {
        base: outside!,
        typed: ours!,
        sessionId,
        joinId,
        baseSeq: outsideSeq,
        seq: unsealed ? null : seq,
        putIn: null,
      },
      liveInDoubt: uncertain,
      served: putBack.served(),
    });
  joined.close();
}

/** `One.` saved in a session, ` Mid` typed as the connection goes, and ` Two.` after: kept on the device. */
async function droppedInMidSentence(last: Last) {
  const { owner, editor, page } = await sharedPage(t);
  const ctx = await openSession(owner.ctx.api, owner.vault, { content: memoryKeptStore() });
  let gone: Last | null = null;
  const sent = Promise.withResolvers<void>();
  const api = createApiClient({
    async fetch(input, init) {
      if (!gone) return owner.browser.fetch(input, init);
      if (gone === 'taken, its answer lost' && String(input).endsWith('/messages')) {
        await owner.browser.fetch(input, init);
      }
      if (String(input).endsWith('/messages')) sent.resolve();
      throw new TypeError('Failed to fetch');
    },
  });
  const joined = await join(owner, page, { ctx: { ...ctx, api }, leaves: true });
  setBody(joined, 'One.\n\nLast.\n');
  expect(await joined.saveNow()).toBe(true);
  if (last === 'answered') {
    setBody(joined, 'One. Mid\n\nLast.\n');
    await joined.flush();
    gone = last;
  } else {
    gone = last;
    setBody(joined, 'One. Mid\n\nLast.\n');
    await sent.promise;
  }
  setBody(joined, 'One. Mid Two.\n\nLast.\n');
  await keepAndGo(ctx, page, joined);
  return { owner: { ...owner, ctx }, editor, page, queue: ctx.keptContent!.queue };
}

describe('a person’s own words in the session and in the draft sent after (#1988)', () => {
  for (const last of ['answered', 'taken, its answer lost', 'never there'] as const) {
    it(`are never theirs to review, the last message ${last}`, async () => {
      const { owner, page, queue } = await droppedInMidSentence(last);
      expect(await queue.send(owner.ctx)).toBe('sent');
      const back = await join(owner, page, { leaves: true });
      expect(body(back)).toBe(last === 'never there' ? 'One.\n\nLast.\n' : 'One. Mid\n\nLast.\n');
      await expect.poll(() => body(back)).toBe('One. Mid Two.\n\nLast.\n');
      await expect.poll(() => back.status().saved).toBe(true);
      expect(back.status().notes).toEqual([]);
      expect((await draftOf(owner.ctx, page)).payload.markdown).toBe('One. Mid Two.\n\nLast.\n');
    });
  }

  it('say nothing of what the session holds while it is served in part, the rest still to come', async () => {
    const { owner, page } = await droppedInMidSentence('answered');
    let kept = 0;
    const api = createApiClient({
      async fetch(input, init) {
        const answer = await owner.browser.fetch(input, init);
        if (!String(input).endsWith(`/pages/${page.pageId}/live`)) return answer;
        // Cut short before the last message, as a long session's first part is.
        const served = (await answer.json()) as {
          open: { messages: { position: number }[]; position: number; complete: boolean };
        };
        kept = served.open.messages.length;
        served.open.position = (served.open.messages.pop()?.position ?? 1) - 1;
        served.open.complete = false;
        return Response.json(served);
      },
    });
    const shown = await draftOf(owner.ctx, page);
    const ports = participantPorts({ ...owner.ctx, api }, page, () => shown.region, {
      live: { fetch: owner.browser.fetch },
    });
    const back = await joinLive(ports, shown);
    if (!('start' in back)) throw new Error('not joined');
    open.push(back);
    const { queue } = owner.ctx.keptContent!;
    const entry = (await queue.entryNow(page.pageId))!;
    const { joinId } = entry.live!;
    expect([kept > 1, body(back)]).toEqual([true, 'One.\n\nLast.\n']);
    expect(back.placedExactly(joinId)).toBeNull();
    back.start();
    await expect.poll(() => back.placedExactly(joinId)).not.toBeNull();
    const [served] = await queue.typedLive.servedOf(entry);
    expect(back.placedExactly(joinId)).toBe(served?.seq);
  });

  // As where the page is typed in on that draft before the session has it, and saved outside (#1994).
  it('are never theirs to review where a further draft was saved on the one sent, before its fold', async () => {
    const { owner, page, queue } = await droppedInMidSentence('answered');
    expect(await queue.send(owner.ctx)).toBe('sent');
    await saveOutside(owner, page, (now) => now.replace('Two.', 'Two, then.'));
    await saveOutside(owner, page, (now) => now.replace('Last.', 'Last. Three.'));
    const back = await join(owner, page, { leaves: true });
    await expect.poll(() => body(back)).toBe('One. Mid Two, then.\n\nLast. Three.\n');
    await expect.poll(() => back.status().saved).toBe(true);
    expect(back.status().notes).toEqual([]);
  });

  it('wait for review where that further draft changes what someone else typed in the session since', async () => {
    const { owner, editor, page, queue } = await droppedInMidSentence('answered');
    await changedSince(editor, page, (now) => now.replace('Last.', 'Last, in the session.'));
    expect(await queue.send(owner.ctx)).toBe('sent');
    await saveOutside(owner, page, (now) => now.replace('Last.', 'Last, in a draft.'));
    const back = await join(owner, page, { leaves: true });
    await expect.poll(() => back.status().notes.length).toBe(1);
    // All of it from the last session draft, as Review works it out again, never half from the texts kept.
    expect(body(back)).toBe('One. Mid\n\nLast, in the session.\n');
    expect(back.status().notes[0]!.parts).toEqual(['body:0-1', 'body:2-3']);
    const opened = await back.openNote(back.status().notes[0]!.revision);
    expect(opened?.theirs.markdown).toBe('One. Mid Two.\n\nLast, in a draft.\n');
  });

  // What the session took of theirs isn't known here, so nothing is guessed from it.
  it('wait for review where someone else’s draft is on it, never putting their half-sent words in twice', async () => {
    const { owner, editor, page, queue } = await droppedInMidSentence('answered');
    await changedSince(editor, page, (now) => now.replace('Last.', 'Theirs, ha\n\nLast.'));
    expect(await queue.send(owner.ctx)).toBe('sent');
    await saveOutside(editor, page, (now) =>
      now.replace('Last.', 'Theirs, half a sentence.\n\nLast.'),
    );
    const back = await join(owner, page, { leaves: true });
    await expect.poll(() => back.status().notes.length).toBe(1);
    expect(body(back)).toBe('One. Mid\n\nTheirs, ha\n\nLast.\n');
  });

  /** The editor changes the session's text after the drop, in no draft, and goes. */
  async function changedSince(editor: Person, page: Page, change: (now: string) => string) {
    const theirs = await join(editor, page, { leaves: true });
    setBody(theirs, change(body(theirs)));
    await theirs.flush();
    theirs.close();
  }

  it('go in beside what someone else typed elsewhere since', async () => {
    const { owner, editor, page, queue } = await droppedInMidSentence('answered');
    await changedSince(editor, page, (now) => now.replace('Last.', 'Last, theirs.'));
    expect(await queue.send(owner.ctx)).toBe('sent');
    const back = await join(owner, page, { leaves: true });
    await expect.poll(() => body(back)).toBe('One. Mid Two.\n\nLast, theirs.\n');
    expect(back.status().notes).toEqual([]);
  });

  it('wait for review where someone else changed the same words since', async () => {
    const { owner, editor, page, queue } = await droppedInMidSentence('answered');
    await changedSince(editor, page, (now) => now.replace('Mid', 'Mid, theirs'));
    expect(await queue.send(owner.ctx)).toBe('sent');
    const back = await join(owner, page, { leaves: true });
    await expect.poll(() => back.status().notes.length).toBe(1);
    expect(body(back)).toBe('One. Mid, theirs\n\nLast.\n');
    const opened = await back.openNote(back.status().notes[0]!.revision);
    expect(opened?.theirs.markdown).toBe('One. Mid Two.\n\nLast.\n');
  });
});
