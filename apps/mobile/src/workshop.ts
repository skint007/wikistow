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
import type { AiSession, AiSessionOptions } from '@wikistow/client';
import type {
  Built,
  BuildResult,
  WorkshopChat,
  SampleTrashRequest,
  WorkshopModel,
  WorkshopPreview,
  WorkshopWords,
} from '@wikistow/client/workshop';
import type { Caller } from '@wikistow/client/plugin-host';
import type { BuildDiagnostic, PluginScope } from '@wikistow/contracts';
import type { Json } from '@wikistow/client/plugin-manage';
import { replayFrom, startWrites, START_WRITES } from '@wikistow/client/plugin-start';
import {
  commandsOf,
  PluginRefusal,
  type CallFrom,
  type CallPlace,
  type PluginCommand,
  type PluginSet,
} from './plugins';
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
 * The build the preview runs, as the page would be given it: its key, with
 * `+ui` once its app code may run. Null for none, and for the one refresh
 * while a version loads afresh.
 */
function buildOf(workshop: WorkshopModel): string | null {
  const previewed = workshop.previewed();
  if (!previewed) return null;
  // Its manifest names its app code only once that may run (`previewed`).
  const { key, manifest } = previewed.plugin;
  return manifest.ui === undefined ? key : `${key}+ui`;
}

/**
 * The preview's plugin as a page runs it, with its files' text from the
 * build, under `key`: the key of its listing (`Listing`), which the page
 * starts it afresh for, and each call it makes names.
 */
