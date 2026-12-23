import { describe, expect, it } from 'vite-plus/test';
import { closed, opened, type Turn } from '../src/sheet-turns.ts';

const unseen = (at: string) => at.startsWith('move');

describe('what a tree’s menus open, one at a time (#1518)', () => {
  it('has what is chosen while another runs unseen go next, in order', () => {
    let now: Turn<string> | null = opened(null, 'move a', unseen);
    now = opened(now, 'move a', unseen);
    now = opened(now, 'rename b', unseen);
    expect(now.at).toBe('move a');
    const first = now.id;
    now = closed(now, first);
    expect(now?.at).toBe('move a');
    // Its own, so the sheet starts afresh for the same row.
    expect(now?.id).not.toBe(first);
    // The first one's close, said again, takes nothing from the next.
    expect(closed(now, first)).toBe(now);
    now = closed(now, now!.id);
    expect(now?.at).toBe('rename b');
    expect(closed(now, now!.id)).toBeNull();
  });

  it('opens nothing over a sheet the person sees', () => {
    const now = opened(null, 'rename b', unseen);
    expect(opened(now, 'move a', unseen)).toBe(now);
  });
});
