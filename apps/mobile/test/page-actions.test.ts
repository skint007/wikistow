import { describe, expect, it } from 'vite-plus/test';
import { arranged, ORDER, type PageAction } from '../src/page-actions.ts';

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
