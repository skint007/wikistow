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
// menu: the web's own `Dialog`, in a shadow root of its own. It closes as
// its plugin stops, and the app is told whether one shows, so the phone's
// Back closes it first.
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
import { useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';

/** The page's places a plugin's view is drawn in, as a row or a column of their own. */
export const PAGE_PLACES = ['page.toolbar', 'page.header', 'page.footer', 'page.aside'] as const;
type PagePlace = (typeof PAGE_PLACES)[number];

/** A panel as the app lists it in the page's menu: its plugin, its ID, its title, its plugin's name. */
export type PanelEntry = { pluginId: string; id: string; title: string; name: string };

/** Which panel shows, by its plugin and ID. */
export type OpenPanel = { pluginId: string; id: string };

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
  /** The plugins given have started, or had their time to. */
  let started = false;

  /** A shadow root of its own in a new element, with the app's styles, and the element to draw in. */
  const shadowed = (tag: 'div' | 'span' = 'div') => {
    const host = document.createElement(tag);
    host.className = 'plugin-block';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = css.replaceAll(':root', ':root, :host');
    const element = document.createElement(tag);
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
    // While what shows is ahead of the server, its views wait: their handles would read the older version.
    const now = ahead ? null : shown;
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
    // A panel whose plugin stopped closes, as the web's does, and one over a page ahead of the server.
    const open = panel.open;
    if (
      open &&
      (ahead ||
        !regions['page.panel'].some(
          ({ pluginId, id }) => pluginId === open.pluginId && id === open.id,
        ))
    )
      setPanel(null);
  };

  // The panels the running plugins registered, told to the app as they change.
  let toldPanels = '';
  const tellPanels = () => {
    // Not until the plugins given have started: the app reopens a panel by
    // the first list a document tells it, which must have them all.
    if (!started) return;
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

  // The panel shown, if any, in a dialog of its own over the page, with the
  // page it shows: one state, so the dialog draws both as one.
  let panel: PanelState = { open: null, shown: null };
  let panelRoot: Root | null = null;
  const panelListeners = new Set<() => void>();
  const panelNow = () => panel;
  const panelChanges = (listener: () => void) => {
    panelListeners.add(listener);
    return () => void panelListeners.delete(listener);
  };
  let toldOpen = false;
  const setPanel = (open: OpenPanel | null) => {
    const next = open && shown ? open : null;
    if (panel.open === next && panel.shown === shown) return;
    panel = { open: next, shown };
    for (const listener of panelListeners) listener();
    if (toldOpen !== (next !== null)) {
      toldOpen = next !== null;
      tell({ type: 'panelShown', open: toldOpen });
    }
  };

  runtime.subscribe(draw);

  return {
    /** The page shown now, which each view's handle reads; null while it has none. */
    shown(next: ShownPage | null, aheadNow = false) {
      ahead = aheadNow;
      const was = shown;
      const same =
        was !== null &&
        next !== null &&
        was.page.spaceId === next.page.spaceId &&
        was.page.pageId === next.page.pageId;
      // Another version of the same page keeps the version object for the same one.
      if (!(same && was.version === next.version && was.revision === next.revision)) shown = next;
      draw();
      // Another version of the page keeps its panel, drawn for it; another page, or none, closes it.
      setPanel(same ? panel.open : null);
    },
    /** The plugins given have started: their panels are told from now. */
    started() {
      started = true;
      tellPanels();
    },
    /** Open one of the page's panels, as the person chose it in the page's menu. */
    openPanel(next: OpenPanel) {
      if (!shown || ahead) return;
      if (!panelRoot) {
        const { host, element } = shadowed();
        document.body.append(host);
        panelRoot = createRoot(element);
        panelRoot.render(
          <PluginsContext value={runtime}>
            <Panel now={panelNow} changes={panelChanges} onClose={() => setPanel(null)} />
          </PluginsContext>,
        );
      }
      setPanel({ pluginId: next.pluginId, id: next.id });
    },
    closePanel: () => setPanel(null),
  };
}

/** The panel shown, and the page it shows. */
type PanelState = { open: OpenPanel | null; shown: ShownPage | null };

/**
 * The panel shown, as the web's `page.panel` place draws a plugin's: a
 * dialog with its title, from whom it comes, and its view of the page
 * shown. One whose plugin stopped closes.
 */
function Panel({
  now,
  changes,
  onClose,
}: {
  now: () => PanelState;
  changes: (listener: () => void) => () => void;
  onClose: () => void;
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
    <Dialog open={Boolean(showing && page)} onOpenChange={(next) => !next && onClose()}>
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
