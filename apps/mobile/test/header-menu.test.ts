// iOS's header menus (#1518): an entry chosen in a menu opened before the
// screen changed must never be another one. The library knows an entry by
// its place in the menu alone, as `resolve` does here.
import { describe, expect, it } from 'vite-plus/test';
import {
  menuItems,
  menuPlaces,
  timesMoved,
  type HeaderItem,
  type MenuEntry,
} from '../src/header-menu.ts';

const entry = (key: string, more: Partial<MenuEntry> = {}): MenuEntry => ({
  key,
  label: key,
  run: () => {},
  ...more,
});
const menu = (scope: string, ...sections: MenuEntry[][]): HeaderItem => ({
  kind: 'menu',
  key: 'menu',
  label: 'Actions',
  scope,
  sections,
});
type Items = ReturnType<typeof menuItems>;

/** The places in a menu that show, each by its path, as react-native-screens names them. */
function shown(items: Items, path = ''): { path: string; label: string }[] {
  return items.flatMap((item, at) => {
    const here = path ? `${path}.${at}` : `${at}`;
    if (item.type === 'submenu') return shown(item.items, here);
    return item.hidden ? [] : [{ path: here, label: item.label }];
  });
}

/** What a press at `path` runs in the menu as it is now, if anything. */
function press(items: Items, path: string): void {
  let at: Items[number] | undefined;
  let within = items;
  for (const step of path.split('.')) {
    at = within[Number(step)];
    within = at?.type === 'submenu' ? at.items : [];
  }
  if (at?.type === 'action') at.onPress();
}

describe('a header menu', () => {
  it('runs the entry pressed, in groups with the empty ones left out', () => {
    const ran: string[] = [];
    const items = menuItems([[entry('publish')], [], [entry('delete')]], 0, (key) => ran.push(key));
    const places = shown(items);
    expect(places.map(({ label }) => label)).toEqual(['publish', 'delete']);
    for (const { path } of places) press(items, path);
    expect(ran).toEqual(['publish', 'delete']);
  });

  it('runs nothing for a press in the menu opened before its entries changed', () => {
    const ran: string[] = [];
    const run = (key: string) => ran.push(key);
    const before = menuItems([[entry('in-browser')]], 0, run);
    // The draft opened meanwhile: Publish is where Open in browser was.
    for (const moved of [1, 2, 7]) {
      const after = menuItems([[entry('publish')], [entry('in-browser')]], moved, run);
      for (const { path } of shown(before)) press(after, path);
      expect(shown(after).map(({ label }) => label)).toEqual(['publish', 'in-browser']);
    }
    expect(ran).toEqual([]);
  });

  it('changes places with its entries, their groups and what they act on, not with a label', () => {
    const places = (...right: HeaderItem[]) => menuPlaces({ right });
    const now = places(menu('page-1', [entry('publish')], [entry('delete')]));
    expect(
      places(menu('page-1', [entry('publish', { label: 'Publish 2' })], [entry('delete')])),
    ).toBe(now);
    expect(places(menu('page-1', [entry('publish'), entry('delete')]))).not.toBe(now);
    expect(places(menu('page-1', [entry('publish')]))).not.toBe(now);
    expect(places(menu('page-2', [entry('publish')], [entry('delete')]))).not.toBe(now);
  });

  it('counts its changes for the screen, so another space shown there starts no count again', () => {
    const ran: string[] = [];
    const run = (key: string) => ran.push(key);
    const shared = [[entry('new-comments')], [entry('rename'), entry('import')]];
    const home = [[entry('new-comments')], [entry('look'), entry('sort-by-name')]];
    const count = (scope: string, sections: MenuEntry[][]) =>
      timesMoved('places-route', menuPlaces({ right: [menu(scope, ...sections)] }));
    const before = menuItems(shared, count('garden/beds', shared), run);
    // The share ended, and the person's own space is shown in its place.
    const after = menuItems(home, count('home/', home), run);
    for (const { path } of shown(before)) press(after, path);
    expect(ran).toEqual([]);
    // The same again keeps its places, and another screen has its own count.
    expect(count('home/', home)).toBe(count('home/', home));
    expect(timesMoved('another-route', '[]')).toBe(0);
  });

  it('says why an entry can’t go now, and doesn’t offer it', () => {
    const [wrapper] = menuItems([[entry('export', { why: 'Needs the connection' })]], 0, () => {});
    const group = wrapper?.type === 'submenu' ? wrapper.items[0] : undefined;
    const [item] = group?.type === 'submenu' ? group.items : [];
    expect(item).toMatchObject({ disabled: true, description: 'Needs the connection' });
  });
});
