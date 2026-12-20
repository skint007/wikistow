// The page's places in the phone reader (#1270), where its plugins draw
// beside the page as read, as the web's page draws them (`places.tsx`,
// `PageColumns`): `page.toolbar` in a row over the page, as the web's
// toolbar is over its banner; `page.header` over the title, under the
// banner; `page.footer` after the page's text and what links to it; and
// `page.aside` below that, as the web lays it out on a phone's width.
// Each view is drawn in a shadow root of its own, with the app's styles,
// so they never touch the page; nothing shows for a place no plugin fills.
//
// A plugin's `page.panel` opens, when the person chooses it in the page's
// "…" menu, in a dialog over the page, as the web's opens from its page
// menu: the web's own `Dialog`, in a shadow root of its own. Which one is
// open is the app's to say, as the web's page keeps it: it shows while its
// plugin has it registered, and again once it has it again. The app is told
// whether one shows, so the phone's Back closes it first, and when the
// person closes it in its dialog.
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useT } from '@/i18n';
import {
  PluginsContext,
  usePluginRuntime,
  usePlugins,
  type Contribution,
  type PluginRuntime,
  type ShownPage,
} from '@/plugins/runtime';
import { drawView, PluginView } from '@/plugins/views';
import { markTheme } from './shadow-tokens';
import { useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';

/** The page's places a plugin's view is drawn in, as a row or a column of their own. */
export const PAGE_PLACES = ['page.toolbar', 'page.header', 'page.footer', 'page.aside'] as const;
type PagePlace = (typeof PAGE_PLACES)[number];

/** A panel as the app lists it in the page's menu: its plugin, its ID, its title, its plugin's name. */
export type PanelEntry = { pluginId: string; id: string; title: string; name: string };

/** Which panel shows, by its plugin and ID. */
export type OpenPanel = { pluginId: string; id: string };

/** A version of a page, as the app says it shows it. */
type Showing = { pageId: string; version: 'draft' | 'published'; revision: string };

/**
 * What the app says of the page's places, with the plugins and at once as
 * it changes: the version it shows now, whether that is ahead of the
 * server, and the panel open on the page.
 */
export type PlaceState = { showing: Showing | null; ahead: boolean; panel: OpenPanel | null };

/** A plugin's name, for what is said of it. */
const nameIn = (runtime: PluginRuntime, pluginId: string) =>
  runtime.get().plugins.find(({ plugin }) => plugin.manifest.id === pluginId)?.plugin.manifest
    .name ?? pluginId;

/** Each place's box in the page, as the web's (`data-region`), spaced as its grid. */
const BOX_STYLE: Record<PagePlace, string> = {
  'page.toolbar':
    'display:flex;flex-wrap:wrap;justify-content:flex-end;align-items:center;gap:2px;margin:8px 0 0',
  'page.header': 'display:grid;gap:12px;margin:12px 0 0',
  'page.footer': 'display:grid;gap:12px;margin:24px 0 0',
  'page.aside': 'display:grid;gap:16px;margin:40px 0 0',
};

/** Where a place's box goes in the reader's document, once it has something to show. */
function place(name: PagePlace, box: HTMLElement) {
  const { body } = document;
  switch (name) {
    case 'page.toolbar':
      body.prepend(box);
      return;
    case 'page.header': {
      // Under the banner, over the title, as the web's header is.
      const title = body.querySelector(':scope > h1.title');
      if (title) title.before(box);
      else body.prepend(box);
      return;
    }
    case 'page.footer': {
      // After the page's text, what links to it and its attachments, before the asides.
      const aside = body.querySelector(':scope > [data-region="page.aside"]');
      if (aside) aside.before(box);
      else body.append(box);
      return;
    }
    case 'page.aside':
      body.append(box);
      return;
  }
}

/** One view drawn in a place, by its place, plugin and ID. */
type Drawn = {
  view: unknown;
  props: unknown;
  host: HTMLElement;
  undo: () => void;
};

/**
 * The reader's places for `runtime`'s plugins, drawn in this document with
 * `css`, the app's styles, in each view's shadow root. `tell` says to the app
 * which panels there are and whether one shows.
 */
export function readerPlaces({
  runtime,
  css,
  tell,
}: {
  runtime: PluginRuntime;
  css: string;
  tell: (message: object) => void;
}) {
  const boxes = new Map<PagePlace, HTMLElement>();
  const drawn = new Map<string, Drawn>();
  let shown: ShownPage | null = null;
  /** What shows is ahead of the server, as a draft waiting on the phone. */
  let ahead = false;
  /** The version the app shows now, as it last said. */
  let showing: Showing | null = null;
  /**
   * The page shown, to draw for: only while it is the version the app shows
   * now, and that is on the server. Otherwise views wait: their handles
   * would read another version than the one in front of the person.
   */
  const drawable = () =>
    shown &&
    !ahead &&
    showing !== null &&
    showing.pageId === shown.page.pageId &&
    showing.version === shown.version &&
    showing.revision === shown.revision
      ? shown
      : null;

  /** A shadow root of its own in a new element, with the app's styles, and the element to draw in. */
  const shadowed = (tag: 'div' | 'span' = 'div') => {
    const host = document.createElement(tag);
    host.className = 'plugin-block';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = css.replaceAll(':root', ':root, :host');
    const element = document.createElement(tag);
    markTheme(element);
    root.append(style, element);
    return { host, element };
  };

  const undraw = (key: string) => {
    const was = drawn.get(key);
    if (!was) return;
    drawn.delete(key);
    was.undo();
    was.host.remove();
  };

  /** Draw each place's views for the page shown, and undo what no longer shows there. */
  const draw = () => {
    const now = drawable();
    const { regions } = runtime.get();
    const wanted = new Set<string>();
    for (const name of PAGE_PLACES) {
      const items = now ? (regions[name] as Contribution<PagePlace>[]) : [];
      const hosts: HTMLElement[] = [];
      for (const { pluginId, id, view } of items) {
        // Its place and ID, as the web keys a page's view (`PageView`).
        const viewId = `${name}:${id}`;
        const props = now && runtime.pageViewProps(pluginId, viewId, now);
        if (!props) continue;
        const key = `${pluginId}\n${viewId}`;
        wanted.add(key);
        const was = drawn.get(key);
        // The same view, for the same version: nothing to draw again, nor moved.
        if (was && was.view === view && was.props === props) {
          hosts.push(was.host);
          continue;
        }
        // Drawn again where it was, or after the view before it.
        const after = was ? was.host.previousElementSibling : (hosts.at(-1) ?? null);
        undraw(key);
        // A toolbar's view is a button or two in the row.
        const { host, element } = shadowed(name === 'page.toolbar' ? 'span' : 'div');
        hosts.push(host);
        // Placed first: its frame reads the page's look where it goes.
        let box = boxes.get(name);
        if (!box) {
          box = document.createElement('div');
          box.dataset['region'] = name;
          box.style.cssText = BOX_STYLE[name];
          boxes.set(name, box);
          place(name, box);
        }
        // Placed among the others without moving them: a frame moved loads afresh.
        if (after?.parentElement === box) after.after(host);
        else box.prepend(host);
        const undo = drawView(element, {
          pluginId,
          name: nameIn(runtime, pluginId),
          view,
          props,
          runtime,
        });
        drawn.set(key, { view, props, host, undo });
      }
      const box = boxes.get(name);
      if (!box) continue;
      for (const key of [...drawn.keys()]) {
        if (!wanted.has(key) && key.split('\n')[1]?.startsWith(`${name}:`)) undraw(key);
      }
      if (hosts.length === 0) {
        box.remove();
        boxes.delete(name);
      }
    }
    for (const key of [...drawn.keys()]) if (!wanted.has(key)) undraw(key);
    tellPanels();
    showPanel();
  };

  // The panels the running plugins registered, told to the app as they change.
  let toldPanels = '';
  const tellPanels = () => {
    const panels: PanelEntry[] = shown
      ? runtime
          .get()
          // One registered wrongly (a title not text) is left out alone.
          .regions['page.panel'].filter(
            ({ id, title }) => typeof id === 'string' && typeof title === 'string',
          )
          .map(({ pluginId, id, title }) => ({
            pluginId,
            id,
            title,
            name: nameIn(runtime, pluginId),
          }))
      : [];
    const text = JSON.stringify(panels);
    if (text === toldPanels) return;
    toldPanels = text;
    tell({ type: 'panels', panels });
  };

  // The panel the app says is open (`chosen`), as the web's page keeps
  // which one is: shown over the page while its plugin has it registered,
  // and the page shown is on the server; otherwise not, and shown again
  // once it can be, as the web's shows again a panel whose plugin runs again.
  let chosen: OpenPanel | null = null;
  let panel: PanelState = { open: null, shown: null };
  let panelRoot: Root | null = null;
  const panelListeners = new Set<() => void>();
  const panelNow = () => panel;
  const panelChanges = (listener: () => void) => {
    panelListeners.add(listener);
    return () => void panelListeners.delete(listener);
  };
  let toldShown = false;
  /** Show the chosen panel if it can be now, or nothing; and tell the app whether one shows. */
  const showPanel = () => {
    const want = chosen;
    const registered =
      want !== null &&
      runtime
        .get()
        .regions['page.panel'].some(
          ({ pluginId, id }) => pluginId === want.pluginId && id === want.id,
        );
    const open = want && registered && drawable() ? want : null;
    if (open && !panelRoot) {
      const { host, element } = shadowed();
      document.body.append(host);
      panelRoot = createRoot(element);
      panelRoot.render(
        <PluginsContext value={runtime}>
          <Panel now={panelNow} changes={panelChanges} onDismiss={dismiss} />
        </PluginsContext>,
      );
    }
    if (panel.open !== open || panel.shown !== shown) {
      panel = { open, shown };
      for (const listener of panelListeners) listener();
    }
    if (toldShown !== (open !== null)) {
      toldShown = open !== null;
      tell({ type: 'panelShown', open: toldShown });
    }
  };
  /** The person closed the panel shown, in its dialog: the app's choice goes. */
  const dismiss = () => {
    // Only while it shows: one hidden here closes its dialog, which says so too.
    if (!panel.open) return;
    chosen = null;
    showPanel();
    tell({ type: 'panelClosed' });
  };

  runtime.subscribe(draw);

  return {
    /**
     * The page shown now, which each view's handle reads, or null while it
     * has none; whether it is ahead of the server; and the panel the app
     * says is open on it.
     */
    shown(next: ShownPage | null, state: PlaceState) {
      ahead = state.ahead;
      chosen = state.panel;
      showing = state.showing;
      const was = shown;
      // The same version keeps its object, so its views aren't drawn again.
      const same =
        was !== null &&
        next !== null &&
        was.page.spaceId === next.page.spaceId &&
        was.page.pageId === next.page.pageId &&
        was.version === next.version &&
        was.revision === next.revision;
      if (!same) shown = next;
      draw();
    },
    /** What the app says now, as it changes: whether the page is ahead, and the panel open. */
    state(state: PlaceState) {
      ahead = state.ahead;
      chosen = state.panel;
      showing = state.showing;
      draw();
    },
  };
}

/** The panel shown, and the page it shows. */
type PanelState = { open: OpenPanel | null; shown: ShownPage | null };

/**
 * The panel shown, as the web's `page.panel` place draws a plugin's: a
 * dialog with its title, from whom it comes, and its view of the page
 * shown. Closed by the person, it says so (`onDismiss`).
 */
function Panel({
  now,
  changes,
  onDismiss,
}: {
  now: () => PanelState;
  changes: (listener: () => void) => () => void;
  onDismiss: () => void;
}) {
  const { regions, plugins } = usePlugins();
  const { t } = useT('plugins');
  const { open, shown: page } = useSyncExternalStore(changes, now);
  const showing = open
    ? regions['page.panel'].find(({ pluginId, id }) => pluginId === open.pluginId && id === open.id)
    : undefined;
  const nameOf = (pluginId: string) =>
    plugins.find(({ plugin }) => plugin.manifest.id === pluginId)?.plugin.manifest.name ?? pluginId;
  return (
    <Dialog open={Boolean(showing && page)} onOpenChange={(next) => !next && onDismiss()}>
      {showing && page && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{showing.title}</DialogTitle>
            <DialogDescription>
              {t('places.panelFrom', { name: nameOf(showing.pluginId) })}
            </DialogDescription>
          </DialogHeader>
          <PanelView panel={showing} name={nameOf(showing.pluginId)} shown={page} />
        </DialogContent>
      )}
    </Dialog>
  );
}

/** A panel's view of the page shown, as the web's `PageView` draws it. */
function PanelView({
  panel,
  name,
  shown,
}: {
  panel: Contribution<'page.panel'>;
  name: string;
  shown: ShownPage;
}) {
  const runtime = usePluginRuntime();
  const props = runtime.pageViewProps(panel.pluginId, `page.panel:${panel.id}`, shown);
  if (!props) return null;
  return <PluginView pluginId={panel.pluginId} name={name} view={panel.view} props={props} />;
}
