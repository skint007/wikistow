// The plugin runtime of a page on the phone (#1270): the web's own
// (`createRuntime`), run in the page that shows plugins (the editor's, the
// reader's), with what the phone gives it. The app sends the plugins the
// person approved and turned on, each with its files' text (`PluginSet`),
// and does what they ask of the host (`AppCalls`), checking each against
// the plugin's page access as the web's `pagesFor` does; nothing here holds
// a key or reaches the server.
//
// A plugin's app code never runs in this page, where the app's bridge is:
// the runtime is given a stand-in for it (`proxyPlugin`), whose home is a
// hidden sandboxed frame running the real code (`frames.ts`), and which
// registers here what the code registers there. Each view the runtime
// draws, a block, a span, a toolbar button, is a frame of its own that
// runs the plugin's code again and draws that one view. A script runs as
// on the web, in a worker in a sandboxed frame (`scriptFrame`), and its
// blocks' forms are drawn here, by the app.
import type { InstalledPlugin, PluginScope } from '@wikistow/contracts';
import {
  PluginError,
  type AppHost,
  type AppPlugin,
  type AppViewProps,
  type BlockProps,
  type Disposer,
  type InlineProps,
  type PageHandle,
  type PageViewProps,
  type Settings,
  type View,
} from '@wikistow/plugin-sdk';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createLocation } from '@/plugins/location';
import { writeLimit, type Caller, type HostPages } from '@/plugins/pages';
import {
  createRuntime,
  type PluginRuntime,
  type PluginSession,
  type ShownPage,
} from '@/plugins/runtime';
import type { ScriptHandlers } from '@/plugins/script-worker';
import type { AnyPluginStore } from '@/plugins/store';
import { FailedNote } from '@/plugins/views';
import pluginHost from '../../../web/public/plugin-host.js?raw';
import type { Drawing, HandleData, Registered, ToPage } from './frame-protocol';
import { lookOf, openFrame, type Frame } from './frames';
import { withoutNarrowed, writesKept } from './narrowed';
import { startIds, startWrites } from './start-writes';

/** A plugin as the app gives it: approved, turned on, its files read. */
export type PhonePlugin = {
  plugin: InstalledPlugin;
  /** Its page access, as the person set it. */
  access: PluginScope[];
  settings: Settings;
  /** Its `ui` file, its `script` file and its stylesheets, as text. */
  ui: string | null;
  script: string | null;
  styles: string[];
  /** How many times the app saw its page access narrow (#1470): it runs afresh as this changes. */
  restart?: number;
};

/** The plugins to run, and the frame's runtime (`frame.ts`, built) they run with. */
export type PluginSet = { runtime: string; plugins: PhonePlugin[] };

/**
 * Who asks: a plugin, by its ID and the version that runs here (its
 * installed hash, `InstalledPlugin.key`), which the app answers as, or
 * refuses once it no longer runs it (#1394); null for the page's own call.
 */
export type CallFrom = { id: string; version: string } | null;

/** What the page asks of the app for a plugin, which answers or refuses as the web's host would. */
export type AppCalls = (from: CallFrom, call: string, args: unknown[]) => Promise<unknown>;

// The web's script runner (`script-worker.ts`) uses `Promise.withResolvers`,
// which WebViews on iOS before 17.4 lack.
if (typeof Promise.withResolvers !== 'function') {
  Object.defineProperty(Promise, 'withResolvers', {
    configurable: true,
    writable: true,
    value<T>() {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
      });
      return { promise, resolve, reject };
    },
  });
}

/**
 * Why a plugin navigates (#1401), which the app weighs for one of its own
 * pages: just tapped in the frame that asked, as this page also saw
 * (`activated`); or a frame asking as it starts (`starting`), its home
 * (`home`) or a view. Each page on
 * the phone starts the plugins again, where the web starts them once, so
 * only these tell the person's own navigation from one a plugin makes by
 * itself as a page or a frame starts.
 */
export type NavigateWhy = { activated: boolean; starting: boolean; home: boolean };

/** Why the plugin navigating now does, read as its call goes to the app. */
let navigatingWhy: NavigateWhy | null = null;

