import { describe, expect, it } from 'vite-plus/test';
import { declineLanded, nextOwed, OwedDeclines } from '../src/declined.ts';
import type { SecretText } from '../src/session.ts';

/** A store in memory, which can be told to fail its writes, or its next read. */
function store() {
  let text: string | null = null;
  let failing = false;
  let unreadable = false;
  const secret: SecretText = {
    read: async () => {
      if (unreadable) {
        unreadable = false;
        throw new Error('Keystore busy');
      }
      return text;
    },
    write: async (next) => {
      if (failing) throw new Error('Storage full');
      text = next;
    },
    clear: async () => {
      text = null;
    },
  };
  return {
    secret,
    fail: (on: boolean) => {
      failing = on;
    },
    set: (next: string) => {
      text = next;
    },
    failNextRead: () => {
      unreadable = true;
    },
  };
}

const ME = { server: 'https://wiki.example', accountId: 'me' };
const OTHER = { server: 'https://wiki.example', accountId: 'other' };

describe('the warnings a decline owes', () => {
  it('stays owed through a restart until it is seen', async () => {
    const kept = store();
    await new OwedDeclines(kept.secret).note(ME, { id: 'alice', keyHash: 'k2' });
    // As after a lock and a restart: read afresh.
    const again = new OwedDeclines(kept.secret);
    expect(await again.owed(ME)).toEqual([{ id: 'alice', keyHash: 'k2' }]);
    await again.seen(ME, { keyHash: 'k2' });
    expect(await again.owed(ME)).toEqual([]);
  });

  it('is the account’s own: another account signed in sees none', async () => {
    const kept = store();
    const owed = new OwedDeclines(kept.secret);
    await owed.note(ME, { id: 'alice', keyHash: 'k2' });
    expect(await owed.owed(OTHER)).toEqual([]);
    expect(await owed.owed({ ...ME, server: 'https://other.example' })).toEqual([]);
  });

  it('notes each key once, in order, one write after another', async () => {
    const kept = store();
    const owed = new OwedDeclines(kept.secret);
    await Promise.all([
      owed.note(ME, { id: 'alice', keyHash: 'k2' }),
      owed.note(ME, { id: 'bob', keyHash: 'b5' }),
      owed.note(ME, { id: 'alice', keyHash: 'k2' }),
    ]);
    expect(await owed.owed(ME)).toEqual([
      { id: 'bob', keyHash: 'b5' },
      { id: 'alice', keyHash: 'k2' },
    ]);
  });

  it('reads nothing owed from what doesn’t parse, and a failed write leaves the next one be', async () => {
    const kept = store();
    kept.set('not json');
    const owed = new OwedDeclines(kept.secret);
    expect(await owed.owed(ME)).toEqual([]);
    kept.fail(true);
    await expect(owed.note(ME, { id: 'alice', keyHash: 'k2' })).rejects.toThrow('Storage full');
    kept.fail(false);
    await owed.note(ME, { id: 'bob', keyHash: 'b5' });
    expect(await owed.owed(ME)).toEqual([{ id: 'bob', keyHash: 'b5' }]);
  });

  it('keeps another account’s owed warnings when this one changes its own', async () => {
    const kept = store();
    const owed = new OwedDeclines(kept.secret);
    await owed.note(OTHER, { id: 'carol', keyHash: 'c3' });
    await owed.note(ME, { id: 'alice', keyHash: 'k2' });
    await owed.seen(ME, { keyHash: 'k2' });
    expect(await new OwedDeclines(kept.secret).owed(OTHER)).toEqual([
      { id: 'carol', keyHash: 'c3' },
    ]);
  });

  it('owes nothing seen again while the app runs, even where the phone couldn’t write that down', async () => {
    const kept = store();
    const owed = new OwedDeclines(kept.secret);
    await owed.note(ME, { id: 'alice', keyHash: 'k2' });
    kept.fail(true);
    await expect(owed.seen(ME, { keyHash: 'k2' })).rejects.toThrow('Storage full');
    expect(await owed.owed(ME)).toEqual([]);
    // After a restart it is still written down, so it is shown once more.
    expect(await new OwedDeclines(kept.secret).owed(ME)).toEqual([{ id: 'alice', keyHash: 'k2' }]);
    // Declined again: owed again.
    kept.fail(false);
    await owed.note(ME, { id: 'alice', keyHash: 'k2' });
    expect(await owed.owed(ME)).toEqual([{ id: 'alice', keyHash: 'k2' }]);
  });

  it('never writes over warnings it couldn’t read', async () => {
    const kept = store();
    const owed = new OwedDeclines(kept.secret);
    await owed.note(ME, { id: 'alice', keyHash: 'k2' });
    await owed.note(ME, { id: 'bob', keyHash: 'b5' });
    kept.failNextRead();
    await expect(owed.seen(ME, { keyHash: 'k2' })).rejects.toThrow('Keystore busy');
    // Bob's is still owed, after a restart too.
    expect(await new OwedDeclines(kept.secret).owed(ME)).toEqual([
      { id: 'alice', keyHash: 'k2' },
      { id: 'bob', keyHash: 'b5' },
    ]);
  });

  it('counts as landed only where the record removed the key declined', () => {
    expect(declineLanded([{ keyHash: 'k1' }, { keyHash: 'k2' }], { keyHash: 'k2' })).toBe(true);
    expect(declineLanded([{ keyHash: 'k1' }], { keyHash: 'k2' })).toBe(false);
  });
});

describe('the declines carried into an unlock', () => {
  const alice = { id: 'alice', keyHash: 'k2' };
  const bob = { id: 'bob', keyHash: 'b5' };
  const carol = { id: 'carol', keyHash: 'c3' };

  it('shows the first the record holds, dropping those before it that never landed', () => {
    expect(
      nextOwed([alice, bob, carol], new Set(), [{ keyHash: 'b5' }, { keyHash: 'c3' }]),
    ).toEqual({ show: bob, drop: [alice] });
  });

  it('skips what this unlock already handled, and shows nothing when none landed', () => {
    expect(nextOwed([alice, bob], new Set(['b5']), [{ keyHash: 'b5' }])).toEqual({
      show: null,
      drop: [alice],
    });
    expect(nextOwed([], new Set(), [])).toEqual({ show: null, drop: [] });
  });
});
