// A plugin's frame on the phone (#1270): what runs inside the sandboxed,
// opaque-origin frame the phone's plugin runtime makes for a plugin's app
// code (`frames.ts`), loaded by the frame's bootstrap (`FRAME_BOOT`) from
// the text the app gives it. It runs that one plugin's `ui` file with a
// host whose every call goes to the page that made the frame, which runs
// the web's own runtime (`createRuntime`): the plugin reaches what the
// web's plugin API gives it there, and nothing else. The frame has no
// address, storage or network of its own, and the app's bridge
// (`ReactNativeWebView`) takes nothing from it (`EditScreen`'s `take`,
// the reader's `heard`).
//
// A frame is either a plugin's home, which runs its commands and says what
// it registered as that changes, or a view frame, which draws one view
// (a block, a claimed span, a region's view) with the props it is given,
// and says how big it drew it.
//
// From the page (window messages from `parent`):
//   { type: 'start', start: Start }      run the plugin, then draw `start.draw` if given
//   { type: 'answer', id, value } or { type: 'answer', id, error }
//   { type: 'event', event, payload }    an event, for the plugin's handlers
//   { type: 'command', id, commandId, page }  run a command on `page` (home only)
//   { type: 'props', props, gen }        a replacing view's new inputs, drawn in place
// To the page (`parent.postMessage`): `ToPage`.
import {
  isRegion,
  isReplaceable,
  PLUGIN_API,
  PluginError,
  type AppHost,
  type AppLocation,
  type AppViewProps,
  type BlockProps,
  type Disposer,
  type InlineProps,
  type PageHandle,
  type PageRef,
  type PageViewProps,
  type PluginErrorCode,
  type View,
} from '@wikistow/plugin-sdk';
import type { FrameStart, HandleData, ToFrame, ToPage } from './frame-protocol';

const post = (message: ToPage) => parent.postMessage(message, '*');

/**
 * Each shadow root made in the frame, closed ones too, which only this
 * keeps: whether a replacing view holds something is judged inside them.
 */
const shadows = new WeakMap<Element, ShadowRoot>();
/** Told when a shadow root is made, which no mutation of the tree says. */
let shadowMade: (() => void) | null = null;
/** The browser's own, before it is wrapped. */
const ShadowRoots = {
  attach: Object.getOwnPropertyDescriptor(Element.prototype, 'attachShadow')?.value as (
    init: ShadowRootInit,
  ) => ShadowRoot,
};
const attachShadow = (element: Element, init: ShadowRootInit) =>
  Reflect.apply(ShadowRoots.attach, element, [init]) as ShadowRoot;
Element.prototype.attachShadow = function (this: Element, init: ShadowRootInit) {
  const root = attachShadow(this, init);
  shadows.set(this, root);
  if (shadowMade) queueMicrotask(shadowMade);
  return root;
};

/** Calls to the page waiting for its answer, by number. */
const waiting = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();
let nextCall = 0;

/** Ask the page to do `call` with `args`, as the plugin's host: its answer, or its refusal as a `PluginError`. */
function ask(call: string, args: unknown[]): Promise<unknown> {
  const id = nextCall++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    try {
      post({ type: 'call', id, call, args });
    } catch {
      // A function, a DOM node: nothing a host call takes.
      waiting.delete(id);
      reject(new PluginError('invalid', 'Invalid arguments or ID'));
    }
  });
}

/** What the plugin registered, as its home tells the page. */
const blocks = new Map<string, View<BlockProps>>();
const inline = new Map<string, View<InlineProps>>();
const regions = new Map<
  string,
  { region: string; id: string; title?: string; view: View<never> }
>();
const replaced = new Map<string, { region: string; id: string; view: View<never> }>();
const commands = new Map<
  string,
  { id: string; title: string; run: (context: { page: PageHandle }) => unknown }
>();
const handlers = new Map<string, Set<(payload: unknown) => unknown>>();

let started: FrameStart | null = null;
let location: AppLocation = { kind: 'other' };
const controller = new AbortController();

