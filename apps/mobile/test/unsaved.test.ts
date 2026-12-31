import { describe, expect, it, vi } from 'vite-plus/test';
import {
  dismissRescued,
  editorOpened,
  keepEditsBeforeLock,
  keptOf,
  keptText,
  lockUnlessStayed,
  rescue,
  rescueEdits,
  rescuedTexts,
  saveEditorsOf,
  settleBeforeLeaving,
  settleEdits,
  type Kept,
  type OpenEditor,
} from '../src/unsaved.ts';

/** A lock still wanted, as most are. */
const still = () => true;

/** Text alone kept, as most editors keep it. */
const kept = (text: string): Kept => ({ text, title: null, places: [] });

/** An editor as lock, sign-out and the server's sign-out see it. */
function editor(
  state: {
    unsaved?: boolean;
    /** What its save does, refused as the session ended (`signedOut`). */
    refused?: () => void;
    text?: string | null;
    pageId?: string;
    settling?: Promise<void>;
    /** What its page takes to say its text, as it is kept. */
    reading?: Promise<void>;
  } = {},
) {
  const calls: string[] = [];
  const open: OpenEditor = {
    ...(state.pageId && { pageId: state.pageId }),
    settle: async () => {
      calls.push('settle');
      await state.settling;
      state.refused?.();
    },
    unsaved: () => state.unsaved ?? false,
    close: () => void calls.push('close'),
    resume: () => void calls.push('resume'),
    capture: async () => {
      calls.push('capture');
      await state.reading;
      return state.text ? kept(state.text) : null;
    },
  };
  const closing = editorOpened(open);
  return { calls, closing };
}

describe('what lock and sign-out do with an open editor', () => {
  it('goes on once everything is saved, asking nothing', async () => {
    const { calls, closing } = editor();
    let asked = false;
    expect(await settleEdits(still, async () => (asked = true))).toBe(true);
    expect(asked).toBe(false);
    expect(calls).toEqual(['settle']);
    closing();
  });

  it('asks before losing what isn’t saved, and lets the editor go on if the person stays', async () => {
    const { calls, closing } = editor({ unsaved: true });
    expect(await settleEdits(still, async () => false)).toBe(false);
    expect(calls).toEqual(['settle', 'resume']);
    expect(await settleEdits(still, async () => true)).toBe(true);
    expect(calls.at(-1)).toBe('close');
    closing();
  });

  it('asks last before dropping anything, and lets the editor go on if the person stays then', async () => {
    const { calls, closing } = editor({ unsaved: true });
    // Fine to lose the unsaved text, not the changes waiting: nothing dropped.
    expect(
      await settleEdits(
        still,
        async () => true,
        async () => false,
      ),
    ).toBe(false);
    expect(calls).toEqual(['settle', 'resume']);
    expect(
      await settleEdits(
        still,
        async () => true,
        async () => true,
      ),
    ).toBe(true);
    expect(calls.at(-1)).toBe('close');
    closing();
    // With no editor open, it is asked all the same.
    expect(
      await settleEdits(
        still,
        async () => true,
        async () => false,
      ),
    ).toBe(false);
  });

  it('asks of every editor open, one over another, and keeps the one under when the top closes', async () => {
    const under = editor({ unsaved: true });
    const over = editor();
    // The one over goes: the one under is still asked of.
    over.closing();
    expect(await settleEdits(still, async () => false)).toBe(false);
    expect(under.calls).toEqual(['settle', 'resume']);
    // Both open: both settled, and the unsaved one closed if the person goes on.
    const again = editor();
    expect(await settleEdits(still, async () => true)).toBe(true);
    expect(again.calls).toEqual(['settle']);
    expect(under.calls.at(-1)).toBe('close');
    again.closing();
    under.closing();
  });

  it('leaves the choice to the server’s sign-out once that began, as the save was refused', async () => {
    const { calls, closing } = editor({
      unsaved: true,
      text: '# Typed',
      refused: () => void rescueEdits(),
    });
    const ask = vi.fn(async () => true);
    expect(await settleEdits(still, ask)).toBe(false);
    expect(ask).not.toHaveBeenCalled();
    expect(calls).not.toContain('resume');
    expect(rescuedTexts()).toEqual([kept('# Typed')]);
    dismissRescued();
    closing();
  });

  it('has a lock nobody asked for wait while the server’s sign-out reads the text', async () => {
    let said = () => {};
    const reading = new Promise<void>((resolve) => (said = resolve));
    const { calls, closing } = editor({
      text: '# Typed',
      reading,
      refused: () => void rescueEdits(),
    });
    let locked = false;
    const locking = keepEditsBeforeLock(still).then(() => (locked = true));
    await vi.waitFor(() => expect(calls).toContain('capture'));
    await new Promise<void>((resolve) => setImmediate(() => resolve()));
    expect(locked).toBe(false);
    said();
    await locking;
    expect(rescuedTexts()).toEqual([kept('# Typed')]);
    dismissRescued();
    closing();
  });

  describe('a save refused as the session was replaced, and no sign-out after it (#1707)', () => {
    /** The account screen asks the server again, and hears nothing. */
    const refused = () => {};

    it('locks or signs out once all is saved, asking nothing', async () => {
      const { calls, closing } = editor({ refused });
      const ask = vi.fn(async () => true);
      expect(await settleEdits(still, ask)).toBe(true);
      expect(ask).not.toHaveBeenCalled();
      expect(calls).toEqual(['settle']);
      closing();
    });

    it('asks of what isn’t saved, and lets the editor go on if the person stays', async () => {
      const { calls, closing } = editor({ unsaved: true, refused });
      const ask = vi.fn(async () => false);
      expect(await settleEdits(still, ask)).toBe(false);
      expect(ask).toHaveBeenCalledOnce();
      expect(calls).toEqual(['settle', 'resume']);
      closing();
    });

    it('keeps the text at a lock nobody asked for', async () => {
      const { closing } = editor({ unsaved: true, text: '# Typed', refused });
      await keepEditsBeforeLock(still);
      expect(rescuedTexts()).toEqual([kept('# Typed')]);
      dismissRescued();
      closing();
    });
  });
});

