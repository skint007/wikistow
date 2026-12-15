import { describe, expect, it } from 'vite-plus/test';
import {
  dismissRescued,
  editorOpened,
  rescue,
  rescueEdits,
  rescuedTexts,
  settleBeforeLeaving,
  settleEdits,
  type OpenEditor,
} from '../src/unsaved.ts';

/** An editor as lock, sign-out and the server's sign-out see it. */
function editor(state: { unsaved?: boolean; expired?: boolean; text?: string | null } = {}) {
  const calls: string[] = [];
  const open: OpenEditor = {
    settle: async () => void calls.push('settle'),
    unsaved: () => state.unsaved ?? false,
    expired: () => state.expired ?? false,
    close: () => void calls.push('close'),
    resume: () => void calls.push('resume'),
    capture: async () => {
      calls.push('capture');
      return state.text ?? null;
    },
  };
  const closing = editorOpened(open);
  return { calls, closing };
}

describe('what lock and sign-out do with an open editor', () => {
  it('goes on once everything is saved, asking nothing', async () => {
    const { calls, closing } = editor();
    let asked = false;
    expect(await settleEdits(async () => (asked = true))).toBe(true);
    expect(asked).toBe(false);
    expect(calls).toEqual(['settle']);
    closing();
  });

  it('asks before losing what isn’t saved, and lets the editor go on if the person stays', async () => {
    const { calls, closing } = editor({ unsaved: true });
    expect(await settleEdits(async () => false)).toBe(false);
    expect(calls).toEqual(['settle', 'resume']);
    expect(await settleEdits(async () => true)).toBe(true);
    expect(calls.at(-1)).toBe('close');
    closing();
  });

  it('asks last before dropping anything, and lets the editor go on if the person stays then', async () => {
    const { calls, closing } = editor({ unsaved: true });
    // Fine to lose the unsaved text, not the changes waiting: nothing dropped.
    expect(
      await settleEdits(
        async () => true,
        async () => false,
      ),
    ).toBe(false);
    expect(calls).toEqual(['settle', 'resume']);
    expect(
      await settleEdits(
        async () => true,
        async () => true,
      ),
    ).toBe(true);
    expect(calls.at(-1)).toBe('close');
    closing();
    // With no editor open, it is asked all the same.
    expect(
      await settleEdits(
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
    expect(await settleEdits(async () => false)).toBe(false);
    expect(under.calls).toEqual(['settle', 'resume']);
    // Both open: both settled, and the unsaved one closed if the person goes on.
    const again = editor();
    expect(await settleEdits(async () => true)).toBe(true);
    expect(again.calls).toEqual(['settle']);
    expect(under.calls.at(-1)).toBe('close');
    again.closing();
    under.closing();
  });

  it('leaves the choice to the server’s sign-out once the session ended', async () => {
    const { closing } = editor({ unsaved: true, expired: true });
    let asked = false;
    expect(await settleEdits(async () => (asked = true))).toBe(false);
    expect(asked).toBe(false);
    closing();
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
    expect(await settleEdits(ask)).toBe(true);
    expect([saved, asked]).toEqual([1, 0]);
    // A save that failed: asked, and the person stays.
    unsaved = true;
    expect(await settleEdits(ask)).toBe(false);
    expect([saved, asked]).toEqual([2, 1]);
    ends();
    expect(await settleEdits(ask)).toBe(true);
    expect(saved).toBe(2);
  });
});

describe('text kept when it can’t be saved', () => {
  it('reads what the editor holds, closes it, and keeps the text until it is dismissed', async () => {
    const { calls, closing } = editor({ text: '# Unsaved' });
    await rescueEdits();
    expect(calls).toEqual(['capture', 'close']);
    rescue('# Another');
    expect(rescuedTexts()).toEqual(['# Unsaved', '# Another']);
    dismissRescued();
    expect(rescuedTexts()).toEqual(['# Another']);
    dismissRescued();
    expect(rescuedTexts()).toEqual([]);
    closing();
  });

  it('keeps an editor’s text once, however many ask, and lock then leaves the choice to it', async () => {
    const { calls, closing } = editor({ text: '# Once', unsaved: true });
    await Promise.all([rescueEdits(), rescueEdits()]);
    expect(calls.filter((call) => call === 'capture')).toHaveLength(1);
    expect(rescuedTexts()).toEqual(['# Once']);
    let asked = false;
    expect(await settleEdits(async () => (asked = true))).toBe(false);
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
