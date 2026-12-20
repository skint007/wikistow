// The plugin workshop on the phone (#1272): the client's workshop on a
// draft (`@wikistow/client/workshop`), as the web runs it, with what the
// phone gives it. Builds are made in the build page (`workshop-build.html`,
// in a hidden WebView: the phone's engine has no WebAssembly), and the
// preview is a sample page in the reader, whose plugins' script runs the
// version in the preview in the same sandboxed frames as the person's own
// plugins (`useReaderPlugins`). What the plugin asks of the host is
// answered here, from the workshop's own sample pages: it reaches no page
// of the person's, no server and no key.
import type { ApiClient } from '@wikistow/client/api';
import type {
  Built,
  BuildResult,
  SampleTrashRequest,
  WorkshopModel,
  WorkshopPreview,
  WorkshopWords,
} from '@wikistow/client/workshop';
import type { Caller } from '@wikistow/client/plugin-host';
import type { BuildDiagnostic, PluginScope } from '@wikistow/contracts';
import { PluginRefusal, type CallFrom, type CallPlace, type PluginSet } from './plugins';
import type { Words } from './words';
import { filled } from './words';
import en from './locales/en.json';

// Loaded as they're needed, as the client library can be only once
// libsodium is ready (`sodium.ts`), after this module is.
const workshopLib = () => import('@wikistow/client/workshop');
const host = () => import('@wikistow/client/plugin-host');
const encoding = () => import('@wikistow/client');

/** The workshop's own words, in the language shown. */
export type WorkshopText = Words['workshop'];

/**
 * The workshop's words for what it says: in the language shown, and in
 * English where the assistant's tools may be the ones asking, whatever
 * the person's language, as the web's `english`.
 */
export function workshopWords(w: WorkshopText): WorkshopWords {
  const said = {
    oldServer: w.modelOldServer,
    failed: w.modelFailed,
    badPath: w.modelBadPath,
    notBinary: w.modelNotBinary,
    binaryTooLarge: w.modelBinaryTooLarge,
    tooManyFiles: w.modelTooManyFiles,
    tooLarge: w.modelTooLarge,
  };
  const e = en.workshop;
  const english = {
    notOpen: e.modelNotOpen,
    tooManyFiles: e.modelTooManyFiles,
    tooLarge: e.modelTooLarge,
    notBuilt: e.modelNotBuilt,
    mismatch: e.modelMismatch,
    fromBefore: e.modelFromBefore,
    notPreviewable: e.modelNotPreviewable,
  };
  const fill = (text: string, values: Record<string, string | number> = {}) =>
    filled(text, Object.fromEntries(Object.entries(values).map(([k, v]) => [k, String(v)])));
  return {
    said: (key, values) => fill(said[key], values),
    english: (key, values) => fill(english[key], values),
  };
}

/** A draft's files as the build page takes them. */
export type BuildAsked = {
  id: number;
  texts: [path: string, text: string][];
  binary: [path: string, base64: string][];
};

/** What the build page says (`apps/mobile-editor/src/workshop-build.ts`). */
type BuildSaid =
  | { type: 'ready' }
  | { type: 'broken'; message: string }
  | {
      type: 'built';
      id: number;
      diagnostics: BuildDiagnostic[];
      built: { manifest: unknown; files: string[]; hash: string; bytes: [string, string][] } | null;
    };

const BUILDER_GONE = 'The plugin builder stopped.';

/**
 * Builds asked of the build page, one queue for a workshop: each goes once
 * the page says it's ready, and is answered by number. A page that stops
 * (`gone`) fails the builds it had, which the workshop shows as builds that
 * failed, and the next page loaded takes the next.
 */
export class BuildQueue {
  /** How builds go to the page, once it said it's ready. */
  #post: ((asked: BuildAsked) => void) | null = null;
  /** How they go to the page loaded now, which hasn't said it's ready yet. */
  #loaded: ((asked: BuildAsked) => void) | null = null;
  #broken: string | null = null;
  #next = 1;
  readonly #waiting = new Map<
    number,
    { asked: BuildAsked; sent: boolean; done: (result: BuildResult) => void }
  >();

  /** Build a draft's files: what the build said, never a throw. */
  build = async (
    texts: ReadonlyMap<string, string>,
    binary: ReadonlyMap<string, Uint8Array>,
  ): Promise<BuildResult> => {
    const { toBase64 } = await encoding();
    const asked: BuildAsked = {
      id: this.#next++,
      texts: [...texts],
      binary: [...binary].map(([path, data]) => [path, toBase64(data)]),
    };
    if (this.#broken !== null) return failed(this.#broken);
    return new Promise((done) => {
      this.#waiting.set(asked.id, { asked, sent: false, done });
      this.#send();
    });
  };

  /** The build page loaded, and posts with `post`: nothing goes until it says it's ready. */
  loaded(post: (asked: BuildAsked) => void) {
    this.#post = null;
    this.#broken = null;
    this.#loaded = post;
  }

  #send() {
    const post = this.#post;
    if (!post) return;
    for (const each of this.#waiting.values()) {
      if (each.sent) continue;
      each.sent = true;
      post(each.asked);
    }
  }

