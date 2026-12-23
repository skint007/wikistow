import { describe, expect, it } from 'vite-plus/test';
import {
  aroundGlass,
  arranged,
  BAR,
  fitted,
  FLOAT,
  menuSections,
  ORDER,
  type PageAction,
} from '../src/page-actions.ts';

const action = (id: string, place: PageAction['place'], order: number): PageAction => ({
  id,
  label: id,
  icon: 'check',
  place,
  order,
  run: () => {},
});

const ids = (actions: PageAction[]) => actions.map(({ id }) => id);

describe('arranged', () => {
  it('puts each action in its place, in the order Navigation B gives', () => {
    const shown = arranged([
      action('in-browser', 'menu', ORDER.inBrowser),
      action('publish', 'menu', ORDER.publish),
      action('unpublish', 'menu', ORDER.unpublish),
      action('edit', 'bar', ORDER.edit),
      action('view-draft', 'menu', ORDER.view),
      action('history', 'bar', ORDER.history),
      action('discard', 'menu', ORDER.discard),
    ]);
    expect(ids(shown.bar)).toEqual(['history', 'edit']);
    // Publish and the switch first, where the bar had them (#1502).
    expect(ids(shown.menu)).toEqual([
      'publish',
      'view-draft',
      'discard',
      'unpublish',
      'in-browser',
    ]);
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
  // A page someone can edit: the fullest bar, its three icons and Edit (#1502).
  const labelled = (labels: string[], ids = ['history', 'comment', 'share', 'edit']) =>
    ids.map((id, at) => ({
      ...action(id, 'bar', ORDER[id as 'history']),
      label: labels[at] ?? id,
      ...((id === 'edit' || id === 'detach') && { primary: true }),
    }));
  const menu = [action('publish', 'menu', ORDER.publish), action('rename', 'menu', ORDER.rename)];
  // Label widths as iOS draws them at 15pt, about.
  const widths: Record<string, number> = {
    History: 52,
    Comments: 76,
    Share: 42,
    Edit: 31,
    Редактировать: 115,
    'Detach to edit…': 108,
  };
  const measured = (label: string) => widths[label];
  // An iPhone's narrowest screen.
  const room = 375;
  // The primary item's width: its icon and label, a compact pill at least (#1508).
  const primary = (label: number) =>
    Math.max(BAR.icon + BAR.between + label + 2 * BAR.inset, BAR.primary);

  it('waits for the bar and its primary label to be measured', () => {
    const bar = labelled(['History', 'Comments', 'Share', 'Edit']);
    expect(fitted(bar, menu, measured, 0)).toBeNull();
    expect(fitted(bar, menu, (label) => (label === 'Edit' ? undefined : 40), room)).toBeNull();
    // The icons' labels aren't drawn, so aren't waited for.
    expect(fitted(bar, menu, (label) => (label === 'Edit' ? 31 : undefined), room)).not.toBeNull();
  });

  it('draws Edit as a compact pill, and spreads the icons evenly over the rest of the bar', () => {
    const bar = labelled(['History', 'Comments', 'Share', 'Edit']);
    const shown = fitted(bar, menu, measured, room);
    expect(ids(shown?.bar ?? [])).toEqual(['history', 'comment', 'share', 'edit']);
    // The menu is the header's: nothing moved to it.
    expect(ids(shown?.menu ?? [])).toEqual(['publish', 'rename']);
    const widths = shown?.widths ?? new Map<string, number>();
    // Edit's own width, never the room left over (#1508): about a third of the bar.
    expect(widths.get('edit')).toBe(BAR.primary);
    expect(widths.get('edit')).toBeLessThan(room / 2);
    const icon = widths.get('history') ?? 0;
    expect(icon).toBeGreaterThan(BAR.target);
    for (const id of ['comment', 'share']) expect(widths.get(id)).toBeCloseTo(icon);
    const used = [...widths.values()].reduce((sum, width) => sum + width, 0);
    expect(2 * BAR.edge + used + 3 * BAR.gap).toBeCloseTo(room);
  });

  it('grows Edit for a long label, to its label and no further', () => {
    const bar = labelled(['History', 'Comments', 'Share', 'Редактировать']);
    const widths = fitted(bar, menu, measured, room)?.widths;
    expect(widths?.get('edit')).toBe(BAR.icon + BAR.between + 115 + 2 * BAR.inset);
    expect(widths?.get('history')).toBeGreaterThanOrEqual(BAR.target);
  });

  it('leaves the room where Edit is alone on the bar, rather than stretching it', () => {
    const bar = labelled(['Edit'], ['edit']);
    const shown = fitted(bar, [], measured, room);
    expect(shown?.widths.get('edit')).toBe(BAR.primary);
  });

  it('draws Detach to edit… where Edit is, for a copy', () => {
    const bar = labelled(
      ['History', 'Comments', 'Share', 'Detach to edit…'],
      ['history', 'comment', 'share', 'detach'],
    );
    const shown = fitted(bar, menu, measured, room);
    expect(ids(shown?.bar ?? [])).toEqual(['history', 'comment', 'share', 'detach']);
    expect(shown?.widths.get('detach')).toBeGreaterThanOrEqual(primary(108));
  });

  it('moves History, then Share, then Comment, to the top of the menu, for a label that would not fit', () => {
    const bar = labelled(['History', 'Comments', 'Share', 'Редактировать']);
    const all = 2 * BAR.edge + 3 * BAR.target + primary(115) + 3 * BAR.gap;
    expect(ids(fitted(bar, menu, measured, all)?.bar ?? [])).toHaveLength(4);
    // An icon gives back its width and a gap.
    const less = all - BAR.target - BAR.gap;
    expect(ids(fitted(bar, menu, measured, all - 1)?.bar ?? [])).toEqual([
      'comment',
      'share',
      'edit',
    ]);
    const shown = fitted(bar, menu, measured, less - 1);
    expect(ids(shown?.bar ?? [])).toEqual(['comment', 'edit']);
    expect(ids(shown?.menu ?? [])).toEqual(['history', 'share', 'publish', 'rename']);
    const least = fitted(bar, menu, measured, less - BAR.target - BAR.gap - 1);
    expect(ids(least?.bar ?? [])).toEqual(['edit']);
    expect(ids(least?.menu ?? [])).toEqual(['history', 'comment', 'share', 'publish', 'rename']);
  });

  it('on glass, counts two pills and the gap between them, not a gap between icons', () => {
    const bar = labelled(['History', 'Comments', 'Share', 'Редактировать']);
    const on = (width: number) => ids(fitted(bar, menu, measured, width, aroundGlass)?.bar ?? []);
    const all = 2 * FLOAT.edge + 4 * FLOAT.inset + 3 * BAR.target + primary(115) + BAR.gap;
    expect(on(all)).toEqual(['history', 'comment', 'share', 'edit']);
    expect(on(all - 1)).toEqual(['comment', 'share', 'edit']);
    // An icon moved gives back its width alone, until its pill goes with the last.
    const one = all - 2 * BAR.target;
    expect(on(one)).toEqual(['comment', 'edit']);
    expect(on(one - 1)).toEqual(['edit']);
    // Edit alone has neither the icons' pill nor a gap beside it.
    expect(aroundGlass(0, 1)).toBe(2 * FLOAT.edge + 2 * FLOAT.inset);
  });

  it('never moves the primary action, which a bar too narrow for it cuts short', () => {
    const bar = labelled(['History', 'Comments', 'Share', 'Edit']);
    const shown = fitted(bar, menu, () => 500, room);
    expect(ids(shown?.bar ?? [])).toEqual(['edit']);
    expect(ids(shown?.menu ?? [])).toEqual(['history', 'comment', 'share', 'publish', 'rename']);
  });

  it('spreads the room evenly where the bar has no primary action, as for a reader', () => {
    const bar = labelled(['History', 'Comments'], ['history', 'comment']);
    const widths = fitted(bar, menu, measured, room)?.widths;
    expect(widths?.get('history')).toBeCloseTo(widths?.get('comment') ?? 0);
    expect(2 * BAR.edge + (widths?.get('history') ?? 0) * 2 + BAR.gap).toBeCloseTo(room);
  });
});

describe('the menu in groups', () => {
  const at = (id: keyof typeof ORDER): PageAction => ({
    id,
    label: id,
    icon: 'list',
    place: 'menu',
    order: ORDER[id],
    run: () => {},
  });

  it('keeps the menu’s order, with what is alike together and Delete alone at the end', () => {
    const menu = arranged(
      (
        ['delete', 'inBrowser', 'plugins', 'export', 'rename', 'move', 'find', 'publish'] as const
      ).map(at),
    ).menu;
    expect(menuSections(menu).map((section) => section.map(({ id }) => id))).toEqual([
      ['publish'],
      ['find'],
      ['rename', 'move'],
      ['export', 'inBrowser'],
      ['plugins'],
      ['delete'],
    ]);
  });

  it('puts what the bar gave up first, and leaves out groups with nothing in them', () => {
    expect(
      menuSections([at('history'), at('publish'), at('delete')]).map((section) =>
        section.map(({ id }) => id),
      ),
    ).toEqual([['history', 'publish'], ['delete']]);
    expect(menuSections([])).toEqual([]);
  });
});
