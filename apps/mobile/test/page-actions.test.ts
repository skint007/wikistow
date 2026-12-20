import { describe, expect, it } from 'vite-plus/test';
import { arranged, BAR, fitted, ORDER, type PageAction } from '../src/page-actions.ts';

const action = (id: string, place: PageAction['place'], order: number): PageAction => ({
  id,
  label: id,
  icon: 'ellipse',
  place,
  order,
  run: () => {},
});

const ids = (actions: PageAction[]) => actions.map(({ id }) => id);

describe('arranged', () => {
  it('puts each action in its place, in the order Navigation B gives', () => {
    const shown = arranged([
      action('in-browser', 'menu', ORDER.inBrowser),
      action('publish', 'bar', ORDER.publish),
      action('unpublish', 'menu', ORDER.unpublish),
      action('edit', 'bar', ORDER.edit),
      action('history', 'bar', ORDER.history),
      action('discard', 'menu', ORDER.discard),
    ]);
    expect(ids(shown.bar)).toEqual(['history', 'edit', 'publish']);
    expect(ids(shown.menu)).toEqual(['discard', 'unpublish', 'in-browser']);
  });

  it('leaves out what isn’t offered', () => {
    const shown = arranged([null, false, undefined, action('edit', 'bar', ORDER.edit)]);
    expect(ids(shown.bar)).toEqual(['edit']);
    expect(shown.menu).toEqual([]);
  });

  it('keeps the order given for actions of the same order', () => {
    const shown = arranged([
      action('b', 'menu', 5),
      action('a', 'menu', 5),
      action('c', 'menu', 1),
    ]);
    expect(ids(shown.menu)).toEqual(['c', 'b', 'a']);
  });

  it('refuses an action given twice, which would draw two rows one testID', () => {
    expect(() =>
      arranged([action('edit', 'bar', ORDER.edit), action('edit', 'menu', ORDER.rename)]),
    ).toThrow(/edit/);
  });

  it('gives every action its own place', () => {
    expect(new Set(Object.values(ORDER)).size).toBe(Object.values(ORDER).length);
  });
});

describe('fitted', () => {
  // A page with a draft to publish: the fullest bar.
  const labelled = (labels: string[]) => {
    const ids = ['history', 'comment', 'share', 'edit', 'publish'];
    return ids.map((id, at) => ({
      ...action(id, 'bar', ORDER[id as 'history']),
      label: labels[at] ?? id,
      ...(id === 'publish' && { primary: true }),
    }));
  };
  const menu = [action('rename', 'menu', ORDER.rename)];
  // Label widths as iOS draws them at 12pt, about.
  const widths: Record<string, number> = {
    History: 42,
    Comments: 61,
    Share: 34,
    Edit: 25,
    Publish: 46,
    История: 50,
    Комментарии: 80,
    Поделиться: 70,
    Редактировать: 92,
    Опубликовать: 86,
  };
  const measured = (label: string) => widths[label];
  // An iPhone's narrowest screen.
  const room = 375;

  it('waits for the bar and every label to be measured', () => {
    const bar = labelled(['History', 'Comments', 'Share', 'Edit', 'Publish']);
    expect(fitted(bar, menu, measured, 0)).toBeNull();
    expect(fitted(bar, menu, (label) => (label === 'Share' ? undefined : 40), room)).toBeNull();
  });

  it('keeps every action where each is as wide as its label', () => {
    const bar = labelled(['History', 'Comments', 'Share', 'Edit', 'Publish']);
    const shown = fitted(bar, menu, measured, room);
    expect(ids(shown?.bar ?? [])).toEqual(['history', 'comment', 'share', 'edit', 'publish']);
    expect(ids(shown?.menu ?? [])).toEqual(['rename']);
    // Each as wide as its label, no narrower than a whole tap target, and
    // the room left shared evenly: the bar is filled to its edge.
    const widths = shown?.widths ?? new Map<string, number>();
    const share = (widths.get('edit') ?? 0) - BAR.target;
    expect(share).toBeGreaterThan(0);
    expect(widths.get('comment')).toBeCloseTo(61 + 2 * BAR.inset + share);
    expect(widths.get('history')).toBeCloseTo(42 + 2 * BAR.inset + share);
    const used = [...widths.values()].reduce((sum, width) => sum + width, 0);
    expect(2 * BAR.edge + used + BAR.more + 5 * BAR.gap).toBeCloseTo(room);
    const short = fitted(bar, menu, () => 10, room)?.widths;
    expect(short?.get('edit')).toBeCloseTo(short?.get('comment') ?? 0);
  });

  it('moves History, then Share, to the top of the menu, for labels that would not fit', () => {
    const bar = labelled(['История', 'Комментарии', 'Поделиться', 'Редактировать', 'Опубликовать']);
    const shown = fitted(bar, menu, measured, room);
    expect(ids(shown?.bar ?? [])).toEqual(['comment', 'edit', 'publish']);
    expect(ids(shown?.menu ?? [])).toEqual(['history', 'share', 'rename']);
    const used =
      2 * BAR.edge +
      [80, 92, 86].reduce((sum, width) => sum + Math.max(width + 2 * BAR.inset, BAR.target), 0) +
      BAR.more +
      3 * BAR.gap;
    expect(used).toBeLessThanOrEqual(room);
  });

  it('counts the "…" item a move brings, where the menu had nothing', () => {
    const bar = labelled(['History', 'Comments', 'Share', 'Edit', 'Publish']);
    const item = (width: number) => Math.max(width + 2 * BAR.inset, BAR.target);
    const all = 2 * BAR.edge + [42, 61, 34, 25, 46].reduce((s, w) => s + item(w), 0) + 4 * BAR.gap;
    expect(ids(fitted(bar, [], measured, all)?.bar ?? [])).toHaveLength(5);
    // History gives back its width and a gap, and "…" takes its own and a gap:
    // with less room than that leaves, Share goes too.
    const afterHistory = all - item(42) + BAR.more;
    expect(ids(fitted(bar, [], measured, afterHistory)?.bar ?? [])).toEqual([
      'comment',
      'share',
      'edit',
      'publish',
    ]);
    const shown = fitted(bar, [], measured, afterHistory - 1);
    expect(ids(shown?.bar ?? [])).toEqual(['comment', 'edit', 'publish']);
    expect(ids(shown?.menu ?? [])).toEqual(['history', 'share']);
  });

  it('moves Comment after History and Share, and Edit only after Comment', () => {
    const bar = labelled(['History', 'Comments', 'Share', 'Edit', 'Publish']);
    const item = (width: number) => Math.max(width + 2 * BAR.inset, BAR.target);
    // Room for Edit, Publish and "…", and not for Comment beside them.
    const three = 2 * BAR.edge + item(25) + item(46) + BAR.more + 2 * BAR.gap;
    const shown = fitted(bar, menu, measured, three);
    expect(ids(shown?.bar ?? [])).toEqual(['edit', 'publish']);
    expect(ids(shown?.menu ?? [])).toEqual(['history', 'comment', 'share', 'rename']);
    const four = three + item(61) + BAR.gap;
    expect(ids(fitted(bar, menu, measured, four)?.bar ?? [])).toEqual([
      'comment',
      'edit',
      'publish',
    ]);
  });

  it('moves the rest from the left, and never the primary action', () => {
    const bar = labelled(['History', 'Comments', 'Share', 'Edit', 'Publish']);
    const shown = fitted(bar, menu, () => 500, room);
    expect(ids(shown?.bar ?? [])).toEqual(['publish']);
    expect(ids(shown?.menu ?? [])).toEqual(['history', 'comment', 'share', 'edit', 'rename']);
  });
});
