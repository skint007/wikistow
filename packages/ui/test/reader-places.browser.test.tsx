import type { PageViewProps, View } from '@wikistow/plugin-sdk';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { readerPlaces } from '../../../apps/mobile-editor/src/plugins/reader-places.tsx';
import type { PluginRuntime, PluginsSnapshot, ShownPage } from '../src/plugins/runtime.ts';

// The phone reader's places (#1270): where plugins' views go beside the
// page as read, and its panels, opened over it from the page's menu. Each
// view is in a closed shadow root, so what it drew is read from the
// element it was given.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Item = { region: string; pluginId: string; id: string; title?: string; view: View<never> };

/** A runtime with `items` registered, whose views' props are one object per page and version. */
function fakeRuntime(items: Item[]) {
  let listed = items;
  const listeners = new Set<() => void>();
  const props = new Map<string, PageViewProps>();
  const snapshot = (): PluginsSnapshot => {
    const regions: Record<string, Item[]> = {
      'page.toolbar': [],
      'page.header': [],
      'page.footer': [],
      'page.aside': [],
      'page.panel': [],
    };
    for (const item of listed) regions[item.region]?.push(item);
    return {
      plugins: [{ plugin: { manifest: { id: 'tidy', name: 'Tidy' } } }],
      regions,
    } as unknown as PluginsSnapshot;
  };
  let now = snapshot();
  const runtime = {
    get: () => now,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    pageViewProps(pluginId: string, viewId: string, shown: ShownPage) {
      const key = `${pluginId}/${viewId}/${shown.page.pageId}/${shown.version}/${shown.revision}`;
      const made = props.get(key) ?? ({ page: { page: shown.page } } as unknown as PageViewProps);
      props.set(key, made);
      return made;
    },
    viewFailed() {},
    disable: async () => {},
  } as unknown as PluginRuntime;
  return {
    runtime,
    /** The plugins register these instead, and the runtime says so. */
    register(next: Item[]) {
      listed = next;
      now = snapshot();
      for (const listener of listeners) listener();
    },
  };
}

/** A view that notes the element and props it was drawn with, and when it is undone. */
function recorder(text: string) {
  const drawn: { element: HTMLElement; props: PageViewProps }[] = [];
  let undone = 0;
  const view: View<PageViewProps> = (element, props) => {
    element.textContent = text;
    drawn.push({ element, props });
    return () => void (undone += 1);
  };
  return { view: view as View<never>, drawn, undone: () => undone };
}

const page = (revision = 'r1', pageId = 'p'): ShownPage => ({
  page: { spaceId: 's', pageId },
  version: 'published',
  revision,
  draft: null,
});

/** The reader's document, as `pageDocument` lays it out: banner, title, text, what links to it. */
function readerBody() {
  document.body.innerHTML =
    '<div class="cover"></div><h1 class="title">Page</h1><article>Text</article><div class="part" id="linked"></div>';
}

afterEach(() => {
  document.body.replaceChildren();
});