const listened = () =>
  [...handlers.entries()].flatMap(([event, set]) => (set.size > 0 ? [event] : []));

/** Say what is registered now, once a change is done: all of it from a home, a view's events. */
let telling = false;
function registered() {
  if (!started || telling) return;
  telling = true;
  queueMicrotask(() => {
    telling = false;
    if (started?.role !== 'home') {
      post({ type: 'listening', events: listened() });
      return;
    }
    post({
      type: 'registered',
      blocks: [...blocks.keys()],
      inline: [...inline.keys()],
      regions: [...regions.values()].map(({ region, id, title }) => ({
        region,
        id,
        ...(title === undefined ? {} : { title }),
      })),
      replaced: [...replaced.values()].map(({ region, id }) => ({ region, id })),
      commands: [...commands.values()].map(({ id, title }) => ({ id, title })),
      events: listened(),
    });
  });
}

/** Each key's registration now, which only its own disposer removes. */
const current = new Map<string, object>();

/**
 * Keep `value` under `key` in `map`, as the registration `counted`
 * (`block:<type>` and the like), until its own disposer runs, and say so.
 */
function keep<V>(map: Map<string, V>, key: string, value: V, counted: string): Disposer {
  const token = {};
  current.set(counted, token);
  map.set(key, value);
  registered();
  // Draw a view waiting for this registration only after `register()` has
  // returned, so the plugin holds its disposer before its view runs.
  if (late) queueMicrotask(late);
  return () => {
    if (current.get(counted) !== token) return;
    current.delete(counted);
    map.delete(key);
    registered();
  };
}

function on(event: string, handler: (payload: unknown) => unknown): Disposer {
  const set = handlers.get(event) ?? new Set();
  handlers.set(event, set);
  set.add(handler);
  registered();
  return () => {
    if (set.delete(handler)) registered();
  };
}

const EVENTS = new Set(['page.shown', 'draft.saved', 'index.changed', 'location.changed']);

/** The page operations, each asked of the page. */
const PAGE_CALLS = [
  'read',
  'list',
  'tree',
  'search',
  'index',
  'query',
  'create',
  'createFolder',
  'saveDraft',
  'saveDrafts',
  'move',
  'trash',
  'relink',
] as const;

/** A page handle as the page described it, each of its calls asked of the page. */
function handleOf({ id, page, edit, editor }: HandleData): PageHandle {
  return {
    page: { spaceId: page.spaceId, pageId: page.pageId },
    read: () => ask('handle.read', [id]) as never,
    edit: edit ? (change) => ask('handle.edit', [id, change]) as never : null,
    editor: editor
      ? {
          selection: () => ask('handle.selection', [id]) as Promise<string>,
          insert: async (markdown) => void (await ask('handle.insert', [id, markdown])),
        }
      : null,
  };
}