describe('what lock and sign-out do with ticks waiting to be saved', () => {
  it('saves them first, and asks only where some still aren’t saved', async () => {
    let saved = 0;
    let unsaved = false;
    const ends = settleBeforeLeaving({
      settle: async () => {
        saved += 1;
      },
      unsaved: () => unsaved,
    });
    let asked = 0;
    const ask = async () => {
      asked += 1;
      return false;
    };
    expect(await settleEdits(still, ask)).toBe(true);
    expect([saved, asked]).toEqual([1, 0]);
    // A save that failed: asked, and the person stays.
    unsaved = true;
    expect(await settleEdits(still, ask)).toBe(false);
    expect([saved, asked]).toEqual([2, 1]);
    ends();
    expect(await settleEdits(still, ask)).toBe(true);
    expect(saved).toBe(2);
  });
});

describe('text kept when it can’t be saved', () => {
  it('reads what the editor holds, closes it, and keeps the text until it is dismissed', async () => {
    const { calls, closing } = editor({ text: '# Unsaved' });
    await rescueEdits();
    expect(calls).toEqual(['capture', 'close']);
    rescue(kept('# Another'));
    expect(rescuedTexts()).toEqual([kept('# Unsaved'), kept('# Another')]);
    dismissRescued();
    expect(rescuedTexts()).toEqual([kept('# Another')]);
    dismissRescued();
    expect(rescuedTexts()).toEqual([]);
    closing();
  });

  it('keeps an editor’s text once, however many ask, and lock then leaves the choice to it', async () => {
    const { calls, closing } = editor({ text: '# Once', unsaved: true });
    await Promise.all([rescueEdits(), rescueEdits()]);
    expect(calls.filter((call) => call === 'capture')).toHaveLength(1);
    expect(rescuedTexts()).toEqual([kept('# Once')]);
    let asked = false;
    expect(await settleEdits(still, async () => (asked = true))).toBe(false);
    expect(asked).toBe(false);
    dismissRescued();
    closing();
  });

  it('keeps nothing when the editor held nothing unsaved, or none is open', async () => {
    const { closing } = editor({ text: null });
    await rescueEdits();
    closing();
    await rescueEdits();
    expect(rescuedTexts()).toEqual([]);
  });
});

