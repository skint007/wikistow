import { describe, expect, it } from 'vite-plus/test';
import { accessNow, takenAway, withdraw } from '../src/withdrawals.ts';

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