function hostFor(start: FrameStart): AppHost {
  const { manifest } = start;
  const unloaded = () => {
    if (controller.signal.aborted) throw new PluginError('unloaded', 'The plugin was turned off');
  };
  const pages = Object.fromEntries(
    PAGE_CALLS.map((name) => [name, (...args: unknown[]) => ask(`pages.${name}`, args)]),
  );
  return {
    api: PLUGIN_API,
    pluginId: manifest.id,
    pages: pages as unknown as AppHost['pages'],
    signal: controller.signal,
    settings: {
      get: () => ask('settings.get', []) as never,
      set: async (value) => void (await ask('settings.set', [value])),
      update: (patch) => ask('settings.update', [patch]) as never,
      on(event, handler) {
        // A plugin built for a newer app may name an event this one lacks.
        if (event !== 'changed') throw new PluginError('unsupported', `No event ${String(event)}`);
        return on('settings.changed', handler as (payload: unknown) => unknown);
      },
    },
    commands: {
      register(command) {
        unloaded();
        return keep(
          commands,
          command.id,
          {
            id: command.id,
            title: command.title,
            run: (context) => command.run(context),
          },
          `command:${command.id}`,
        );
      },
    },
    events: {
      on(event, handler) {
        unloaded();
        if (!EVENTS.has(event)) throw new PluginError('unsupported', `No event ${String(event)}`);
        return on(event, handler as (payload: unknown) => unknown);
      },
    },
    app: {
      location: {
        get: () => location,
        subscribe: (listener) => on('location.changed', listener as (payload: unknown) => unknown),
      },
      navigate: async (to) => void (await ask('app.navigate', [to])),
      spaces: { list: () => ask('app.spaces', []) as never },
      renderMarkdown() {
        // The app's reader is the page's, outside this frame, which can't draw into it.
        throw new PluginError('unsupported', 'The phone can’t draw Markdown into a plugin’s view');
      },
    },
    blocks: {
      register({ type, view }) {
        unloaded();
        if (!manifest.blocks.includes(type))
          throw new PluginError('invalid', `Its manifest claims no block ${type}`);
        return keep(blocks, type, view, `block:${type}`);
      },
    },
    inline: {
      register({ type, view }) {
        unloaded();
        if (!manifest.inline?.includes(type))
          throw new PluginError('invalid', `Its manifest claims no inline code ${type}`);
        return keep(inline, type, view, `inline:${type}`);
      },
    },
    ui: {
      register(region, contribution) {
        unloaded();
        // A plugin built for a newer app may name a region this one lacks.
        if (!isRegion(region)) throw new PluginError('unsupported', `No region ${String(region)}`);
        const { id, view } = contribution as { id: string; view: View<never> };
        const title = 'title' in contribution ? String(contribution.title) : undefined;
        return keep(
          regions,
          `${region}:${id}`,
          {
            region,
            id,
            view,
            ...(title === undefined ? {} : { title }),
          },
          `region:${region}:${id}`,
        );
      },
      replace(region, replacement) {
        unloaded();
        if (!isReplaceable(region))
          throw new PluginError('unsupported', `No replaceable region ${String(region)}`);
        if (!manifest.replaces?.includes(region))
          throw new PluginError('invalid', `Its manifest replaces no ${region}`);
        const { id, view } = replacement as { id: string; view: View<never> };
        return keep(replaced, region, { region, id, view }, `replace:${region}`);
      },
    },
  };
}

const failed = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Report the drawn view's size as it changes, so the page sizes the frame to it. */
function followSize(root: HTMLElement) {
  let said = '';
  const tell = () => {
    const box = root.getBoundingClientRect();
    const width = Math.ceil(Math.max(box.width, root.scrollWidth));
    const height = Math.ceil(Math.max(box.height, root.scrollHeight));
    const now = `${width}x${height}`;
    if (now === said) return;
    said = now;
    post({ type: 'size', width, height });
  };
  new ResizeObserver(tell).observe(root);
  tell();
}

/** How long a view frame waits for its view to be registered. */
const LATE_MS = 10_000;
/** The view waiting for its registration, tried again at each. */
let late: (() => void) | null = null;

/** The view `drawing` draws, as the plugin registered it here, if it has. */
function viewOf(drawing: NonNullable<FrameStart['draw']>): View<never> | undefined {
  switch (drawing.kind) {
    case 'block':
      return blocks.get(drawing.type) as View<never> | undefined;
    case 'inline':
      return inline.get(drawing.type) as View<never> | undefined;
    case 'region':
      return regions.get(`${drawing.region}:${drawing.id}`)?.view;
    case 'appView':
      return regions.get(`app.view:${drawing.id}`)?.view;
    case 'replace':
      return replaced.get(drawing.region)?.view;
  }
}

/** What shows something by itself, empty or not: an image, a drawing, a control. */
const SHOWING = new Set([
  'img',
  'svg',
  'canvas',
  'video',
  'audio',
  'picture',
  'object',
  'embed',
  'input',
  'button',
  'select',
  'textarea',
]);
/** What never shows what it holds. */
const UNSHOWN = new Set(['style', 'script', 'template', 'noscript', 'head']);