describe('what of a page is kept', () => {
  const saved = { text: '# Plan', title: 'Plan' };

  it('keeps nothing when the text and title are as saved and no merge was typed in', () => {
    expect(keptOf({ text: '# Plan', title: 'Plan', places: [] }, saved)).toBeNull();
  });

  it('keeps a title typed alone, without the text that was saved (#1395)', () => {
    expect(keptOf({ text: '# Plan', title: 'Plans', places: [] }, saved)).toEqual({
      text: null,
      title: 'Plans',
      places: [],
    });
  });

  it('keeps the text and the title when both changed', () => {
    const both = keptOf({ text: '# Plan\n\nMore', title: 'Plans', places: [] }, saved);
    expect(both).toEqual({ text: '# Plan\n\nMore', title: 'Plans', places: [] });
    expect(keptText(both!)).toBe('Plans\n\n# Plan\n\nMore');
  });

  it('keeps a title emptied, with nothing of it to copy', () => {
    const emptied = keptOf({ text: '# Plan\n\nMore', title: '', places: [] }, saved);
    expect(emptied).toEqual({ text: '# Plan\n\nMore', title: '', places: [] });
    expect(keptText(emptied!)).toBe('# Plan\n\nMore');
    expect(keptText({ ...emptied!, title: '  ' })).toBe('# Plan\n\nMore');
  });

  it('keeps what was typed in an open merge, with the text unchanged beneath it (#1290)', () => {
    const places = [{ place: 'Steps · 1 of 2', text: 'Water daily' }];
    const merged = keptOf({ text: '# Plan', title: 'Plan', places }, saved);
    expect(merged).toEqual({ text: null, title: null, places });
    expect(keptText(merged!)).toBe('Steps · 1 of 2\n\nWater daily');
  });
});

describe('saving an editor before an assistant’s edit (#1274)', () => {
  it('saves the editor on that page alone, and lets it take edits again', async () => {
    const mine = editor({ pageId: 'plan' });
    const other = editor({ pageId: 'notes' });
    expect(await saveEditorsOf('plan')).toBe(false);
    expect(mine.calls).toEqual(['settle', 'resume']);
    expect(other.calls).toEqual([]);
    mine.closing();
    other.closing();
  });

  it('says when its text still isn’t saved', async () => {
    const { calls, closing } = editor({ pageId: 'plan', unsaved: true });
    expect(await saveEditorsOf('plan')).toBe(true);
    expect(calls).toEqual(['settle', 'resume']);
    closing();
  });

  it('leaves the editor held while a lock decides about it', async () => {
    let done!: () => void;
    const settling = new Promise<void>((resolve) => (done = resolve));
    const { calls, closing } = editor({ pageId: 'plan', unsaved: true, settling });
    const saving = saveEditorsOf('plan');
    let answer: ((go: boolean) => void) | null = null;
    const locking = settleEdits(still, () => new Promise<boolean>((resolve) => (answer = resolve)));
    done();
    await saving;
    await vi.waitFor(() => expect(answer).not.toBeNull());
    // The lock asks; the assistant's save let go of nothing meanwhile.
    expect(calls).toEqual(['settle', 'settle']);
    answer!(false);
    expect(await locking).toBe(false);
    expect(calls.at(-1)).toBe('resume');
    closing();
  });

  it('leaves an editor alone whose text is being kept to copy', async () => {
    let done!: () => void;
    const settling = new Promise<void>((resolve) => (done = resolve));
    const { calls, closing } = editor({ pageId: 'plan', text: 'typed', settling });
    const saving = saveEditorsOf('plan');
    const rescuing = rescueEdits();
    done();
    await Promise.all([saving, rescuing]);
    expect(calls).not.toContain('resume');
    dismissRescued();
    closing();
  });
});

