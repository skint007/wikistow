import { describe, expect, it } from 'vite-plus/test';
import { tick } from '../src/access.ts';
import { accessNow, pageWent, takenAway, withdraw } from '../src/withdrawals.ts';

describe('the access a page’s sheets hold to', () => {
  it('stays as a reader’s answers note their times again, and follows each change', () => {
    const ctx = {} as never;
    const seen = () => accessNow(takenAway(ctx, 'p1'));
    expect(seen()).toBe('editor');
    withdraw(ctx, 'p1', true, { at: 5 });
    expect(seen()).toBe('reader');
    withdraw(ctx, 'p1', true, { at: 9 });
    expect(seen()).toBe('reader');
    withdraw(ctx, 'p1', true, { refused: true, at: 12 });
    expect(seen()).toBe('refused:12');
    withdraw(ctx, 'p1', true, { refused: true, at: 15 });
    expect(seen()).toBe('refused:15');
    withdraw(ctx, 'p1', false);
    expect(seen()).toBe('editor');
  });
});

describe('a page that went (#1395)', () => {
  it('stays gone for an answer asked before it, and comes back with one asked after', () => {
    const ctx = {} as never;
    // An editor's load asks about the page, then a plugin moves it to the trash.
    const asked = tick();
    pageWent(ctx, 'p2');
    const went = takenAway(ctx, 'p2');
    expect(went?.refused).toBe(true);
    expect(went!.at).toBeGreaterThan(asked);
    // The load's answer, read before the page went, comes after: it stays gone.
    withdraw(ctx, 'p2', false, { asked, at: went!.at + 1 });
    expect(takenAway(ctx, 'p2')).toBe(went);
    withdraw(ctx, 'p2', true, { asked, at: went!.at + 2 });
    expect(takenAway(ctx, 'p2')).toBe(went);
    // Restored, and asked about again: an editor's once more.
    withdraw(ctx, 'p2', false, { asked: went!.at + 3, at: went!.at + 4 });
    expect(takenAway(ctx, 'p2')).toBeUndefined();
  });
});