/** Whether `element` is drawn at all: not hidden, nor out of the layout. */
function drawn(element: Element): boolean {
  if (element instanceof HTMLElement && element.hidden) return false;
  if (element instanceof HTMLInputElement && element.type === 'hidden') return false;
  const style = getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

/**
 * Whether `node` holds something a person sees: text, or an image or a
 * control, drawn, as the page is rendered: an element with a shadow root,
 * open or closed, shows that root, and a slot in it what is slotted there,
 * or its own fallback. `seen` is told of each shadow root looked in, to follow it.
 */
function holdsIn(node: Node, seen: (root: ShadowRoot) => void): boolean {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').trim() !== '';
  let children: Iterable<Node> = node.childNodes;
  if (node instanceof Element) {
    const name = node.localName.toLowerCase();
    if (UNSHOWN.has(name) || !drawn(node)) return false;
    if (SHOWING.has(name)) return true;
    const shadow = shadows.get(node) ?? node.shadowRoot;
    if (shadow) {
      // Its own children show only where its shadow root slots them.
      seen(shadow);
      children = shadow.childNodes;
    } else if (node instanceof HTMLSlotElement) {
      const slotted = node.assignedNodes({ flatten: true });
      if (slotted.length > 0) children = slotted;
    }
  } else if (!(node instanceof DocumentFragment)) return false;
  for (const child of children) if (holdsIn(child, seen)) return true;
  return false;
}

/**
 * Say whether the replacing view drawn into `root` for the inputs `gen`
 * holds something, and again each time that changes, as it draws later or
 * clears what it drew; until `stop`.
 */
function followHolds(root: HTMLElement, gen: number): () => void {
  let said: boolean | null = null;
  const observed = new WeakSet<Node>();
  // Looked at once for all that changed at a time.
  let looking = false;
  const soon = () => {
    if (looking) return;
    looking = true;
    queueMicrotask(() => {
      looking = false;
      tell();
    });
  };
  const observer = new MutationObserver(soon);
  const watch = (node: Node) => {
    if (observed.has(node)) return;
    observed.add(node);
    // Any attribute: one hides it, or slots it elsewhere, by its own rules.
    observer.observe(node, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    // What a slot shows changes without its tree changing.
    node.addEventListener('slotchange', soon);
  };
  let stopped = false;
  const tell = () => {
    if (stopped) return;
    const holds = holdsIn(root, watch);
    if (holds === said) return;
    said = holds;
    post({ type: 'holds', gen, holds });
  };
  watch(root);
  shadowMade = tell;
  tell();
  return () => {
    stopped = true;
    observer.disconnect();
    if (shadowMade === tell) shadowMade = null;
  };
}

/** The inputs a replacing view draws now, or is to draw once it is registered. */
let replaceInputs: { props: unknown; gen: number } | null = null;
/** The replacing view drawn now: its element, its cleanup, and what follows it. */
let replaceDrawn: { root: HTMLElement; cleanup: unknown; stop: () => void } | null = null;
/** The replacing view, once registered and drawn: drawn again only as new inputs come. */
let replaceView: View<never> | null = null;

/**
 * Draw the replacing view for the inputs now, in a new element in place of
 * what it drew for those before, which goes with its cleanup: what it
 * still does for them lands where nothing shows.
 */
function drawReplaced() {
  const view = replaceView;
  const inputs = replaceInputs;
  if (!view || !inputs) return;
  const was = replaceDrawn;
  replaceDrawn = null;
  if (was) {
    was.stop();
    try {
      if (typeof was.cleanup === 'function') was.cleanup();
    } catch {
      // Its cleanup failed: what it drew goes all the same.
    }
    was.root.remove();
  }
  const root = document.createElement('div');
  root.id = 'view';
  document.body.append(root);
  let cleanup: unknown;
  try {
    cleanup = view(root, JSON.parse(JSON.stringify(inputs.props ?? null)) as never);
  } catch (error) {
    root.remove();
    post({ type: 'failed', message: failed(error), gen: inputs.gen });
    return;
  }
  replaceDrawn = { root, cleanup, stop: followHolds(root, inputs.gen) };
}

/** Whether the view is being drawn: setters called then do nothing, as on the web (`drawBlock`). */
let drawingNow = false;
/** The drawn view's setter, which goes to the page unless called as it is drawn. */
const unlessDrawing =
  <A extends unknown[]>(set: (...args: A) => void) =>
  (...args: A) => {
    if (!drawingNow) set(...args);
  };

/**
 * Draw the view `start.draw` names into the frame, with props whose setters
 * ask the page: once it is registered, if it isn't yet, or failed after a
 * while if it never is.
 */
function draw(start: FrameStart) {
  const drawing = start.draw;
  if (!drawing) return;
  if (drawing.kind === 'replace') {
    replaceInputs ??= { props: drawing.props, gen: drawing.gen };
    // Once registered, the first registration it has, as other views.
    const show = () => {
      const view = viewOf(drawing);
      if (!view || replaceView) return;
      replaceView = view;
      late = null;
      drawReplaced();
    };
    late = show;
    show();
    setTimeout(() => {
      if (!replaceView) post({ type: 'failed', message: 'It no longer draws this' });
    }, LATE_MS);
    return;
  }
  const root = document.createElement('div');
  root.id = 'view';
  if (drawing.kind === 'inline' || (drawing.kind === 'region' && drawing.inline))
    root.className = 'inline';
  document.body.append(root);
  let props: unknown;
  switch (drawing.kind) {
    case 'block': {
      const { source, page, properties, setSource, setProperty } = drawing.props;
      props = {
        source,
        page,
        properties,
        setSource: setSource
          ? unlessDrawing(
              (text: string) => void ask('view.setSource', [String(text)]).catch(() => {}),
            )
          : null,
        setProperty: setProperty ? unlessDrawing(setter) : null,
      } satisfies BlockProps;
      break;
    }
    case 'inline': {
      const { text, page, properties, setText, setProperty } = drawing.props;
      props = {
        text,
        page,
        properties,
        setText: setText
          ? unlessDrawing(
              (next: string) => void ask('view.setSource', [String(next)]).catch(() => {}),
            )
          : null,
        setProperty: setProperty ? unlessDrawing(setter) : null,
      } satisfies InlineProps;
      break;
    }
    case 'region':
      props = { page: handleOf(drawing.props.page) } satisfies PageViewProps;
      break;
    case 'appView':
      props = {
        // Leaves the plugin's page for a page of the app, as the page decides;
        // as on the web, even as it draws, as a page that goes straight on.
        openPage: (page: PageRef) =>
          void ask('view.openPage', [{ spaceId: page?.spaceId, pageId: page?.pageId }]).catch(
            () => {},
          ),
      } satisfies AppViewProps;
      break;
  }
  let shown = false;
  // Drawn once, from the first registration this frame has of it: one the
  // plugin registers again in its place isn't drawn afresh on the phone yet.
  const show = () => {
    const view = viewOf(drawing);
    if (!view || shown) return;
    shown = true;
    late = null;
    drawingNow = true;
    try {
      view(root, props as never);
    } catch (error) {
      post({ type: 'failed', message: failed(error) });
      return;
    } finally {
      drawingNow = false;
    }
    followSize(root);
  };
  late = show;
  show();
  // Not registered yet, as one a plugin registers once a call of its
  // `activate` answers: failed if it still isn't after a while.
  setTimeout(() => {
    if (!shown) post({ type: 'failed', message: 'It no longer draws this' });
  }, LATE_MS);
}

/**
 * A view's `setProperty`, as the web's: refused at once for what no page's
 * properties can hold, as the page's checks would refuse it; anything else
 * goes to the page, which sets it as the person's own change.
 */
const isScalar = (value: unknown) =>
  value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value);

function setter(key: string, value: unknown) {
  if (typeof key !== 'string' || key === '')
    throw new PluginError('invalid', 'A property’s name is text');
  // What a property can hold, as the web's `checkedProperty` checks it. A
  // name it can't have is refused by the page, which this frame can't wait for.
  const fits =
    isScalar(value) ||
    (Array.isArray(value) &&
      value.every((item) => isScalar(item) || (Array.isArray(item) && item.every(isScalar))));
  if (!fits)
    throw new PluginError(
      'invalid',
      'A property holds text, a number, true or false, or a list of them',
    );
  // Refused there, as a page whose properties don't read: nothing more to say here.
  ask('view.setProperty', [key, value]).catch(() => {});
}

async function start(given: FrameStart) {
  started = given;
  location = given.location;
  document.documentElement.lang = given.language;
  for (const css of given.styles) {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
  }
  const host = hostFor(given);
  try {
    const url = URL.createObjectURL(new Blob([given.code], { type: 'text/javascript' }));
    const module: unknown = await import(/* @vite-ignore */ url);
    const definition =
      typeof module === 'object' && module !== null && 'default' in module ? module.default : null;
    if (
      typeof definition !== 'object' ||
      definition === null ||
      !('activate' in definition) ||
      typeof definition.activate !== 'function'
    )
      throw new Error('Its ui file defines no plugin');
    await (definition.activate as (host: AppHost) => unknown)(host);
  } catch (error) {
    post({ type: 'startFailed', message: failed(error) });
    return;
  }
  post({ type: 'started' });
  if (given.role === 'home') registered();
  else draw(given);
}

async function runCommand(id: number, commandId: string, page: HandleData) {
  const command = commands.get(commandId);
  try {
    if (!command) throw new PluginError('unloaded', 'The command is gone');
    await command.run({ page: handleOf(page) });
    post({ type: 'commandDone', id });
  } catch (error) {
    const code: PluginErrorCode = error instanceof PluginError ? error.code : 'failed';
    post({ type: 'commandDone', id, error: { code, message: failed(error) } });
  }
}

/**
 * Each event and page whose handlers run now, with the latest that came
 * meanwhile: one run at a time, the latest waiting replacing the rest, as
 * the web's runtime runs them (`tell`).
 */
const running = new Map<string, { next: unknown; waiting: boolean }>();

function deliver(event: string, payload: unknown) {
  if (event === 'location.changed') location = payload as AppLocation;
  const page =
    typeof payload === 'object' && payload !== null && 'page' in payload
      ? (payload.page as { pageId?: unknown } | null)
      : null;
  // Per page only for the page's own events, as the web's runtime keys them.
  const perPage = event === 'page.shown' || event === 'draft.saved';
  const key = perPage && typeof page?.pageId === 'string' ? `${event}:${page.pageId}` : event;
  const slot = running.get(key);
  if (slot) {
    slot.next = payload;
    slot.waiting = true;
    return;
  }
  const mine = { next: null as unknown, waiting: false };
  running.set(key, mine);
  void (async () => {
    for (let told: unknown = payload, more = true; more;) {
      await Promise.all(
        [...(handlers.get(event) ?? [])].map(async (handler) => {
          try {
            await handler(told);
          } catch (error) {
            post({ type: 'handlerFailed', event, message: failed(error) });
          }
        }),
      );
      more = mine.waiting;
      told = mine.next;
      mine.waiting = false;
    }
    running.delete(key);
  })();
}

addEventListener('message', (event: MessageEvent<ToFrame>) => {
  // Only the page that made this frame.
  if (event.source !== parent) return;
  const message = event.data;
  if (typeof message !== 'object' || message === null) return;
  switch (message.type) {
    case 'start':
      if (!started) void start(message.start);
      return;
    case 'answer': {
      const call = waiting.get(message.id);
      if (!call) return;
      waiting.delete(message.id);
      if ('error' in message)
        call.reject(new PluginError(message.error.code, message.error.message));
      else call.resolve(message.value);
      return;
    }
    case 'event':
      deliver(message.event, message.payload);
      return;
    case 'command':
      void runCommand(message.id, message.commandId, message.page);
      return;
    case 'location':
      // Where the person is now, as `host.app.location.get` reads it.
      location = message.location;
      return;
    case 'props':
      // A replacing view's new inputs, drawn in place once it draws.
      if (started?.draw?.kind !== 'replace' || typeof message.gen !== 'number') return;
      replaceInputs = { props: message.props, gen: message.gen };
      drawReplaced();
      return;
  }
});

post({ type: 'ready' });