/** Whether the person just tapped or typed in this page or a frame in it, as the browser says. */
const pageActivated = () =>
  (navigator as { userActivation?: { isActive: boolean } }).userActivation?.isActive === true;

/**
 * What a page drawing a replacing view (`search.results`) and the view's
 * frame say to each other: the inputs' number it is drawn for, new inputs
 * given in place (`give`, set once its frame is made), and what the frame
 * says it shows (`told`).
 */
export type ReplaceChannel = {
  /** The number of the inputs the view is drawn with first. */
  gen: number;
  /** Whether it drew something for the inputs `gen` (`holds`), as the web judges it; `failed` once it can't draw. */
  told(state: { gen: number; holds: boolean; failed?: true }): void;
  /** Draw it in place for new inputs, numbered: set by the runtime as it draws the view. */
  give?: (props: unknown, gen: number) => void;
};

const replaceChannels = new WeakMap<HTMLElement, ReplaceChannel>();

/** Draw the replacing view about to be drawn into `element` through `channel`. */
export function replaceChannel(element: HTMLElement, channel: ReplaceChannel) {
  replaceChannels.set(element, channel);
}

/** What a home has registered before it says anything. */
const NOTHING_REGISTERED: Registered = {
  blocks: [],
  inline: [],
  regions: [],
  replaced: [],
  commands: [],
  events: [],
};

/** How long a page waits for a plugin to start before it shows its page and draws on. */
const START_MS = 5_000;

/**
 * How long a plugin's own page may take to start and draw before it says
 * it failed: its plugin's start, and a view frame's wait for a late
 * registration (`LATE_MS` in `frame.ts`), and some.
 */
const PAGE_DRAWN_MS = 20_000;

const unsupported = () => new PluginError('unsupported', 'The phone can’t do that yet');
const unloaded = () => new PluginError('unloaded', 'The plugin was turned off');

/** The page operations a plugin gets, each asked of the app as the plugin, while it runs. */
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
] as const satisfies readonly (keyof HostPages)[];

/**
 * A script's worker in a sandboxed frame of its own, as the web's
 * (`script-frame.ts`): the web's own host script (`plugin-host.js`) in place
 * of the frame's runtime, given its script's text rather than fetching it,
 * as this page has no address. Once it is ready, the script goes with a
 * port, over which its worker's messages come and go.
 */
function scriptFrame(plugin: PhonePlugin, on: ScriptHandlers) {
  const source = plugin.script;
  if (source === null) throw new Error('It has no script');
  const { id, name } = plugin.plugin.manifest;
  const holder = document.createElement('div');
  holder.hidden = true;
  document.body.append(holder);
  const channel = new MessageChannel();
  let open = true;
  channel.port1.onmessage = (event: MessageEvent<unknown>) => {
    const data = event.data;
    if (!open || typeof data !== 'object' || data === null) return;
    if ('error' in data && typeof data.error === 'string') on.error(data.error);
    else if ('message' in data) on.message(data.message);
  };
  const frame = openFrame(holder, {
    runtime: pluginHost,
    title: name,
    pluginId: id,
    // Its messages are `start` and `end`, numbered, which `ToFrame` doesn't name.
    ready: (ready) =>
      ready.post({ type: 'start', id: 0, name: id, source } as never, [channel.port2]),
    call: () => Promise.reject(unsupported()),
    heard: () => {},
  });
  return {
    post: (message: unknown) => channel.port1.postMessage(message),
    close: () => {
      if (!open) return;
      open = false;
      channel.port1.close();
      frame.close();
      holder.remove();
    },
  };
}

/** The page's plugin runtime, and how the app gives it plugins. */
export type PhoneRuntime = {
  runtime: PluginRuntime;
  /**
   * The plugins to run now, or null for none, as while the app has none for
   * this page: listed again, as the web lists again after a change, so what
   * still runs keeps running and is told of its settings' change; settled
   * once each has started, so what it registers as it starts is in place.
   */
  set(next: PluginSet | null): Promise<void>;
  /** Where the person is, which plugins read and are told of. */
  location: ReturnType<typeof createLocation>;
  /**
   * The page's palette or theme changed: each open frame is told the look
   * where its view is, as it was told it as it started.
   */
  restyle(): void;
};