  /** What the build page said. */
  async heard(data: string) {
    let said: BuildSaid;
    try {
      said = JSON.parse(data) as BuildSaid;
    } catch {
      return;
    }
    if (said.type === 'ready') {
      this.#post = this.#loaded;
      this.#send();
      return;
    }
    if (said.type === 'broken') {
      this.#broken = said.message;
      for (const [id, each] of this.#waiting) {
        this.#waiting.delete(id);
        each.done(failed(said.message));
      }
      return;
    }
    if (said.type !== 'built') return;
    const each = this.#waiting.get(said.id);
    if (!each) return;
    this.#waiting.delete(said.id);
    each.done(await resultOf(said));
  }

  /** The page stopped, as its process went: what it had fails, and nothing goes until another loads. */
  gone() {
    this.#post = null;
    this.#loaded = null;
    for (const [id, each] of this.#waiting) {
      if (!each.sent) continue;
      this.#waiting.delete(id);
      each.done(failed(BUILDER_GONE));
    }
  }

  /** The workshop ended: nothing more is built. */
  end() {
    this.gone();
    for (const [id, each] of this.#waiting) {
      this.#waiting.delete(id);
      each.done(failed(BUILDER_GONE));
    }
  }
}

const failed = (message: string): BuildResult => ({
  diagnostics: [{ severity: 'error', file: null, line: null, column: null, message }],
  built: null,
});

async function resultOf(said: Extract<BuildSaid, { type: 'built' }>): Promise<BuildResult> {
  if (!said.built) return { diagnostics: said.diagnostics, built: null };
  const { fromBase64 } = await encoding();
  return {
    diagnostics: said.diagnostics,
    built: {
      // As the page checked it, with the library's own check (`checkPlugin`): the app's own page.
      manifest: said.built.manifest as Built['manifest'],
      files: said.built.files,
      hash: said.built.hash,
      bytes: new Map(said.built.bytes.map(([path, data]) => [path, fromBase64(data)])),
    },
  };
}

/**
 * The key the preview's page runs its plugin by, which its frames name in
 * each call (#1394): another once its app code may run, or no longer may.
 */
function shownKey(workshop: WorkshopModel): string | null {
  const previewed = workshop.previewed();
  if (!previewed) return null;
  return workshop.state().appCode ? `${previewed.plugin.key}+ui` : previewed.plugin.key;
}

/** The preview's plugin as a page runs it, with its files' text from the build. */
async function previewSet(workshop: WorkshopModel, runtime: string): Promise<PluginSet> {
  const previewed = workshop.previewed();
  const running = workshop.state().running;
  if (!previewed || !running) return { runtime, plugins: [] };
  const { access, settings } = previewed;
  // Another key once its app code may run, or no longer may: the page's
  // runtime then starts it afresh, as the web's does after the empty
  // listing between (`allowAppCode`). The page lists again only once both
  // refreshes have passed, so the same key would keep what ran before.
  const plugin = { ...previewed.plugin, key: shownKey(workshop) ?? previewed.plugin.key };
  const { manifest } = plugin;
  const { files } = workshop.versionFiles(running.version);
  const decoder = new TextDecoder();
  const text = (path: string | undefined) => {
    if (path === undefined) return null;
    const file = files.find((each) => each.path === path);
    return file ? decoder.decode(file.data) : null;
  };
  const scopes: PluginScope[] = (access[manifest.id] ?? []).map((scope) => ({
    spaceId: scope.spaceId as PluginScope['spaceId'],
    folderId: null,
    access: scope.access,
  }));
  return {
    runtime,
    plugins: [
      {
        plugin,
        access: scopes,
        settings: settings[manifest.id] ?? {},
        ui: text(manifest.ui),
        script: text(manifest.script),
        styles: manifest.styles.flatMap((path) => {
          const style = text(path);
          return style === null ? [] : [style];
        }),
      },
    ],
  };
}

/**
 * The preview as the phone runs it: what runs is given to the sample page
 * shown again as it changes (`subscribe`). A plugin's own events and the
 * report's registrations are the page's to tell, which the assistant asks
 * for; until a page tells them, there are none.
 */