function previewSet(workshop: WorkshopModel, runtime: string, key: string): PluginSet {
  const previewed = workshop.previewed();
  const running = workshop.state().running;
  if (!previewed || !running) return { runtime, plugins: [] };
  const { access, settings } = previewed;
  const plugin = { ...previewed.plugin, key };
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

/** A command for the workshop's runtime to run (`wikistowRunCommand`). */
export type RunAsked = {
  id: number;
  pluginId: string;
  commandId: string;
  page: { spaceId: string; pageId: string };
  shown: { version: 'draft' | 'published'; revision: string };
  /** The listing it is for: the document runs it only by that build. */
  key: string;
};

/** How the app tells the runtime's document: a command to run, the sample shown. */
export type RuntimePosts = {
  run: (asked: RunAsked) => void;
  shown: (page: { spaceId: string; pageId: string } | null) => void;
};

/** The listing that runs in the preview now, as the runtime is judged by it. */
type Current = () => { build: string | null; key: string | null };

/**
 * The workshop's runtime (#1439): one document per workshop, drawn by the
 * You stack outside its screens (`WorkshopRuntime`), that runs the version
 * in the preview as the web's preview runtime does, and draws nothing. Its
 * commands run there, whatever the sample page shown does meanwhile, and
 * it tells what the plugin registered and what went wrong as it started,
 * for the assistant's report. A document that goes fails what it ran.
 */
export class PreviewRuntime {
  readonly #current: Current;
  readonly #problems: (problems: readonly { key: string; problem: string }[]) => void;
  #post: RuntimePosts | null = null;
  /** The sample the preview shows, which the document's location says. */
  #shown: { spaceId: string; pageId: string } | null = null;
  #commands: readonly PluginCommand[] = [];
  /** The keys the document was last given and set in place. */
  #set: readonly string[] = [];
  /** The keys it said finished starting, since it loaded. */
  readonly #started = new Set<string>();
  readonly #running = new Map<number, (error?: string) => void>();
  #next = 0;
  readonly #listeners = new Set<() => void>();
  readonly #waiting = new Set<() => void>();
  #ended = false;

  constructor(
    current: Current,
    problems: (problems: readonly { key: string; problem: string }[]) => void,
  ) {
    this.#current = current;
    this.#problems = problems;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  #changed() {
    for (const listener of [...this.#listeners]) listener();
    for (const waiter of [...this.#waiting]) waiter();
  }

  /** A document loaded, and is told with `post`: nothing before it holds. */
  loaded(post: RuntimePosts) {
    this.#fail();
    this.#post = post;
    post.shown(this.#shown);
    this.#commands = [];
    this.#set = [];
    this.#started.clear();
    this.#changed();
  }

  /** The document went, as its process did: what it ran fails. */
  gone() {
    this.#post = null;
    this.#fail();
    this.#commands = [];
    this.#set = [];
    this.#started.clear();
    this.#changed();
  }

  #fail() {
    for (const [id, done] of this.#running) {
      this.#running.delete(id);
      // Said as the web's "It failed": no plugin's words.
      done('');
    }
  }

  /** What the document said, beside its plugins' calls. */
  heard(message: Record<string, unknown>) {
    if (this.#ended) return;
    if (message['type'] === 'commands') {
      const list = commandsOf(message['commands']);
      if (list) this.#commands = list;
      this.#changed();
    } else if (message['type'] === 'set' || message['type'] === 'started') {
      const raw = message['keys'];
      const keys = Array.isArray(raw)
        ? raw.filter((key): key is string => typeof key === 'string')
        : [];
      if (message['type'] === 'set') this.#set = keys;
      else for (const key of keys) this.#started.add(key);
      this.#changed();
    } else if (message['type'] === 'commandDone') {
      const { id, error } = message;
      const done = typeof id === 'number' ? this.#running.get(id) : undefined;
      if (!done) return;
      this.#running.delete(id as number);
      done(typeof error === 'string' ? error : undefined);
    } else if (message['type'] === 'problems') {
      const list = Array.isArray(message['problems']) ? message['problems'] : [];
      this.#problems(
        list.flatMap((each: unknown) => {
          const { problem, key } = (each ?? {}) as { problem?: unknown; key?: unknown };
          return typeof problem === 'string' && typeof key === 'string' ? [{ problem, key }] : [];
        }),
      );
    }
  }

  /** The listing the preview runs now, if the document has it in place. */
  #runsNow(): string | null {
    const { key } = this.#current();
    return key !== null && this.#set.includes(key) ? key : null;
  }

  /** The commands the version in the preview registered, once the document runs it. */
  commands(): readonly PluginCommand[] {
    return this.#runsNow() !== null ? this.#commands : NO_COMMANDS;
  }

  /**
   * Settled once the document has finished starting what the preview runs
   * (its `activate`, however long), or nothing runs: the workshop allows it
   * its own time (`START_BUDGET_MS`).
   */
  started(): Promise<void> {
    return new Promise((resolve) => {
      const check = () => {
        const { build, key } = this.#current();
        if (!this.#ended && build !== null && (key === null || !this.#started.has(key))) return;
        this.#waiting.delete(check);
        resolve();
      };
      this.#waiting.add(check);
      check();
    });
  }

  /**
   * Run a command on a sample, in the document, by the listing the preview
   * runs now, which the document must have in place, and which it runs the
   * command only by: settled once it says it's done.
   */
  run(asked: Omit<RunAsked, 'id' | 'key'>): Promise<void> {
    const post = this.#post;
    const key = this.#runsNow();
    if (!post || this.#ended || key === null)
      return Promise.reject(
        new PluginRefusal('unloaded', 'The preview isn’t running that version'),
      );
    const id = (this.#next += 1);
    return new Promise((resolve, reject) => {
      this.#running.set(id, (error) =>
        error === undefined ? resolve() : reject(new Error(error)),
      );
      post.run({ id, ...asked, key });
    });
  }

  /**
   * The sample the preview shows now, or none: where the plugin sees the
   * person (`host.app.location`), as the web's preview routes it there.
   */
  show(page: { spaceId: string; pageId: string } | null) {
    if (this.#shown?.pageId === page?.pageId && this.#shown?.spaceId === page?.spaceId) return;
    this.#shown = page && { spaceId: page.spaceId, pageId: page.pageId };
    this.#post?.shown(this.#shown);
  }

  end() {
    this.#ended = true;
    this.#post = null;
    this.#fail();
    this.#changed();
    this.#listeners.clear();
  }
}

const NO_COMMANDS: readonly PluginCommand[] = [];

/**
 * The preview as the phone runs it: what runs is given to the sample page
 * shown again as it changes (`subscribe`). A plugin's own events and the
 * report's registrations are the page's to tell, which the assistant asks
 * for; until a page tells them, there are none.
 */
/**
 * What the version in the preview says it draws, as its manifest says it:
 * its plugin ID, the key of the listing that runs it now (`Listing`), if one does,
 * its block types and bare fences.
 */
type Claims = {
  id: string;
  key: string | null;
  blocks: readonly string[];
  fences: readonly string[];
};

class PhonePreview implements WorkshopPreview {
  readonly #listeners = new Set<() => void>();
  /** The workshop's runtime, once made: where its commands run. */
  runtime: PreviewRuntime | null = null;
  #stopped = false;
  /** What the version in the preview claims, for the report, as its manifest says it. */
  #claims: () => Claims | null = () => null;
  /** What went wrong as each build started, by its key, as the sample page last said. */
  #problems: readonly { key: string; problem: string }[] = [];

  /** What the version running claims, read as the report asks. */
  claimsFrom(claims: () => Claims | null) {
    this.#claims = claims;
  }

  /** What went wrong as the plugins the workshop's runtime runs started, by build. */
  problemsSaid(problems: readonly { key: string; problem: string }[]) {
    this.#problems = problems;
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  async refresh() {
    if (this.#stopped) return;
    for (const listener of [...this.#listeners]) listener();
  }

  // Once the workshop's runtime started it, so what it registers is in place.
  async started() {
    await this.runtime?.started();
  }

  stop() {
    this.#stopped = true;
    this.#listeners.clear();
  }

  /**
   * What the report reads (#1272): the blocks the running version's
   * manifest claims, which the sample page draws, and its startup problem
   * and commands as the workshop's runtime said them (#1439). Its regions
   * and spans aren't told yet.
   */
  get() {
    const claims = this.#claims();
    const blocks = new Map<string, unknown>();
    if (claims) {
      for (const type of claims.blocks) blocks.set(`plugin:${claims.id}/${type}`, true);
      for (const fence of claims.fences) blocks.set(fence, true);
    }
    return {
      plugins: claims
        ? [
            {
              plugin: { manifest: { id: claims.id } },
              // Only the build given now: one given before may still say what it said.
              problem:
                claims.key === null
                  ? null
                  : (this.#problems.find(({ key }) => key === claims.key)?.problem ?? null),
            },
          ]
        : [],
      commands: this.runtime?.commands() ?? [],
      blocks,
      inline: new Map(),
      regions: {},
    };
  }

  async blockResults() {
    return null;
  }

  // Plugins on the phone aren't told of events yet, as the person's own aren't.
  deliver() {}

  indexChanged() {}

  /** Run a command on a sample in the workshop's runtime, in its draft, as the web's preview runs it. */
  async runCommand(
    pluginId: string,
    commandId: string,
    shown: { page: { spaceId: string; pageId: string }; version: 'draft'; revision: string },
  ): Promise<void> {
    if (!this.runtime) throw new PluginRefusal('unloaded', 'The preview isn’t running');
    await this.runtime.run({
      pluginId,
      commandId,
      page: { spaceId: shown.page.spaceId, pageId: shown.page.pageId },
      shown: { version: shown.version, revision: shown.revision },
    });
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
  /** The AI conversation through the session's server (`aiSessionOpener`). */
  openSession: (options: AiSessionOptions) => AiSession;
  /** The SDK reference the model reads (`workshop-reference.txt`). */
  reference: () => Promise<string>;
};

/**
 * A workshop open on the phone: its conversation, which holds the client's
 * workshop, its builds, and its plugins as the preview's page asks.
 */
export type PhoneWorkshop = {
  chat: WorkshopChat;
  workshop: WorkshopModel;
  builds: BuildQueue;
  plugins: WorkshopPlugins;
  /** The workshop's runtime, where its commands run (#1439). */
  runtime: PreviewRuntime;
  /** Close the conversation, which keeps what changed last with the draft, and the workshop. */
  end: () => void;
};

/**
 * Open the workshop on a draft, with its conversation, as the web's
 * `WorkshopChat` opens one: it reads the draft and what it keeps, builds
 * it and previews what built; the conversation is kept with the draft.
 */
export async function openPhoneWorkshop(tools: WorkshopTools): Promise<PhoneWorkshop> {
  const { WorkshopChat, WorkshopModel } = await workshopLib();
  const reference = await tools.reference();
  const builds = new BuildQueue();
  const preview = new PhonePreview();
  let plugins: WorkshopPlugins | null = null;
  const w = tools.words;
  const chat = new WorkshopChat({
    draftId: tools.draftId,
    api: tools.api,
    workshop: (after) => {
      const workshop = new WorkshopModel({
        draftId: tools.draftId,
        ...(after && { after }),
        sharedBy: tools.sharedBy,
        api: tools.api,
        words: workshopWords(w),
        errorMessage: tools.errorMessage,
        build: builds.build,
        askTrash: tools.askTrash,
      });
      plugins = new WorkshopPlugins(workshop, preview, tools.runtime);
      const listings = plugins;
      preview.claimsFrom(() => {
        const plugin = workshop.previewed()?.plugin;
        if (!plugin) return null;
        const { manifest } = plugin;
        return {
          id: manifest.id,
          // The listing that runs it now, if one does: a problem said of any other isn't this one's.
          key: listings.listed(),
          blocks: manifest.blocks,
          fences: Object.keys(manifest.fences ?? {}),
        };
      });
      workshop.open(preview);
      return workshop;
    },
    openSession: tools.openSession,
    reference: () => reference,
    // The phone's workshop opens under You, where no page is on screen to copy.
    readPage: () => Promise.reject(new Error('No page to copy on the phone')),
    words: {
      tooLong: () => w.chatTooLong,
      notKept: (why) => filled(w.chatNotKept, { why }),
      stillWriting: () => w.chatStillWriting,
    },
    errorMessage: tools.errorMessage,
  });
  const made = plugins as WorkshopPlugins | null;
  if (!made) throw new Error('The workshop didn’t open');
  const runtime = new PreviewRuntime(
    () => ({ build: made.build(), key: made.listed() }),
    (problems) => preview.problemsSaid(problems),
  );
  preview.runtime = runtime;
  return {
    chat,
    workshop: chat.workshop,
    builds,
    plugins: made,
    runtime,
    end: () => {
      builds.end();
      runtime.end();
      made.end();
      chat.close();
    },
  };
}

const unsupported = () => new PluginRefusal('unsupported', 'The preview can’t do that');
const invalid = () => new PluginRefusal('invalid', 'Invalid arguments or ID');
const elsewhere = () =>
  new PluginRefusal('not-found', 'The workshop’s preview has only its own sample pages');

/**
 * A page handle's change as the SDK types it (`PageChange`): a title and
 * Markdown each text or left out, and data JSON, null or left out, nothing
 * else; null for anything else, which is refused before it reaches a sample.
 */
export function pageChangeOf(
  value: unknown,
): { title?: string; markdown?: string; data?: Json | null } | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { title, markdown, data, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return null;
  const text = (each: unknown) => each === undefined || typeof each === 'string';
  if (!text(title) || !text(markdown)) return null;
  return {
    ...(title === undefined ? {} : { title: title as string }),
    ...(markdown === undefined ? {} : { markdown: markdown as string }),
    // As it came, through JSON: JSON already.
    ...(data === undefined ? {} : { data: data as Json | null }),
  };
}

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
 * A build as the preview lists it to its pages (#1445): one listing for
 * each time a build starts to run there, under a key of its own (the
 * build's, then `@` and the listing's number), and the one caller every
 * call from it is answered with. A listing stops for good, at once, once
 * the preview runs anything else: another version, its app code allowed or
 * stopped, nothing, or the workshop ended. A call is answered only for the
 * listing its key names, and only while that one runs, after every wait;
 * no call is ever answered with another listing's caller.
 */
type Listing = {
  /** The key the page is given, and each call names. */
  key: string;
  /** The build it runs (`buildOf`). */
  build: string;
  pluginId: string;
  caller: Caller;
  stop: AbortController;
};

/**
 * The preview's plugin as the sample page's plugins ask for it and call
 * it, in place of the person's own (`PhonePlugins`): what runs is the
 * version in the preview, and each call is answered from the workshop's
 * sample pages, within the access its manifest asks for, as the web's
 * preview answers them (`samples.pages`, `samples.handle`).
 */
export class WorkshopPlugins {
  readonly #workshop: WorkshopModel;
  /**
   * The writes each listing's start made (#1469): the web's preview starts
   * the plugin once, in its runtime, where the phone starts it in its
   * runtime and in every sample page drawn, so every start after the first
   * is answered from the first's. A listing of its own starts afresh.
   */
  readonly #starts = startWrites();
  readonly #preview: PhonePreview;
  readonly #runtime: () => Promise<string>;
  /** The build listed last, while it still runs. */
  #listing: Listing | null = null;
  /** Numbers the listings, so no two are given the same key. */
  #listings = 0;
  #ended = false;
  readonly #unwatch: () => void;
  readonly #openers = new Set<(pageId: string) => void>();

  constructor(workshop: WorkshopModel, preview: PhonePreview, runtime: () => Promise<string>) {
    this.#workshop = workshop;
    this.#preview = preview;
    this.#runtime = runtime;
    // Stopped as what the workshop runs changes, as it changes: before any page lists again.
    this.#unwatch = workshop.subscribe(() => {
      const listing = this.#listing;
      if (listing && !this.#runs(listing)) this.#stop(listing);
    });
  }

  /** Told as what runs changes: pages ask again. */
  subscribe = (listener: () => void) => this.#preview.subscribe(listener);

  /** Whether `listing` is the one listed and the build the preview runs now. */
  #runs(listing: Listing) {
    return (
      !this.#ended &&
      !listing.stop.signal.aborted &&
      this.#listing === listing &&
      buildOf(this.#workshop) === listing.build
    );
  }

  #stop(listing: Listing) {
    listing.stop.abort();
    // What its starts wrote goes with it: a listing never runs again.
    this.#starts.forget(`${listing.pluginId}/${listing.key}`);
    if (this.#listing === listing) this.#listing = null;
  }

  /**
   * What the preview runs now: the build it runs, under its listing's key,
   * listed afresh, with a caller of its own, once it is another build than
   * the one listed before or that one stopped. Made in the same turn as it
   * is read, with no wait between.
   */
  async set(): Promise<PluginSet> {
    const [runtime, { writeLimit }] = await Promise.all([this.#runtime(), host()]);
    // From here to what it gives, no wait: what is read is what is listed.
    const was = this.#listing;
    if (was && !this.#runs(was)) this.#stop(was);
    const build = this.#ended ? null : buildOf(this.#workshop);
    if (build === null) return { runtime, plugins: [] };
    const listing = this.#listing ?? this.#list(build, writeLimit);
    return previewSet(this.#workshop, runtime, listing.key);
  }

  /** List `build` afresh, with a caller of its own. */
  #list(build: string, writeLimit: () => () => void): Listing {
    const previewed = this.#workshop.previewed();
    if (!previewed) throw new Error('Nothing runs in the preview');
    const { manifest } = previewed.plugin;
    const stop = new AbortController();
    const listing: Listing = {
      key: `${build}@${(this.#listings += 1)}`,
      build,
      pluginId: manifest.id,
      stop,
      caller: {
        id: manifest.id,
        name: manifest.name,
        signal: stop.signal,
        version: build,
        access: manifest.access,
        scopes: () => [],
        live: () => this.#runs(listing),
        write: writeLimit(),
        // Nothing it changes is shown outside the preview.
        wrote: () => {},
        changed: () => {},
      },
    };
    this.#listing = listing;
    return listing;
  }

  /** The build the preview runs now, as a listing would list it; null for none. */
  build(): string | null {
    return this.#ended ? null : buildOf(this.#workshop);
  }

  /** The key of the listing that runs now, if one does. */
  listed(): string | null {
    const listing = this.#listing;
    return listing && this.#runs(listing) ? listing.key : null;
  }

  /**
   * The listing `from` names, while it runs: refused `unloaded` otherwise,
   * as once another build, or none, runs in the preview.
   */
  #listingOf(from: CallFrom): Listing {
    const listing = this.#listing;
    if (
      !listing ||
      listing.key !== from.version ||
      listing.pluginId !== from.pluginId ||
      !this.#runs(listing)
    )
      throw new PluginRefusal('unloaded', 'That version of the plugin no longer runs');
    return listing;
  }

  /**
   * Answer `call` for the preview's plugin, as the web's preview runtime
   * answers it: only for the listing the call names (`from.version`), with
   * that listing's own caller, and refused `unloaded` once it no longer
   * runs, checked again after each wait, before it acts or answers.
   */
  async answer(from: CallFrom, call: string, args: unknown[], place: CallPlace): Promise<unknown> {
    if (this.#ended) throw new PluginRefusal('unloaded', 'The plugin was turned off');
    const workshop = this.#workshop;
    const [first] = args;
    try {
      if (call === 'app.navigate') {
        // The page's own call, as its location asks, names no plugin.
        const { SAMPLE_SPACE } = await workshopLib();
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
      // Found as the call comes, before any wait: never looked up again.
      const listing = this.#listingOf(from);
      const { caller } = listing;
      /** What it found or did, unless its listing stopped meanwhile. */
      const still = <T>(found: T): T => {
        if (!this.#runs(listing))
          throw new PluginRefusal('unloaded', 'That version of the plugin no longer runs');
        return found;
      };
      const { SAMPLE_SPACE } = still(await workshopLib());
      if (call.startsWith('pages.')) {
        const pages = workshop.samples.pages(caller);
        const name = call.slice('pages.'.length);
        if (!Object.hasOwn(pages, name)) throw unsupported();
        const run = pages[name as keyof typeof pages] as (...given: unknown[]) => Promise<unknown>;
        // Made as it starts: once for the listing, however many documents start it (#1469).
        if (from.startWrite !== undefined && START_WRITES.has(call))
          return still(
            await this.#starts.answer(
              `${from.pluginId}/${from.version}`,
              call,
              args,
              from.startWrite,
              () => run(...args),
              replayFrom((ref) => pages.read(ref)),
            ),
          );
        return still(await run(...args));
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
          return still(await place.read(from, args[1]));
        }
        case 'app.spaces':
          return caller.access === 'none'
            ? []
            : [{ spaceId: SAMPLE_SPACE, name: 'Sample pages', icon: null }];
        case 'settings.set':
          caller.write();
          workshop.setSettings(listing.pluginId, (first ?? {}) as never);
          await this.#preview.refresh();
          return still(null);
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

  /**
   * Answer `call` from the workshop's runtime (#1439), where the preview's
   * commands run, as `answer` answers the sample page's: for the listing
   * the call names, with its own caller, while it runs. A command's handle
   * names the sample it runs on, any of them, and edits it in its draft, as
   * in the web's preview's editor, on top of what that handle last read
   * (`handle.edit`'s second argument); `app.navigate` opens a sample in
   * the preview (`opened`).
   */
  async answerRuntime(from: CallFrom, call: string, args: unknown[]): Promise<unknown> {
    if (call !== 'handle.read' && call !== 'handle.edit')
      return this.answer(from, call, args, {
        page: null,
        read: () => Promise.reject(invalid()),
        open: (page) => this.#opened(page.pageId),
      });
    if (this.#ended) throw new PluginRefusal('unloaded', 'The plugin was turned off');
    try {
      const listing = this.#listingOf(from);
      const [first, second, change] = args;
      const ref = first as { spaceId?: unknown; pageId?: unknown } | null;
      const { SAMPLE_SPACE } = await workshopLib();
      // One that isn't there now, as trashed, is the store's to refuse: `not-found`.
      if (ref?.spaceId !== SAMPLE_SPACE || typeof ref.pageId !== 'string') throw invalid();
      const page = { spaceId: SAMPLE_SPACE, pageId: ref.pageId };
      if (!this.#runs(listing))
        throw new PluginRefusal('unloaded', 'That version of the plugin no longer runs');
      const done = <T>(found: T): T => {
        if (!this.#runs(listing))
          throw new PluginRefusal('unloaded', 'That version of the plugin no longer runs');
        return found;
      };
      if (call === 'handle.read') {
        const shown = second as { version?: unknown } | null;
        const version = shown?.version === 'published' ? 'published' : 'draft';
        return done(await this.#workshop.samples.handle(listing.caller, { page, version }).read());
      }
      if (second !== null && typeof second !== 'string') throw invalid();
      const checked = pageChangeOf(change);
      if (!checked) throw invalid();
      const { edit } = this.#workshop.samples.handle(
        listing.caller,
        { page, version: 'draft' },
        second,
      );
      if (!edit) throw unsupported();
      return done(await edit(checked));
    } catch (error) {
      throw refusal(error);
    }
  }

  /** Told as the runtime's plugin opens a sample (`app.navigate`): the preview shows it. */
  onOpened = (listener: (pageId: string) => void) => {
    this.#openers.add(listener);
    return () => void this.#openers.delete(listener);
  };

  #opened(pageId: string) {
    for (const listener of [...this.#openers]) listener(pageId);
  }

  /**
   * A sample as the preview's plugin reads it through a page handle: as it
   * is now, for the listing `from` names, with its own caller, while it runs.
   */
  async readVersion(
    from: CallFrom,
    page: { spaceId: string; pageId: string },
    version: 'draft' | 'published',
  ) {
    try {
      const listing = this.#listingOf(from);
      if (!this.#workshop.samples.get().some((sample) => sample.pageId === page.pageId))
        throw elsewhere();
      const read = await this.#workshop.samples.handle(listing.caller, { page, version }).read();
      if (!this.#runs(listing))
        throw new PluginRefusal('unloaded', 'That version of the plugin no longer runs');
      return read;
    } catch (error) {
      throw refusal(error);
    }
  }

  end() {
    this.#ended = true;
    this.#unwatch();
    if (this.#listing) this.#stop(this.#listing);
  }
}