export function createPhoneRuntime({
  call,
  language,
  handle,
}: {
  call: AppCalls;
  language: () => string;
  /** The page handle a view or command gets for the page shown: the editor's or the reader's. */
  handle: (caller: Caller, shown: ShownPage) => PageHandle;
}): PhoneRuntime {
  let current: PluginSet | null = null;
  /** The sets given, each listed after the one before (`set`). */
  let setting: Promise<void> = Promise.resolve();
  // Another object for each set given: the runtime ends what runs and starts afresh.
  let token: object | null = null;
  const listeners = new Set<() => void>();
  const session: PluginSession = {
    get: () => token,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const entry = (id: string) => current?.plugins.find(({ plugin }) => plugin.manifest.id === id);

  const store: AnyPluginStore = {
    async list() {
      const plugins = current?.plugins ?? null;
      return {
        safeMode: false,
        plugins: plugins?.map(({ plugin }) => plugin) ?? null,
        access: Object.fromEntries((plugins ?? []).map((p) => [p.plugin.manifest.id, p.access])),
        settings: Object.fromEntries(
          (plugins ?? []).map((p) => [p.plugin.manifest.id, p.settings]),
        ),
        offHere: [],
        unavailable: {},
      };
    },
    approve: () => Promise.reject(unsupported()),
    async enable({ id }, on) {
      // The person's Turn off, where a view failed: the version given now.
      await call({ id, version: entry(id)?.plugin.key ?? '' }, 'enable', [on]);
      const found = entry(id);
      if (found) found.plugin = { ...found.plugin, enabled: on };
    },
    async setSettings({ id }, settings, version) {
      await call({ id, version: version ?? entry(id)?.plugin.key ?? '' }, 'settings.set', [
        settings,
      ]);
      const found = entry(id);
      if (found) found.settings = settings;
    },
    setAccess: () => Promise.reject(unsupported()),
    setOwnParts: () => Promise.reject(unsupported()),
    setOffHere: () => Promise.reject(unsupported()),
    remove: () => Promise.reject(unsupported()),
  };

  const location = createLocation();
  location.navigateWith(async (to) => {
    // Read as the call goes, before anything waits: the runtime's
    // `navigate` comes here at once from the plugin's call.
    const why: NavigateWhy = {
      // The frame's own word, and this page's, which a frame can't make up.
      activated: (navigatingWhy?.activated ?? false) && pageActivated(),
      starting: navigatingWhy?.starting ?? false,
      home: navigatingWhy?.home ?? false,
    };
    await call(null, 'app.navigate', [to, why]);
  });

  /** The page operations for `caller`, each asked of the app while it runs. */
  const pages = (caller: Caller): HostPages =>
    Object.fromEntries(
      PAGE_CALLS.map((name) => [
        name,
        async (...args: unknown[]) => {
          if (!caller.live()) throw unloaded();
          const answer = await call(caller, `pages.${name}`, args);
          // Done after it unloaded: whatever it did stands, but the plugin isn't told.
          if (!caller.live()) throw unloaded();
          return answer;
        },
      ]),
    ) as unknown as HostPages;

  /** Each start of a plugin's home here, numbered for the app (`start.writes`, #1469). */
  const nextStart = startIds();

  /** Each app-code frame open, by where it is: told the page's look again as it changes. */
  const placed = new Map<Frame, HTMLElement>();

  let runtime: PluginRuntime | null = null;
  const own = () => {
    if (!runtime) throw new Error('No runtime yet');
    return runtime;
  };

  /** What starts a frame for `plugin` with `start`'s role and drawing, in `parent`. */
  const frameFor = (
    plugin: PhonePlugin,
    parent: HTMLElement,
    draw: Drawing | null,
    options: {
      call: (call: string, args: unknown[]) => Promise<unknown>;
      heard: (message: ToPage) => void;
      inline?: boolean;
      sized?: () => void;
      fill?: boolean;
      restarted?: () => void;
    },
  ) => {
    const { manifest } = plugin.plugin;
    const code = plugin.ui;
    if (!current || code === null) throw unloaded();
    const frame = openFrame(parent, {
      runtime: current.runtime,
      title: manifest.name,
      pluginId: manifest.id,
      inline: options.inline ?? false,
      start: () => ({
        role: draw ? 'view' : 'home',
        manifest: {
          id: manifest.id,
          name: manifest.name,
          blocks: manifest.blocks,
          inline: manifest.inline,
          replaces: manifest.replaces,
        },
        code,
        // The page's look where the view goes, read as it starts, once its element is placed.
        styles: [lookOf(parent), ...plugin.styles],
        language: language(),
        location: location.get(),
        draw,
      }),
      call: options.call,
      heard: options.heard,
      ...(options.sized && { sized: options.sized }),
      ...(options.restarted && { restarted: options.restarted }),
      ...(options.fill && { fill: true }),
    });
    // Told the page's look again where it is, as the palette or theme changes (`restyle`).
    placed.set(frame, parent);
    const shown: Frame = {
      post: (message, transfer) => frame.post(message, transfer),
      restyle: (look) => frame.restyle(look),
      close() {
        placed.delete(frame);
        frame.close();
      },
    };
    return shown;
  };

  /**
   * The stand-in for `plugin`'s app code: activated, it opens the plugin's
   * home frame, and registers here, through the host the runtime gave it,
   * whatever the code registers there, each view drawn in a frame of its own.
   */
  const proxyPlugin = (plugin: PhonePlugin): AppPlugin => {
    const frames = new Set<Frame>();
    let close: () => void = () => {};
    return {
      activate(host: AppHost) {
        const pluginId = plugin.plugin.manifest.id;
        const holder = document.createElement('div');
        holder.hidden = true;
        document.body.append(holder);
        /** Each frame's page handles, by its number for them: a frame reaches only those it was given. */
        let nextHandle = 0;
        const handleData = (handles: Map<number, PageHandle>, page: PageHandle): HandleData => {
          const id = nextHandle++;
          handles.set(id, page);
          return { id, page: page.page, edit: page.edit !== null, editor: !!page.editor };
        };

        /** Whether its home is still starting (`activate` hasn't ended): what it navigates to then counts as its start. */
        let starting = true;
        /** Its start's navigations not yet answered: it is starting until they are. */
        let startsWaiting = 0;
        /** Started, its start's navigations answered too: its commands may show. */
        const startedFully = () => !starting && startsWaiting === 0;
        /** Its commands as it registered them, shown once it has started fully. */
        const showCommands = () => {
          if (startedFully() && lastRegistered) registered(lastRegistered);
        };
        /**
         * Its frames' page and settings calls here (#1469): whether its
         * home's start makes the writes it makes as it starts, asked of
         * the app once, as it first writes; a view's frame never makes
         * them, as the web never starts a plugin to draw a view.
         */
        const writes = startWrites(
          (startId) =>
            call({ id: pluginId, version: plugin.plugin.key }, 'start.writes', [
              startId,
            ]) as Promise<boolean>,
          nextStart,
        );

        /**
         * What any of the plugin's frames asks: the host's answer, as the
         * web's host gives it. `home`: asked by its home, not a view;
         * `starting`: whether the frame asking is in its `activate` now.
         */
        const answerFor =
          (handles: Map<number, PageHandle>, from: { home: boolean; starting: () => boolean }) =>
          (name: string, args: unknown[]) => {
            if (host.signal.aborted) return Promise.reject(unloaded());
            const [first, second] = args;
            if (name.startsWith('pages.')) {
              const method = name.slice('pages.'.length) as (typeof PAGE_CALLS)[number];
              if (!PAGE_CALLS.includes(method)) return Promise.reject(unsupported());
              const run = (host.pages as unknown as Record<string, (...a: unknown[]) => unknown>)[
                method
              ];
              return run
                ? Promise.resolve().then(() => run(...args))
                : Promise.reject(unsupported());
            }
            switch (name) {
              case 'settings.get':
                return host.settings?.get() ?? Promise.reject(unsupported());
              case 'settings.set':
                return host.settings?.set(first as Settings) ?? Promise.reject(unsupported());
              case 'settings.update':
                return host.settings?.update(first as Settings) ?? Promise.reject(unsupported());
              case 'app.navigate': {
                const said = second as { activated?: unknown } | undefined;
                navigatingWhy = {
                  activated: !from.home && said?.activated === true,
                  starting: from.starting(),
                  home: from.home,
                };
                const atStart = from.home && navigatingWhy.starting;
                let going: Promise<unknown>;
                try {
                  going = host.app?.navigate(first as never) ?? Promise.reject(unsupported());
                } finally {
                  navigatingWhy = null;
                }
                // Its start goes on until this is answered: no command shows meanwhile.
                if (atStart) {
                  startsWaiting += 1;
                  const settle = () => {
                    startsWaiting -= 1;
                    showCommands();
                    // Its start ends only now, with its commands in place.
                    if (startedFully()) resolveStarted();
                  };
                  void going.then(settle, settle);
                }
                return going;
              }
              case 'app.spaces':
                return host.app?.spaces.list() ?? Promise.reject(unsupported());
            }
            const page = typeof first === 'number' ? handles.get(first) : undefined;
            if (!name.startsWith('handle.')) return Promise.reject(unsupported());
            if (!page) return Promise.reject(new PluginError('invalid', 'Invalid arguments or ID'));
            const { editor } = page;
            switch (name) {
              case 'handle.read':
                return page.read();
              case 'handle.edit':
                return page.edit
                  ? page.edit(second as never)
                  : Promise.reject(new PluginError('forbidden', 'It can’t change this page'));
              case 'handle.selection':
                return editor
                  ? editor.selection()
                  : Promise.reject(new PluginError('unsupported', 'No editor here'));
              case 'handle.insert':
                return editor
                  ? editor.insert(second as string)
                  : Promise.reject(new PluginError('unsupported', 'No editor here'));
            }
            return Promise.reject(unsupported());
          };

        /**
         * What any of the plugin's frames asks, answered (`answerFor`): its
         * page and settings calls through its start's writes (#1469), the
         * rest at once.
         */
        const asked = (
          handles: Map<number, PageHandle>,
          from: { home: boolean; starting: () => boolean },
        ) => {
          const answer = answerFor(handles, from);
          return (name: string, args: unknown[]) =>
            name.startsWith('pages.') || name.startsWith('settings.')
              ? // Its start read as the call comes, before anything waits, as `navigatingWhy` is.
                writes.call(name, from.home, from.starting(), () => answer(name, args))
              : answer(name, args);
        };

        // Events aren't told to a plugin's frames on the phone yet (#1270's
        // next part): its handlers there are kept, and never run.

        // The home: what the code registers, mirrored here, and its commands run there.
        const homeHandles = new Map<number, PageHandle>();
        const commandsWaiting = new Map<
          number,
          (error?: { code: string; message: string }) => void
        >();
        let nextCommand = 0;
        const mirrored = new Map<string, Disposer>();
        /** What its home said it registered last, mirrored again once it has started. */
        let lastRegistered: Registered | null = null as Registered | null;
        const registered = (now: Registered) => {
          lastRegistered = now;
          const wanted = new Set<string>();
          /** What to register, once what it no longer has, or had before, is gone. */
          const adding: [string, () => Disposer][] = [];
          const mirror = (key: string, register: () => Disposer) => {
            if (!mirrored.has(key)) adding.push([key, register]);
          };
          for (const type of now.blocks) {
            const key = `block:${type}`;
            wanted.add(key);
            mirror(key, () => host.blocks.register({ type, view: blockView(type) }));
          }
          for (const type of now.inline) {
            const key = `inline:${type}`;
            wanted.add(key);
            mirror(key, () => host.inline.register({ type, view: inlineView(type) }));
          }
          for (const { region, id } of now.replaced) {
            const key = `replace:${region}:${id}`;
            wanted.add(key);
            mirror(key, () => {
              // Optional in the SDK's types for older hosts; this runtime always has it.
              if (!host.ui.replace) throw unsupported();
              return host.ui.replace(region as never, { id, view: replaceView(region) } as never);
            });
          }
          for (const { region, id, title } of now.regions) {
            const key = `region:${region}:${id}`;
            wanted.add(key);
            mirror(key, () =>
              host.ui.register(
                region as never,
                {
                  id,
                  ...(title === undefined ? {} : { title }),
                  view: region === 'app.view' ? appView(id) : regionView(region, id),
                } as never,
              ),
            );
          }
          // Its commands only once its `activate` has ended (#1401): none can
          // be chosen while it starts, so what it navigates to as it starts
          // is never taken for a command's, nor overtakes one.
          for (const { id, title } of startedFully() ? now.commands : []) {
            // One registered wrongly (not text) is left out alone, before it is keyed.
            if (typeof id !== 'string' || typeof title !== 'string') continue;
            // Keyed by both, as JSON: `:` may be in either.
            const key = `command:${JSON.stringify([id, title])}`;
            wanted.add(key);
            mirror(key, () =>
              host.commands.register({
                id,
                title,
                run: ({ page }) =>
                  new Promise<void>((resolve, reject) => {
                    const call = nextCommand++;
                    commandsWaiting.set(call, (error) =>
                      error
                        ? reject(new PluginError(error.code as never, error.message))
                        : resolve(),
                    );
                    home.post({
                      type: 'command',
                      id: call,
                      commandId: id,
                      page: handleData(homeHandles, page),
                    });
                  }),
              }),
            );
          }
          // Gone first: one registered again in its place takes its name.
          for (const [key, off] of mirrored) {
            if (wanted.has(key)) continue;
            off();
            mirrored.delete(key);
          }
          for (const [key, register] of adding) {
            try {
              mirrored.set(key, register());
            } catch {
              // Refused here as there (a block its manifest doesn't claim): nothing to mirror.
            }
          }
        };

        let resolveStarted: () => void = () => {};
        let rejectStarted: (error: Error) => void = () => {};
        const started = new Promise<void>((resolve, reject) => {
          resolveStarted = resolve;
          rejectStarted = reject;
        });
        /** Its home's frame loaded once: `restarted` comes as each load starts it, the first too. */
        let loadedOnce = false;
        const home = frameFor(plugin, holder, null, {
          call: asked(homeHandles, { home: true, starting: () => starting }),
          heard(message) {
            switch (message.type) {
              case 'registered':
                registered(message);
                return;
              case 'started':
                starting = false;
                showCommands();
                // Started once its start's navigations are answered too, as
                // its commands show (#1439): what reads them then has them.
                if (startedFully()) resolveStarted();
                return;
              case 'startFailed':
                starting = false;
                showCommands();
                rejectStarted(new Error(message.message));
                return;
              case 'commandDone': {
                const done = commandsWaiting.get(message.id);
                commandsWaiting.delete(message.id);
                done?.(message.error);
                return;
              }
            }
          },
          // Loaded again, as it reloaded itself: its `activate` runs again,
          // a start of its own, whose writes are its own to ask for (#1469).
          // What it registered before is gone with it: what it registers now is mirrored.
          restarted: () => {
            if (!loadedOnce) {
              loadedOnce = true;
              return;
            }
            starting = true;
            writes.restart();
            registered(NOTHING_REGISTERED);
          },
        });
        frames.add(home);

        /** A view drawn in a frame of its own in `element`, its frame's calls answered for `props`. */
        const viewIn = (
          element: HTMLElement,
          draw: Drawing,
          extra: (name: string, args: unknown[]) => Promise<unknown> | null,
          handles: Map<number, PageHandle>,
          inline = false,
          /**
           * For a view that is all a screen shows (a plugin's own page): how
           * long it may take to start and draw, failed if it hasn't drawn by
           * then. Its frame fills the window and scrolls in itself.
           */
          page?: { drawnWithin: number },
          /** For a replacing view: what it shows is told, and new inputs go, through it. */
          channel?: ReplaceChannel,
        ) => {
          /** Whether its frame runs the plugin's `activate` still, which it does again for each view. */
          let viewStarting = true;
          const general = asked(handles, { home: false, starting: () => viewStarting });
          let frame: Frame | null = null;
          let timer: ReturnType<typeof setTimeout> | undefined;
          const fail = () => {
            if (frame) {
              frame.close();
              frames.delete(frame);
            }
            frame = null;
            const box = document.createElement('div');
            element.replaceChildren(box);
            const note = createRoot(box);
            note.render(
              createElement(FailedNote, {
                name: plugin.plugin.manifest.name,
                disable: () => void own().disable(pluginId),
              }),
            );
            return note;
          };
          let note: ReturnType<typeof createRoot> | null = null;
          frame = frameFor(plugin, element, draw, {
            inline,
            call: (name, args) => extra(name, args) ?? general(name, args),
            heard(message) {
              if (message.type === 'started' || message.type === 'startFailed')
                viewStarting = false;
              if (message.type === 'drawn') {
                if (typeof message.gen === 'number')
                  channel?.told({ gen: message.gen, holds: true });
                return;
              }
              if (message.type !== 'failed' && message.type !== 'startFailed') return;
              clearTimeout(timer);
              own().viewFailed(pluginId, new Error(message.message));
              note = fail();
              // For the inputs it failed on, if it says; otherwise those it has now.
              channel?.told({
                gen:
                  'gen' in message && typeof message.gen === 'number' ? message.gen : channel.gen,
                holds: false,
                failed: true,
              });
            },
            // Started again, as a frame moved in the editor loads afresh: its `activate` runs again.
            restarted: () => {
              viewStarting = true;
            },
            sized: () => clearTimeout(timer),
            ...((page || channel) && { fill: true }),
          });
          frames.add(frame);
          if (channel && draw.kind === 'replace') {
            const drawn = draw;
            channel.give = (props, gen) => {
              // Read as the frame starts, if it hasn't yet; drawn in place once it has.
              drawn.props = props;
              drawn.gen = gen;
              frame?.post({ type: 'props', props, gen });
            };
          }
          if (page)
            timer = setTimeout(() => {
              if (!frame) return;
              own().viewFailed(pluginId, new Error('It didn’t draw its page'));
              note = fail();
            }, page.drawnWithin);
          return () => {
            clearTimeout(timer);
            if (frame) {
              frame.close();
              frames.delete(frame);
            }
            element.replaceChildren();
            const shown = note;
            if (shown) queueMicrotask(() => shown.unmount());
          };
        };

        const blockView =
          (type: string): View<BlockProps> =>
          (element, props) =>
            viewIn(
              element,
              {
                kind: 'block',
                type,
                props: {
                  source: props.source,
                  page: { spaceId: props.page.spaceId, pageId: props.page.pageId },
                  properties: props.properties ?? null,
                  setSource: props.setSource !== null,
                  setProperty: !!props.setProperty,
                },
              },
              (name, args) => setters(name, args, props.setSource, props.setProperty),
              new Map(),
            );
        const inlineView =
          (type: string): View<InlineProps> =>
          (element, props) =>
            viewIn(
              element,
              {
                kind: 'inline',
                type,
                props: {
                  text: props.text,
                  page: { spaceId: props.page.spaceId, pageId: props.page.pageId },
                  properties: props.properties ?? null,
                  setText: props.setText !== null,
                  setProperty: !!props.setProperty,
                },
              },
              (name, args) => setters(name, args, props.setText, props.setProperty),
              new Map(),
              true,
            );
        const regionView =
          (region: string, id: string): View<PageViewProps> =>
          (element, props) => {
            const handles = new Map<number, PageHandle>();
            // A toolbar's view is a button or two in a row: sized to them both ways.
            const inline = region === 'editor.toolbar' || region === 'page.toolbar';
            return viewIn(
              element,
              {
                kind: 'region',
                region,
                id,
                props: { page: handleData(handles, props.page) },
                inline,
              },
              () => null,
              handles,
              inline,
            );
          };

        /**
         * A region the plugin replaces (`search.results`), in a frame of its
         * own that fills the window and scrolls in itself, given what the
         * page gives it as plain data, and new inputs in place, through the
         * element's channel (`replaceChannel`). Without one, nothing draws.
         */
        const replaceView =
          (region: string): View<unknown> =>
          (element, props) => {
            const channel = replaceChannels.get(element);
            if (!channel) return;
            return viewIn(
              element,
              {
                kind: 'replace',
                region,
                props: JSON.parse(JSON.stringify(props ?? null)) as unknown,
                gen: channel.gen,
              },
              () => null,
              new Map(),
              false,
              undefined,
              channel,
            );
          };

        /**
         * A plugin's own page (`app.view`), in a frame of its own, whose
         * `openPage` the frame asks of this page, checked as a page's
         * reference before the app is told.
         */
        const appView =
          (id: string): View<AppViewProps> =>
          (element, props) =>
            viewIn(
              element,
              { kind: 'appView', id },
              (name, args) => {
                if (name !== 'view.openPage') return null;
                const [page] = args;
                const ref = typeof page === 'object' && page !== null ? page : {};
                const { spaceId, pageId } = ref as Record<string, unknown>;
                if (typeof spaceId !== 'string' || typeof pageId !== 'string')
                  return Promise.reject(new PluginError('invalid', 'Invalid arguments or ID'));
                props.openPage({ spaceId, pageId });
                return Promise.resolve(null);
              },
              new Map(),
              false,
              { drawnWithin: PAGE_DRAWN_MS },
            );

        close = () => {
          for (const frame of frames) frame.close();
          frames.clear();
          holder.remove();
          for (const done of commandsWaiting.values())
            done({ code: 'unloaded', message: 'The plugin was turned off' });
          commandsWaiting.clear();
        };
        // Where the person is, kept current in each frame for `host.app.location.get`.
        const stopLocation = location.subscribe(() => {
          const now = location.get();
          for (const frame of frames) frame.post({ type: 'location', location: now });
        });
        const closeFrames = close;
        close = () => {
          stopLocation();
          closeFrames();
        };
        host.signal.addEventListener('abort', () => close(), { once: true });
        return started;
      },
      deactivate: () => close(),
    };
  };

  /** A view's own setters, as its frame asks for them; null for anything else. */
  const setters = (
    name: string,
    args: unknown[],
    setSource: ((text: string) => void) | null,
    setProperty: BlockProps['setProperty'],
  ): Promise<unknown> | null => {
    if (name === 'view.setSource') {
      if (!setSource)
        return Promise.reject(new PluginError('forbidden', 'Its text can’t change here'));
      if (typeof args[0] !== 'string')
        return Promise.reject(new PluginError('invalid', 'Text is text'));
      setSource(args[0]);
      return Promise.resolve(null);
    }
    if (name === 'view.setProperty') {
      if (!setProperty)
        return Promise.reject(
          new PluginError('forbidden', 'The page’s properties can’t change here'),
        );
      // Checked as the web checks it, which throws for one it refuses.
      return Promise.resolve().then(() => setProperty(String(args[0]), args[1] as never));
    }
    return null;
  };

  runtime = createRuntime(store, {
    session,
    // One count a version, which an activation started afresh counts on (#1470).
    writeLimit: writesKept(writeLimit),
    pages,
    handle,
    changed: () => {},
    location,
    spaces: (caller) => call(caller, 'app.spaces', []) as never,
    renderMarkdown: () => {
      throw unsupported();
    },
    code: {
      app: async (plugin) => {
        const found = entry(plugin.manifest.id);
        if (!found?.ui) throw new Error('It has no ui file here');
        return { default: proxyPlugin(found) };
      },
      script: (plugin) => (on) => {
        const found = entry(plugin.manifest.id);
        if (!found || !current) throw new Error('It has no script here');
        return scriptFrame(found, on);
      },
    },
  });
  runtime.start();

  return {
    runtime,
    location,
    restyle() {
      for (const [frame, parent] of placed) frame.restyle(lookOf(parent));
    },
    async set(next) {
      const own = runtime;
      // Each set is listed in turn, after the one before, whoever gives it
      // and whether or not they wait: one never reads what a later one put.
      const applied = setting.then(async () => {
        const opening = (current === null) !== (next === null);
        // One whose page access narrowed ends first, with what it drew, and
        // starts again below with the rest (#1470).
        const first = withoutNarrowed(current, next);
        if (first && own) {
          current = first;
          await own.refresh();
        }
        current = next;
        // Opened or ended: what ran ends, and what is listed starts afresh.
        if (opening) {
          token = next ? {} : null;
          for (const listener of listeners) listener();
        }
        await own?.refresh();
      });
      setting = applied.catch(() => {});
      await applied;
      if (!own) return;
      // Each one's start, or its time up: one whose `activate` waits on
      // something, as the page shown, holds up nothing.
      await Promise.all(
        (next?.plugins ?? []).map(({ plugin }) =>
          Promise.race([
            own.started(plugin.manifest.id),
            new Promise<void>((resolve) => setTimeout(resolve, START_MS)),
          ]),
        ),
      );
    },
  };
}