// Another account was tapped, and the vault locked by itself while the question was up.
describe('a lock asked for, answered after the vault locked by itself (#1904)', () => {
  /** As the vault's panel locks: locked meanwhile, it says so whatever was answered. */
  const lockedMeanwhile = async (ask: () => Promise<boolean>) => {
    let wanted = true;
    const over = settleBeforeLeaving({ settle: async () => {}, unsaved: () => true });
    const go = await settleEdits(
      () => wanted,
      () => {
        const answer = ask();
        wanted = false;
        return answer;
      },
    );
    over();
    return wanted ? go : true;
  };

  it('stays on Cancel, and goes on where the person said to', async () => {
    expect(await lockUnlessStayed(lockedMeanwhile, async () => false)).toBe(false);
    expect(await lockUnlessStayed(lockedMeanwhile, async () => true)).toBe(true);
  });

  it('is as the lock went where nothing was asked', async () => {
    const asked = vi.fn(async () => false);
    expect(await lockUnlessStayed(async () => true, asked)).toBe(true);
    expect(await lockUnlessStayed(async () => false, asked)).toBe(false);
    expect(asked).not.toHaveBeenCalled();
  });
});

describe('a lock whose session ended while it waited (#1685)', () => {
  /** A task whose save the test ends, waited for by a lock that then isn't wanted. */
  function waiting() {
    let wanted = true;
    let saved = () => {};
    const over = settleBeforeLeaving({
      settle: () => new Promise<void>((resolve) => (saved = resolve)),
      unsaved: () => false,
    });
    return {
      wanted: () => wanted,
      /** The session ends, with its work, and the next one opens an editor. */
      next: () => {
        wanted = false;
        over();
        return editor({ pageId: 'plan', unsaved: true, text: 'typed since' });
      },
      saved: () => saved(),
    };
  }

  it('touches no editor of the next session, and asks nothing', async () => {
    const lock = waiting();
    const asked = vi.fn(async () => true);
    const locking = settleEdits(lock.wanted, asked, asked);
    const { calls, closing } = lock.next();
    lock.saved();
    expect(await locking).toBe(false);
    expect(calls).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
    closing();
  });

  it('nor when nobody asked for the lock', async () => {
    const lock = waiting();
    const locking = keepEditsBeforeLock(lock.wanted);
    const { calls, closing } = lock.next();
    lock.saved();
    await locking;
    expect(calls).toEqual([]);
    closing();
  });

  it('lets an assistant’s edit give the next session’s editor back while it still waits', async () => {
    const lock = waiting();
    const locking = settleEdits(lock.wanted, async () => true);
    const { calls, closing } = lock.next();
    await saveEditorsOf('plan');
    expect(calls).toEqual(['settle', 'resume']);
    lock.saved();
    await locking;
    closing();
  });

  it('goes on with nothing where the session ends while the person is asked', async () => {
    let wanted = true;
    const andThen = vi.fn(async () => true);
    const over = settleBeforeLeaving({ settle: async () => {}, unsaved: () => true });
    const leaving = settleEdits(
      () => wanted,
      async () => {
        wanted = false;
        return true;
      },
      andThen,
    );
    expect(await leaving).toBe(false);
    expect(andThen).not.toHaveBeenCalled();
    over();
    // Asked last, of the changes waiting here, too.
    wanted = true;
    const last = async () => {
      wanted = false;
      return true;
    };
    expect(
      await settleEdits(
        () => wanted,
        async () => true,
        last,
      ),
    ).toBe(false);
  });

  it('saves no work of the next session', async () => {
    const lock = waiting();
    const locking = settleEdits(lock.wanted, async () => true);
    const { closing } = lock.next();
    const settle = vi.fn(async () => {});
    const theirs = settleBeforeLeaving({ settle, unsaved: () => false });
    lock.saved();
    await locking;
    expect(settle).not.toHaveBeenCalled();
    theirs();
    closing();
  });

  it('saves none of it either where the session was over before it began', async () => {
    const settle = vi.fn(async () => {});
    const theirs = settleBeforeLeaving({ settle, unsaved: () => false });
    expect(
      await settleEdits(
        () => false,
        async () => true,
      ),
    ).toBe(false);
    expect(settle).not.toHaveBeenCalled();
    theirs();
  });
});
