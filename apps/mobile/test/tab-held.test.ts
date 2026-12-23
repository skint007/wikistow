import { describe, expect, it } from 'vite-plus/test';
import { holding, left, NOTHING_HELD } from '../src/tab-held.ts';

describe('what the You tab holds for its rows (#1526)', () => {
  it('keeps each thing by its name while the tab is shown', () => {
    let held = holding(NOTHING_HELD, 0, 'removing', 'p1');
    held = holding(held, 0, 'codes', ['a']);
    held = holding(held, 0, 'removing', null);
    expect(held.values).toEqual({ removing: null, codes: ['a'] });
  });

  it('drops all of it once the tab is left, and what an answer from before brings', () => {
    const before = holding(NOTHING_HELD, 0, 'codes', ['a']);
    const after = left(before);
    expect(after.values).toEqual({});
    expect(holding(after, before.visit, 'codes', ['late'])).toBe(after);
    expect(holding(after, after.visit, 'codes', ['new']).values).toEqual({ codes: ['new'] });
  });
});
