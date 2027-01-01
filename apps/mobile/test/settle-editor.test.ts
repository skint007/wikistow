import { describe, expect, it } from 'vite-plus/test';
import { settleEditor, type SettledEditor } from '../src/settle-editor.ts';

/** An editor holding `typed`, with a long paste its page is still checking. */
function editor(over: Partial<SettledEditor> & { typed?: string; paste?: string | null } = {}) {
  const { typed = 'typed', paste = null, ...parts } = over;
  const calls: string[] = [];
  let latest = '';
  let saved = '';
  const given: SettledEditor = {
    filesIn: async () => false,
    hold: () => void calls.push('hold'),
    // As the page answers (`beforeRead`): without the paste unless asked to wait for it.
    read: async (work: unknown) => {
      calls.push(`read ${String(work)}`);
      return work === 'pastes' || work === 'all' ? typed + (paste ?? '') : typed;
    },
    open: () => true,
    edit: (text) => void (latest = text),
    flush: async () => {
      calls.push('flush');
      saved = latest;
    },
    ...parts,
  };
  return { given, calls, saved: () => saved };
}

describe('saving what the editor holds', () => {
  // Leaving read the text without waiting, and the paste went with the editor (#1859).
  it('saves a long paste still being checked, on leaving as at Lock', async () => {
    for (const how of [undefined, { hurry: true }, { work: 'all' as const }]) {
      const { given, calls, saved } = editor({ paste: ' and pasted' });
      expect(await settleEditor(given, how)).toBe(true);
      expect(saved()).toBe('typed and pasted');
      // Held before it is read, so nothing typed after is left out.
      expect(calls[0]).toBe('hold');
    }
  });

  it('counts as not saved when the page doesn’t say in time, saving what it said before', async () => {
    const { given, calls } = editor({ read: async () => null });
    expect(await settleEditor(given)).toBe(false);
    expect(calls).toContain('flush');
  });

  it('has nothing to ask of a page that isn’t there yet', async () => {
    const { given } = editor({ read: async () => null, open: () => false });
    expect(await settleEditor(given)).toBe(true);
  });

  it('counts files still being added as not saved, asked for without waiting for them', async () => {
    const { given } = editor({ filesIn: async (hurry) => hurry });
    expect(await settleEditor(given, { hurry: true })).toBe(false);
    expect(await settleEditor(given)).toBe(true);
  });
});
