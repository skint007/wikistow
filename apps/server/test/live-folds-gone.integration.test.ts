// A draft folded into the live session once its writer went. Apart from
// live-folds.integration.test.ts for its time: each test waits for the writer
// to be listed as gone.
import type { LiveParticipant } from '@wikistow/client/live';
import { describe, expect, it } from 'vite-plus/test';
import { draftOf } from './support/content.ts';
import { body, join, saveOutside, setBody } from './support/live-folds.ts';
import { t, withLiveServer } from './support/live-server.ts';
import { sharedPage } from './support/live.ts';

withLiveServer();

describe('a draft saved from outside a live session', () => {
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
});