const box = (name: string) => document.querySelector<HTMLElement>(`[data-region="${name}"]`);
const before = (a: Node | null, b: Node | null) =>
  Boolean(a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('the phone reader’s places', () => {
  it('draws each place’s views where the web’s page has them, and only places filled', () => {
    readerBody();
    const header = recorder('header');
    const footer = recorder('footer');
    const aside = recorder('aside');
    const button = recorder('button');
    const { runtime } = fakeRuntime([
      { region: 'page.aside', pluginId: 'tidy', id: 'a', view: aside.view },
      { region: 'page.footer', pluginId: 'tidy', id: 'f', view: footer.view },
      { region: 'page.header', pluginId: 'tidy', id: 'h', view: header.view },
      { region: 'page.toolbar', pluginId: 'tidy', id: 't', view: button.view },
    ]);
    const places = readerPlaces({ runtime, css: '', tell: () => {} });
    places.shown(page());

    // The toolbar's row over the banner; the header between banner and title.
    expect(document.body.firstElementChild).toBe(box('page.toolbar'));
    expect(before(document.querySelector('.cover'), box('page.header'))).toBe(true);
    expect(before(box('page.header'), document.querySelector('h1.title'))).toBe(true);
    // The footer after what links to the page; the asides below it.
    expect(before(document.getElementById('linked'), box('page.footer'))).toBe(true);
    expect(before(box('page.footer'), box('page.aside'))).toBe(true);
    expect(document.body.lastElementChild).toBe(box('page.aside'));
    // Each drawn once, in its own place, for the page shown.
    for (const [view, name] of [
      [header, 'page.header'],
      [footer, 'page.footer'],
      [aside, 'page.aside'],
      [button, 'page.toolbar'],
    ] as const) {
      expect(view.drawn).toHaveLength(1);
      const host = (view.drawn[0]!.element.getRootNode() as ShadowRoot).host;
      expect(host.parentElement).toBe(box(name));
      expect(view.drawn[0]!.props.page.page).toEqual({ spaceId: 's', pageId: 'p' });
    }
  });

  it('draws a view again only for another version, and undoes one no longer registered', () => {
    readerBody();
    const header = recorder('header');
    const other = recorder('other');
    const fake = fakeRuntime([
      { region: 'page.header', pluginId: 'tidy', id: 'h', view: header.view },
    ]);
    const places = readerPlaces({ runtime: fake.runtime, css: '', tell: () => {} });
    places.shown(page());
    // The same version given again, as the plugins list again: drawn once still.
    places.shown(page());
    fake.register([{ region: 'page.header', pluginId: 'tidy', id: 'h', view: header.view }]);
    expect(header.drawn).toHaveLength(1);
    // Another version: drawn afresh for it.
    places.shown(page('r2'));
    expect(header.drawn).toHaveLength(2);
    expect(header.undone()).toBe(1);
    // Its plugin registers another view instead: the first goes, and so does an empty place.
    fake.register([{ region: 'page.footer', pluginId: 'tidy', id: 'f', view: other.view }]);
    expect(header.undone()).toBe(2);
    expect(box('page.header')).toBeNull();
    expect(other.drawn).toHaveLength(1);
    // No page shown: nothing is.
    places.shown(null);
    expect(other.undone()).toBe(1);
    expect(box('page.footer')).toBeNull();
  });

  it('lists the panels to the app, and shows the one chosen over the page until it is closed', async () => {
    readerBody();
    const told: { type: string }[] = [];
    const panel = recorder('panel');
    const fake = fakeRuntime([
      { region: 'page.panel', pluginId: 'tidy', id: 'notes', title: 'Notes', view: panel.view },
    ]);
    const places = readerPlaces({
      runtime: fake.runtime,
      css: '',
      tell: (message) => void told.push(message as { type: string }),
    });
    places.shown(page());
    // Told once the plugins given have started, not before.
    expect(told).toEqual([]);
    places.started();
    expect(told).toContainEqual({
      type: 'panels',
      panels: [{ pluginId: 'tidy', id: 'notes', title: 'Notes', name: 'Tidy' }],
    });

    await act(async () => places.openPanel({ pluginId: 'tidy', id: 'notes' }));
    expect(told.at(-1)).toEqual({ type: 'panelShown', open: true });
    expect(panel.drawn).toHaveLength(1);
    const dialog = panel.drawn[0]!.element.closest('dialog');
    expect(dialog?.open).toBe(true);
    expect(dialog?.querySelector('h2')?.textContent).toBe('Notes');
    expect(dialog?.textContent).toContain('Tidy');

    // Another version of the same page keeps it, drawn for that one.
    await act(async () => places.shown(page('r2')));
    expect(panel.drawn).toHaveLength(2);
    expect(panel.drawn[1]!.element.closest('dialog')?.open).toBe(true);

    // Closed from the app, as by Back.
    await act(async () => places.closePanel());
    expect(told.at(-1)).toEqual({ type: 'panelShown', open: false });
    expect(panel.undone()).toBe(2);
  });

  it('closes a panel as its plugin stops, or as another page shows', async () => {
    readerBody();
    const told: { type: string; open?: boolean }[] = [];
    const panel = recorder('panel');
    const registered: Item[] = [
      { region: 'page.panel', pluginId: 'tidy', id: 'notes', title: 'Notes', view: panel.view },
    ];
    const fake = fakeRuntime(registered);
    const places = readerPlaces({
      runtime: fake.runtime,
      css: '',
      tell: (message) => void told.push(message as { type: string }),
    });
    places.shown(page());
    places.started();
    await act(async () => places.openPanel({ pluginId: 'tidy', id: 'notes' }));
    await act(async () => fake.register([]));
    expect(told.at(-1)).toEqual({ type: 'panelShown', open: false });
    expect(told).toContainEqual({ type: 'panels', panels: [] });
    expect(panel.undone()).toBe(1);

    fake.register(registered);
    await act(async () => places.openPanel({ pluginId: 'tidy', id: 'notes' }));
    expect(told.at(-1)).toEqual({ type: 'panelShown', open: true });
    await act(async () => places.shown(page('r1', 'other')));
    expect(told.at(-1)).toEqual({ type: 'panelShown', open: false });
  });

  it('places a view registered late among the others without moving them', () => {
    readerBody();
    const first = recorder('first');
    const second = recorder('second');
    const fake = fakeRuntime([
      { region: 'page.header', pluginId: 'tidy', id: 'b', view: second.view },
    ]);
    const places = readerPlaces({ runtime: fake.runtime, css: '', tell: () => {} });
    places.shown(page());
    const hostOf = (view: ReturnType<typeof recorder>) =>
      (view.drawn.at(-1)!.element.getRootNode() as ShadowRoot).host;
    const kept = hostOf(second);
    // A node moved in the document would reload its frame: watch for one being moved.
    const moved: Node[] = [];
    const watch = new MutationObserver((records) =>
      records.forEach((record) => moved.push(...record.removedNodes)),
    );
    watch.observe(box('page.header')!, { childList: true });
    fake.register([
      { region: 'page.header', pluginId: 'tidy', id: 'a', view: first.view },
      { region: 'page.header', pluginId: 'tidy', id: 'b', view: second.view },
    ]);
    watch.takeRecords().forEach((record) => moved.push(...record.removedNodes));
    watch.disconnect();
    expect(moved).toEqual([]);
    expect(second.drawn).toHaveLength(1);
    expect(second.undone()).toBe(0);
    expect([...box('page.header')!.children]).toEqual([hostOf(first), kept]);
  });

  it('holds the places, and panels, while what shows is ahead of the server', async () => {
    readerBody();
    const told: { type: string }[] = [];
    const header = recorder('header');
    const panel = recorder('panel');
    const fake = fakeRuntime([
      { region: 'page.header', pluginId: 'tidy', id: 'h', view: header.view },
      { region: 'page.panel', pluginId: 'tidy', id: 'notes', title: 'Notes', view: panel.view },
    ]);
    const places = readerPlaces({
      runtime: fake.runtime,
      css: '',
      tell: (message) => void told.push(message as { type: string }),
    });
    places.shown(page(), true);
    places.started();
    expect(box('page.header')).toBeNull();
    // Listed still, for the app's menu to say they wait.
    expect(told).toContainEqual({
      type: 'panels',
      panels: [{ pluginId: 'tidy', id: 'notes', title: 'Notes', name: 'Tidy' }],
    });
    await act(async () => places.openPanel({ pluginId: 'tidy', id: 'notes' }));
    expect(panel.drawn).toHaveLength(0);
    // Saved: drawn.
    places.shown(page('r2'));
    expect(header.drawn).toHaveLength(1);
    await act(async () => places.openPanel({ pluginId: 'tidy', id: 'notes' }));
    expect(panel.drawn).toHaveLength(1);
    // Ahead again: the open panel closes, and the views wait.
    await act(async () => places.shown(page('r2'), true));
    expect(told.at(-1)).toEqual({ type: 'panelShown', open: false });
    expect(box('page.header')).toBeNull();
  });
});
