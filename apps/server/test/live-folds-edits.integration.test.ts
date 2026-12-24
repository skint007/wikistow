// The person's edit while a fold goes into the live session (#1001). Apart from
// live-folds.integration.test.ts for its time.
import { changeText, type LiveParticipant } from '@wikistow/client/live';
import { describe, expect, it } from 'vite-plus/test';
import { draftOf } from './support/content.ts';
import { body, join, saveOutside, setBody } from './support/live-folds.ts';
import { t, withLiveServer } from './support/live-server.ts';
import { atFurtherJoin, sharedPage } from './support/live.ts';

withLiveServer();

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