class PhonePreview implements WorkshopPreview {
  readonly #listeners = new Set<() => void>();
  #stopped = false;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  async refresh() {
    if (this.#stopped) return;
    for (const listener of [...this.#listeners]) listener();
  }

  // The page draws once it's given what runs: there is no runtime here to wait for.
  async started() {}

  stop() {
    this.#stopped = true;
    this.#listeners.clear();
  }

  get() {
    return { plugins: [], commands: [], blocks: new Map(), inline: new Map(), regions: {} };
  }

  async blockResults() {
    return null;
  }

  // Plugins on the phone aren't told of events yet, as the person's own aren't.
  deliver() {}

  indexChanged() {}

  async runCommand(): Promise<void> {
    throw new PluginRefusal('unsupported', 'Run a command from the sample page shown');
  }
}

/** What the phone's workshop needs of the app. */
export type WorkshopTools = {
  api: ApiClient;
  draftId: string;
  sharedBy: string | null;
  words: WorkshopText;
  errorMessage: (error: unknown) => string;
  /** The plugin frame's runtime (`plugin-frame.txt`), which the preview's frames run. */
  runtime: () => Promise<string>;
  /** Ask the person before the preview's plugin moves samples to the trash. */
  askTrash: (request: SampleTrashRequest, signal: AbortSignal) => Promise<boolean>;
};

/** A workshop open on the phone: the client's, its builds, and its plugins as the preview's page asks. */
export type PhoneWorkshop = {
  workshop: WorkshopModel;
  builds: BuildQueue;
  plugins: WorkshopPlugins;
  end: () => void;
};

/** Open the workshop on a draft: it reads it, builds it, and previews what built. */
export async function openPhoneWorkshop(tools: WorkshopTools): Promise<PhoneWorkshop> {
  const { WorkshopModel } = await workshopLib();
  const builds = new BuildQueue();
  const workshop = new WorkshopModel({
    draftId: tools.draftId,
    sharedBy: tools.sharedBy,
    api: tools.api,
    words: workshopWords(tools.words),
    errorMessage: tools.errorMessage,
    build: builds.build,
    askTrash: tools.askTrash,
  });
  const preview = new PhonePreview();
  const plugins = new WorkshopPlugins(workshop, preview, tools.runtime);
  workshop.open(preview);
  return {
    workshop,
    builds,
    plugins,
    end: () => {
      builds.end();
      plugins.end();
      workshop.end();
    },
  };
}

const unsupported = () => new PluginRefusal('unsupported', 'The preview can’t do that');
const invalid = () => new PluginRefusal('invalid', 'Invalid arguments or ID');
const elsewhere = () =>
  new PluginRefusal('not-found', 'The workshop’s preview has only its own sample pages');

/** A failure as the page hands it to the plugin: a `PluginError`'s code, or `failed`. */
function refusal(error: unknown) {
  if (error instanceof PluginRefusal) return error;
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'failed';
  return new PluginRefusal(code, error instanceof Error ? error.message : 'Something went wrong');
}

/**
 * The preview's plugin as the sample page's plugins ask for it and call
 * it, in place of the person's own (`PhonePlugins`): what runs is the
 * version in the preview, and each call is answered from the workshop's
 * sample pages, within the access its manifest asks for, as the web's
 * preview answers them (`samples.pages`, `samples.handle`).
 */
export class WorkshopPlugins {
  readonly #workshop: WorkshopModel;
  readonly #preview: PhonePreview;
  readonly #runtime: () => Promise<string>;
  /** The running version's caller, while it runs: its writes this minute and its unloading. */
  #caller: { key: string; caller: Caller; stop: AbortController } | null = null;
  #ended = false;

  constructor(workshop: WorkshopModel, preview: PhonePreview, runtime: () => Promise<string>) {
    this.#workshop = workshop;
    this.#preview = preview;
    this.#runtime = runtime;
  }

  /** Told as what runs changes: pages ask again. */
  subscribe = (listener: () => void) => this.#preview.subscribe(listener);

  /** What the preview runs now. */
  async set(): Promise<PluginSet> {
    const runtime = await this.#runtime();
    if (this.#ended) return { runtime, plugins: [] };
    return previewSet(this.#workshop, runtime);
  }

  /**
   * The caller for the version `from` names, while the preview runs it under
   * that key (`shownKey`, `+ui` included): made once it does, and refused once
   * another runs, after every wait, so a call never acts for the build that
   * replaced its own (#1394).
   */
  async #callerFor(from: CallFrom): Promise<Caller> {
    const shown = () => {
      const plugin = this.#workshop.previewed()?.plugin;
      if (this.#ended || !plugin || plugin.manifest.id !== from.pluginId)
        throw new PluginRefusal('unloaded', 'The plugin isn’t running');
      if (shownKey(this.#workshop) !== from.version)
        throw new PluginRefusal('unloaded', 'That version of the plugin no longer runs');
      return plugin;
    };
    shown();
    const key = from.version;
    if (this.#caller?.key === key) return this.#caller.caller;
    const { writeLimit } = await host();
    const plugin = shown();
    if (this.#caller?.key === key) return this.#caller.caller;
    this.#stopCaller();
    const stop = new AbortController();
    const { manifest } = plugin;
    const caller: Caller = {
      id: manifest.id,
      name: manifest.name,
      signal: stop.signal,
      version: key,
      access: manifest.access,
      scopes: () => [],
      live: () => !stop.signal.aborted && shownKey(this.#workshop) === key,
      write: writeLimit(),
      // Nothing it changes is shown outside the preview.
      wrote: () => {},
      changed: () => {},
    };
    this.#caller = { key, caller, stop };
    // Gone once another version, or none, runs.
    const unwatch = this.#preview.subscribe(() => {
      if (shownKey(this.#workshop) === key) return;
      unwatch();
      stop.abort();
      if (this.#caller?.caller === caller) this.#caller = null;
    });
    return caller;
  }

  #stopCaller() {
    this.#caller?.stop.abort();
    this.#caller = null;
  }

  /** Answer `call` for the preview's plugin, as the web's preview runtime answers it. */
  async answer(from: CallFrom, call: string, args: unknown[], place: CallPlace): Promise<unknown> {
    if (this.#ended) throw new PluginRefusal('unloaded', 'The plugin was turned off');
    const { pluginId } = from;
    const { SAMPLE_SPACE } = await workshopLib();
    const workshop = this.#workshop;
    const [first] = args;
    try {
      if (call === 'app.navigate') {
        // Only a sample page, in the preview: nowhere else.
        const to = first as { kind?: unknown; spaceId?: unknown; pageId?: unknown } | null;
        if (
          to?.kind === 'page' &&
          to.spaceId === SAMPLE_SPACE &&
          typeof to.pageId === 'string' &&
          workshop.samples.get().some((sample) => sample.pageId === to.pageId)
        ) {
          place.open({ spaceId: SAMPLE_SPACE, pageId: to.pageId });
          return null;
        }
        throw new PluginRefusal('unsupported', 'The preview opens only its sample pages');
      }
      // Only for the version the page runs, checked again after each wait.
      const caller = await this.#callerFor(from);
      if (call.startsWith('pages.')) {
        const pages = workshop.samples.pages(caller);
        const name = call.slice('pages.'.length);
        if (!Object.hasOwn(pages, name)) throw unsupported();
        const run = pages[name as keyof typeof pages] as (...given: unknown[]) => Promise<unknown>;
        return await run(...args);
      }
      switch (call) {
        case 'handle.read': {
          const ref = first as { spaceId?: unknown; pageId?: unknown } | null;
          if (
            !place.page ||
            ref?.spaceId !== place.page.spaceId ||
            ref.pageId !== place.page.pageId
          )
            throw invalid();
          return await place.read(pluginId, args[1]);
        }
        case 'app.spaces':
          return caller.access === 'none'
            ? []
            : [{ spaceId: SAMPLE_SPACE, name: 'Sample pages', icon: null }];
        case 'settings.set':
          caller.write();
          workshop.setSettings(pluginId, (first ?? {}) as never);
          await this.#preview.refresh();
          return null;
        case 'enable':
          if (typeof first !== 'boolean') throw invalid();
          // Turned off: nothing runs in the preview, as the web's preview unloads.
          if (!first) await workshop.unload();
          return null;
      }
    } catch (error) {
      throw refusal(error);
    }
    throw unsupported();
  }

  /** A sample as the preview's plugin reads it through a page handle: as it is now. */
  async readVersion(
    pluginId: string,
    page: { spaceId: string; pageId: string },
    version: 'draft' | 'published',
  ) {
    try {
      // A handle names no version: the one the preview runs now, still running once read.
      const caller = await this.#callerFor({ pluginId, version: shownKey(this.#workshop) ?? '' });
      if (!this.#workshop.samples.get().some((sample) => sample.pageId === page.pageId))
        throw elsewhere();
      const read = await this.#workshop.samples.handle(caller, { page, version }).read();
      if (!caller.live())
        throw new PluginRefusal('unloaded', 'That version of the plugin no longer runs');
      return read;
    } catch (error) {
      throw refusal(error);
    }
  }

  end() {
    this.#ended = true;
    this.#stopCaller();
  }
}
