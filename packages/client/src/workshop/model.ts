// The plugin workshop on a draft (#257, ADR 0004), as every app runs it
// (#1272): the draft's files, read from the server as it opens and held
// here, each change saved before it counts; numbered versions built from
// them and kept for the conversation; and which of them the preview runs.
// What differs between the apps comes in as ports: how a draft is built
// (the web's build worker, the phone's build page), how a build is made
// loadable for the preview, and the preview itself, a plugin runtime over
// the workshop's sample pages.
import {
  installedPlugin,
  pluginDraftRoutes,
  pluginRoutes,
  type BuildDiagnostic,
  type PluginUploadFile,
  type WorkshopFile,
  type WorkshopVersion,
} from '@wikistow/contracts';
import type { PageRef, Settings } from '@wikistow/plugin-sdk';
import type { CheckedPlugin } from '@wikistow/plugin-sdk/files';
import { MANIFEST_FILE, type Manifest } from '@wikistow/plugin-sdk/manifest';
import { z } from 'zod';
import type { ApiClient } from '../api/client.ts';
import { ApiError } from '../api/client.ts';
import { fromBase64, toBase64 } from '../encoding.ts';
import { pageBlockProperties, type BlockProperties } from '../plugin-host/block-properties.ts';
import type { IndexChange } from '../plugin-host/page-rows.ts';
import { KeptWorkshop } from './kept.ts';
import { SAMPLE_SPACE, sampleStore, type SampleTrashRequest } from './samples.ts';

const {
  draftKey,
  DRAFT_BINARY_KINDS,
  DRAFT_FILE_KINDS,
  draftPathProblem,
  isBinaryDraftPath,
  MAX_DRAFT_BINARY_FILE_BYTES,
  MAX_DRAFT_BYTES,
  MAX_DRAFT_FILE_BYTES,
  MAX_DRAFT_FILES,
} = pluginDraftRoutes;

/** Errors from the previewed plugin's code kept for the report, newest last. */
const MAX_ERRORS = 20;
/** A sample's text in the report, at most: the conversation goes to the model whole each step. */
const MAX_SAMPLE_TEXT = 8000;
/** How long a load waits for a plugin to start, as long as a script may take (`SCRIPT_BUDGET_MS`). */
const START_BUDGET_MS = 10_000;

/** What the workshop says in the person's language, by its key in the apps' `workshopModel` words. */
export type WorkshopSaid =
  | 'oldServer'
  | 'failed'
  | 'badPath'
  | 'notBinary'
  | 'binaryTooLarge'
  | 'tooManyFiles'
  | 'tooLarge';
/** What it says where the assistant's tools may be the ones asking: always English. */
export type WorkshopEnglish =
  | 'notOpen'
  | 'tooManyFiles'
  | 'tooLarge'
  | 'notBuilt'
  | 'mismatch'
  | 'fromBefore'
  | 'notPreviewable';

/** The workshop's words, as each app has them. */
export type WorkshopWords = {
  said: (key: WorkshopSaid, values?: Record<string, string | number>) => string;
  english: (key: WorkshopEnglish, values?: Record<string, string | number>) => string;
};

/** A build that worked: its folder's files, checked and hashed as the library does. */
export type Built = CheckedPlugin & { bytes: ReadonlyMap<string, Uint8Array> };

/** What a build said, and its folder if it worked. */
export type BuildResult = { diagnostics: BuildDiagnostic[]; built: Built | null };

/** What the workshop reads of the preview's runtime for its report. */
export type PreviewSnapshot = {
  plugins: readonly { plugin: { manifest: { id: string } }; problem: string | null }[];
  commands: readonly { id: string; title: string }[];
  blocks: ReadonlyMap<string, unknown>;
  inline: ReadonlyMap<string, unknown>;
  regions: Readonly<Record<string, readonly { id: string }[]>>;
};

/**
 * The preview: a plugin runtime of the workshop's own, over its sample
 * pages, which runs what `WorkshopModel.previewed` names. The web's is its
 * plugin runtime itself; the phone's runs in the page that shows a sample.
 */
export type WorkshopPreview = {
  /** List what runs again: what `previewed` names now. */
  refresh(): Promise<void>;
  /** Settled once the plugin has started, so what it registers as it starts is in place. */
  started(pluginId: string): Promise<unknown>;
  stop(): void;
  get(): PreviewSnapshot;
  blockResults(
    language: string,
    page: PageRef,
    source: string,
    properties: BlockProperties,
  ): Promise<{ fields: unknown; outputs: unknown } | null>;
  deliver(event: { event: 'draft.saved'; payload: { page: PageRef; revision: string } }): void;
  runCommand(
    pluginId: string,
    commandId: string,
    shown: { page: PageRef; version: 'draft'; revision: string; draft: null },
  ): Promise<void>;
  indexChanged(changes: readonly IndexChange[]): void;
};

/** What a workshop is made with. */
export type WorkshopPorts = {
  /** The plugin draft it works on. */
  draftId: string;
  /** A closed workshop's last changes to this draft: the draft is read after them. */
  after?: Promise<void>;
  /**
   * The name of the person who shared the draft (#315), or null for the
   * person's own: they read, change and preview it, and only its owner
   * publishes it.
   */
  sharedBy?: string | null;
  api: ApiClient;
  words: WorkshopWords;
  /** What went wrong, as the app says it to the person. */
  errorMessage: (error: unknown) => string;
  /** Build a draft's text files and fonts and images, as `wikistow-plugin build` lays them out. */
  build: (
    texts: ReadonlyMap<string, string>,
    binary: ReadonlyMap<string, Uint8Array>,
  ) => Promise<BuildResult>;
  /** Ask the person before a plugin in the preview moves samples to the trash. */
  askTrash: (request: SampleTrashRequest, signal: AbortSignal) => Promise<boolean>;
};

export type WorkshopState = {
  phase: 'starting' | 'ready' | 'failed' | 'ended';
  failure: string | null;
  /** The draft as the server last answered, once it is read. */
  draft: pluginDraftRoutes.DraftSummary | null;
  /** The draft's text files as saved, by path. */
  files: ReadonlyMap<string, string>;
  /** Its fonts and images under `public/` as saved, by path. */
  binary: ReadonlyMap<string, Uint8Array>;
  /**
   * For a copy of a library plugin, such as someone else's, the ID it
   * started from and its new one, as its manifest has it now.
   */
  copy: { from: string; id: string } | null;
  /** What last went wrong outside the plugin's own code, such as previewing on opening. */
  problem: string | null;
  /** Reading the draft, then building and previewing it, as it opens. */
  opening: boolean;
  /** Every build so far, failed ones too, oldest first, with those kept from before. */
  versions: readonly Version[];
  building: boolean;
  /** The version the preview runs: one that built. A failed build leaves it as it is. */
  running: Version | null;
  /** The person let this workshop's app code (`ui`) run in the preview, with the app's trust. */
  appCode: boolean;
  /** The running version's theme shown across the app, by ID. */
  theme: string | null;
  /** Uncaught errors from the running version's code, newest last. */
  errors: readonly string[];
};

/** A plugin block's fence in a sample's text: its info string and its text. */
type Fence = { language: string; source: string };

/**
 * The `plugin:<id>/<block>` fences in `markdown`, and those of the bare
 * languages in `bare` (a manifest's `fences`), in order.
 */
export function pluginFences(markdown: string, bare: ReadonlySet<string> = new Set()): Fence[] {
  const fences: Fence[] = [];
  let open: { marker: string; language: string; lines: string[] } | null = null;
  for (const line of markdown.split('\n')) {
    if (open) {
      if (
        line.trim().startsWith(open.marker) &&
        line.trim().replaceAll(open.marker[0] ?? '`', '') === ''
      ) {
        fences.push({ language: open.language, source: open.lines.join('\n') });
        open = null;
      } else open.lines.push(line);
      continue;
    }
    const match = /^ {0,3}(`{3,}|~{3,})\s*(\S+)\s*$/.exec(line);
    const language = match?.[2];
    if (match?.[1] && language && (language.startsWith('plugin:') || bare.has(language)))
      open = { marker: match[1], language, lines: [] };
  }
  return fences;
}

/** `manifest` without its app code, for a preview the person hasn't let run it. */
const withoutUi = ({ ui: _ui, ...rest }: Manifest): Manifest => rest;

/** Failed, with what was said, as a version. */
const failedVersion = (version: number, diagnostics: BuildDiagnostic[]): WorkshopVersion => ({
  version,
  diagnostics,
  plugin: null,
  hash: null,
});

const ManifestId = z.object({ id: z.string() });

/**
 * A version in the workshop's list: one built here, or one from the
 * conversation kept with the draft (#314) whose build this workshop hasn't
 * got, by its manifest's name and version (`history`), with no plugin.
 */
export type Version = WorkshopVersion & { history?: { name: string; version: string } };

/**
 * What the draft keeps of its workshop, as read on opening: `kept`, with
 * what was kept before if anything was, and the revision a save follows;
 * `old-server`, a server older than keeping; `unreadable`, kept by a later
 * app, say, and left as it is; `unread`, the read failed, so nothing is
 * kept over it; or `failed`, the draft itself couldn't be read.
 */
export type Kept =
  | { status: 'kept'; workshop: KeptWorkshop | null; revision: number }
  | { status: 'old-server' | 'unreadable' | 'unread' | 'failed' };

/** What the preview runs now, as a plugin store lists it: null for nothing. */
export type Previewed = {
  plugin: NonNullable<WorkshopVersion['plugin']>;
  /** The samples' whole space, to the manifest's access. */
  access: Record<string, { spaceId: string; folderId: null; access: 'read' | 'write' }[]>;
  settings: Record<string, Settings>;
};

/** The same problems, in the same order. */
const sameDiagnostics = (a: readonly BuildDiagnostic[], b: readonly BuildDiagnostic[]) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * Whether `draft` is a copy of another plugin: it started from a library
 * version, and its manifest names another ID, such as the one the server
 * gave a copy of someone else's plugin. The person's own plugin keeps its ID.
 */
function copyOf(draft: pluginDraftRoutes.DraftSummary, files: ReadonlyMap<string, string>) {
  const from = draft.from?.pluginId;
  const text = files.get(MANIFEST_FILE);
  if (!from || text === undefined) return null;
  try {
    const parsed = ManifestId.safeParse(JSON.parse(text));
    return parsed.success && parsed.data.id !== from ? { from, id: parsed.data.id } : null;
  } catch {
    return null;
  }
}

const encoder = new TextEncoder();
const byteSize = (text: string) => encoder.encode(text).length;

/** A random ID for the workshop, where the engine has no `crypto.randomUUID`. */
const randomId = () =>
  typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join('');

/**
 * A plugin workshop on a plugin draft (#257, ADR 0004): the draft's files,
 * read from the server when it opens and held here, each change saved
 * before it counts; builds made by the app's builder and kept for the
 * conversation; and a preview of a built version running in a plugin
 * runtime of its own, against sample pages that never reach the server.
 *
 * What the preview runs is always one version that built, chosen by
 * number: a failed build leaves it running. Stopping or unloading counts
 * a generation, so a build that finishes afterwards adds no version, and
 * a load takes the preview at once, never later. App code runs only once
 * the person allows it.
 */
export class WorkshopModel {
  /** Names this workshop in the app's queries. */
  readonly id = randomId();
  readonly draftId: string;
  readonly sharedBy: string | null;
  readonly samples: ReturnType<typeof sampleStore>;
  /** The preview's runtime, attached once the app has made it (`attach`). */
  preview!: WorkshopPreview;
  /** What the draft keeps of its workshop, once read as it opens. */
  readonly kept: Promise<Kept>;
  #keptRead: (kept: Kept) => void = () => {};
  #state: WorkshopState = {
    phase: 'starting',
    failure: null,
    draft: null,
    files: new Map(),
    binary: new Map(),
    copy: null,
    problem: null,
    opening: true,
    versions: [],
    building: false,
    running: null,
    appCode: false,
    theme: null,
    errors: [],
  };
  readonly #listeners = new Set<() => void>();
  readonly #api: ApiClient;
  readonly #words: WorkshopWords;
  readonly #errorMessage: (error: unknown) => string;
  readonly #builder: WorkshopPorts['build'];
  /** Each version that built, by number, with its files. */
  readonly #built = new Map<number, Built>();
  /** The last large upload: the account sends one at a time. */
  #uploading: Promise<unknown> = Promise.resolve();
  /** Changes to the draft's files on their way to the server. */
  readonly #changing = new Set<Promise<unknown>>();
  /** Counts stops and unloads: a build or load begun before one is dropped. */
  #generation = 0;
  /** Lists nothing for one refresh, so a version loads afresh. */
  #holding = false;
  /** Builds under way, a stopped one included until it answers. */
  #building = 0;
  /**
   * Its plugin's settings, by ID, while the workshop is open: in memory, so
   * the person's own settings for an installed version stay as they are.
   * Kept from one version to the next, as an update keeps them.
   */
  #settings: Record<string, Settings> = {};
  #unwatchSamples: () => void = () => {};
  /** The draft is read after this, a closed workshop's last changes to it. */
  readonly #after: Promise<void>;

  constructor(ports: WorkshopPorts) {
    this.draftId = ports.draftId;
    this.sharedBy = ports.sharedBy ?? null;
    this.#after = ports.after ?? Promise.resolve();
    this.#api = ports.api;
    this.#words = ports.words;
    this.#errorMessage = ports.errorMessage;
    this.#builder = ports.build;
    this.samples = sampleStore({ askTrash: ports.askTrash });
    this.kept = new Promise((resolve) => (this.#keptRead = resolve));
  }

  /**
   * Give the workshop its preview, the app's runtime over its samples,
   * then read the draft, build it and preview what built. Once, after the
   * app's own setup, as its runtime reads the workshop (`previewed`).
   */
  open(preview: WorkshopPreview) {
    this.preview = preview;
    // A sample changed: what `index` and `query` give the plugin may have.
    this.#unwatchSamples = this.samples.subscribe(() =>
      preview.indexChanged([{ spaceId: SAMPLE_SPACE, folderIds: [] }]),
    );
    void this.#start();
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  state = () => this.#state;

  protected set(change: Partial<WorkshopState>) {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /**
   * What the preview runs now, as the app's plugin store lists it: the
   * running version, without its app code unless the person allowed it,
   * with the samples' space to its manifest's access, and the settings it
   * keeps here. Null for nothing, and for one refresh while a version
   * loads afresh.
   */
  previewed(): Previewed | null {
    const running = this.#state.running?.plugin;
    if (!running || this.#holding) return null;
    const manifest = this.#state.appCode ? running.manifest : withoutUi(running.manifest);
    const access =
      manifest.access === 'none'
        ? {}
        : {
            [manifest.id]: [
              { spaceId: SAMPLE_SPACE, folderId: null, access: manifest.access } as const,
            ],
          };
    return { plugin: { ...running, manifest }, access, settings: { ...this.#settings } };
  }

  /** Keep a plugin's settings in the workshop, as trying a version leaves the person's as they are. */
  setSettings(pluginId: string, settings: Settings) {
    this.#settings = { ...this.#settings, [pluginId]: settings };
  }

  /**
   * Read the draft whole, with what it keeps of its workshop, then build it
   * and preview what built, without the assistant. A build that matches the
   * newest kept version is that version again.
   */
  async #start() {
    try {
      await this.#after;
      const params = { draftId: this.draftId };
      const { draft, files } = await this.#api.call(pluginDraftRoutes.getDraft, { params });
      // Fonts and images are read only when it has some, as a server older than them has none.
      const binary =
        draft.files > files.length
          ? (await this.#api.call(pluginDraftRoutes.getDraftBinaryFiles, { params })).files
          : [];
      const kept = await this.#readKept();
      if (this.#state.phase === 'ended') {
        this.#keptRead({ status: 'failed' });
        return;
      }
      const texts = new Map(files.map(({ path, text }) => [path, text]));
      this.set({
        phase: 'ready',
        draft,
        files: texts,
        binary: new Map(binary.map(({ path, data }) => [path, fromBase64(data)])),
        copy: copyOf(draft, texts),
      });
      if (kept.status === 'kept' && kept.workshop) this.#restore(kept.workshop);
      this.#keptRead(kept);
    } catch (error) {
      this.#keptRead({ status: 'failed' });
      if (this.#state.phase !== 'ended') {
        this.set({ phase: 'failed', failure: this.#errorMessage(error), opening: false });
      }
      return;
    }
    try {
      // Fonts and images alone have no manifest to build, as after Add file….
      if (this.#state.files.size === 0) return;
      await this.buildAndPreview(true);
    } catch (error) {
      this.set({ problem: this.#message(error) });
    } finally {
      this.set({ opening: false });
    }
  }

  #message(error: unknown) {
    return error instanceof Error ? error.message : this.#words.said('failed');
  }

  /** What the draft keeps of its workshop. Never throws. */
  async #readKept(): Promise<Kept> {
    try {
      const { workshop, revision } = await this.#api.call(pluginDraftRoutes.getDraftWorkshop, {
        params: { draftId: this.draftId },
      });
      if (workshop === null) return { status: 'kept', workshop: null, revision };
      const kept = KeptWorkshop.safeParse(workshop);
      return kept.success
        ? { status: 'kept', workshop: kept.data, revision }
        : { status: 'unreadable' };
    } catch (error) {
      // The draft was just read, so only a server without the route answers 404.
      if (error instanceof ApiError && error.status === 404) return { status: 'old-server' };
      // Its files open as ever; nothing is kept over what couldn't be read.
      return { status: 'unread' };
    }
  }

  /** Start from what was kept: its versions as history, and its samples. */
  #restore({ versions, samples, made }: KeptWorkshop) {
    this.samples.restore(samples, made);
    this.set({
      versions: versions.map(({ version, diagnostics, hash, plugin }) =>
        plugin
          ? { version, diagnostics, plugin: null, hash, history: plugin }
          : failedVersion(version, diagnostics),
      ),
    });
  }

  /** The versions as the draft keeps them: their builds stay here. */
  keptVersions() {
    return this.#state.versions.map(({ version, diagnostics, hash, plugin, history }) => ({
      version,
      // In one order, so the same build keeps the same text.
      diagnostics: diagnostics.map(({ severity, file, line, column, message }) => ({
        severity,
        file,
        line,
        column,
        message,
      })),
      hash,
      plugin: plugin
        ? { name: plugin.manifest.name, version: plugin.manifest.version }
        : (history ?? null),
    }));
  }

  /**
   * Build the draft's files into the next version, and preview it if it
   * built. `again`, as the workshop opens: a build like the newest version
   * is that version, not another.
   */
  async buildAndPreview(again = false) {
    const version = await this.#build(undefined, again);
    if (version?.plugin) await this.load(version.version);
  }

  #open() {
    if (this.#state.phase !== 'ready') throw new Error(this.#words.english('notOpen'));
  }

  /** An uncaught error from the running version's code, for the report. */
  reportError(message: string) {
    this.set({ errors: [...this.#state.errors, message].slice(-MAX_ERRORS) });
  }

  /** The draft's files, with their sizes in bytes, by path; fonts and images marked `binary`. */
  files = (): WorkshopFile[] => {
    this.#open();
    return [
      ...[...this.#state.files].map(([path, text]) => ({ path, size: byteSize(text) })),
      ...[...this.#state.binary].map(([path, data]) => ({
        path,
        size: data.length,
        binary: true as const,
      })),
    ].sort((a, b) => a.path.localeCompare(b.path));
  };

  read = (path: string) => {
    this.#open();
    if (this.#state.binary.has(path)) {
      throw new Error(`${path} is a font or image, so it can’t be read as text.`);
    }
    const text = this.#state.files.get(path);
    if (text === undefined) throw new Error(`There’s no ${path} in the draft.`);
    return text;
  };

  /** Refuse a file of `size` bytes at `path` that the draft's limits don't leave room for. */
  #room(path: string, size: number, inEnglish = true) {
    const say = (key: 'tooManyFiles' | 'tooLarge', values?: Record<string, number>) =>
      inEnglish ? this.#words.english(key, values) : this.#words.said(key, values);
    const others = [
      ...[...this.#state.files].flatMap(([other, text]) =>
        other === path ? [] : [byteSize(text)],
      ),
      ...[...this.#state.binary].flatMap(([other, data]) => (other === path ? [] : [data.length])),
    ];
    if (others.length + 1 > MAX_DRAFT_FILES) {
      throw new Error(say('tooManyFiles', { count: MAX_DRAFT_FILES }));
    }
    if (others.reduce((total, other) => total + other, size) > MAX_DRAFT_BYTES) {
      throw new Error(say('tooLarge'));
    }
  }

  /**
   * Save a file to the draft on the server; the copy here changes only once
   * the server has it. The draft's limits are checked here first, to say
   * which one a file breaks; the server checks them again.
   */
  async write(path: string, text: string) {
    this.#open();
    const problem = draftPathProblem(path);
    if (problem) throw new Error(problem);
    if (isBinaryDraftPath(path)) {
      throw new Error(
        `${path} is a font or image: only the person adds one, with Add file… in the workshop.`,
      );
    }
    if (text.includes('\0')) throw new Error('A draft file can’t hold a NUL character.');
    const size = byteSize(text);
    if (size > MAX_DRAFT_FILE_BYTES) throw new Error('A draft file holds 256 KB at most.');
    this.#room(path, size);
    await this.#change(
      () =>
        this.#api.call(pluginDraftRoutes.changeDraft, {
          params: this.#params,
          body: { put: [{ path, text }] },
        }),
      (files) => files.set(path, text),
    );
  }

  /**
   * Add a font or image under `public/`, or replace one, as the person
   * chose it. Its own upload, after any this workshop is sending.
   */
  async addBinary(path: string, data: Uint8Array) {
    this.#open();
    if (draftPathProblem(path))
      throw new Error(
        this.#words.said('badPath', {
          path,
          kinds: DRAFT_FILE_KINDS.join(', '),
          binary: DRAFT_BINARY_KINDS.join(', '),
          folder: 'public/<name>',
        }),
      );
    if (!isBinaryDraftPath(path)) throw new Error(this.#words.said('notBinary', { path }));
    if (data.length > MAX_DRAFT_BINARY_FILE_BYTES) {
      throw new Error(this.#words.said('binaryTooLarge', { path }));
    }
    this.#room(path, data.length, false);
    await this.#change(
      () =>
        this.oneLargeUpload(() =>
          this.#api.call(pluginDraftRoutes.putDraftBinaryFile, {
            params: this.#params,
            body: { path, data: toBase64(data) },
          }),
        ),
      (_files, binary) => binary.set(path, data),
    );
  }

  /** Remove a file, text or binary. */
  async remove(path: string) {
    this.#open();
    const problem = draftPathProblem(path);
    if (problem) throw new Error(problem);
    await this.#change(
      () =>
        this.#api.call(pluginDraftRoutes.changeDraft, {
          params: this.#params,
          body: { remove: [path] },
        }),
      (files, binary) => {
        files.delete(path);
        binary.delete(path);
      },
    );
  }

  get #params() {
    return { draftId: this.draftId };
  }

  /** Send a change, then make it here too, once the server has it. */
  async #change(
    send: () => Promise<{ draft: pluginDraftRoutes.DraftSummary }>,
    apply: (files: Map<string, string>, binary: Map<string, Uint8Array>) => void,
  ) {
    const sending = send();
    this.#changing.add(sending);
    const { draft } = await sending.finally(() => this.#changing.delete(sending));
    if (this.#state.phase === 'ended') return;
    // From the files as they are now: another change may have landed meanwhile.
    const files = new Map(this.#state.files);
    const binary = new Map(this.#state.binary);
    apply(files, binary);
    // A copy's note names the ID it has now, such as one chosen after Publish found its first taken.
    const { copy } = this.#state;
    this.set({ draft, files, binary, copy: copy && (copyOf(draft, files) ?? copy) });
  }

  /** Settled once no change to the draft's files is on its way, whether or not they landed. */
  async changesSettled() {
    while (this.#changing.size > 0) await Promise.allSettled(this.#changing);
  }

  /** Build the draft's files into the next version. Null if stopped or unloaded meanwhile. */
  build(signal?: AbortSignal): Promise<Version | null> {
    return this.#build(signal, false);
  }

  async #build(signal: AbortSignal | undefined, again: boolean): Promise<Version | null> {
    this.#open();
    const generation = this.#generation;
    this.#building += 1;
    this.set({ building: true });
    try {
      const result = await this.#builder(this.#state.files, this.#state.binary).catch(
        (problem: unknown): BuildResult => ({
          diagnostics: [
            {
              severity: 'error',
              file: null,
              line: null,
              column: null,
              message: this.#message(problem),
            },
          ],
          built: null,
        }),
      );
      if (generation !== this.#generation || signal?.aborted || this.#state.phase !== 'ready') {
        return null;
      }
      const { versions } = this.#state;
      const { built } = result;
      // The same build as the newest, kept from before: the same version, now with its build.
      const last = versions.at(-1);
      const same =
        again &&
        last !== undefined &&
        (built
          ? last.hash === built.hash
          : last.hash === null && sameDiagnostics(last.diagnostics, result.diagnostics));
      const number = same ? last.version : (last?.version ?? 0) + 1;
      const version: Version = built
        ? {
            version: number,
            diagnostics: result.diagnostics,
            plugin: installedPlugin({
              manifest: built.manifest,
              key: draftKey(built.hash),
              development: null,
              library: false,
              enabled: true,
            }),
            hash: built.hash,
          }
        : failedVersion(number, result.diagnostics);
      if (built) this.#built.set(number, built);
      this.set({ versions: [...(same ? versions.slice(0, -1) : versions), version] });
      return version;
    } finally {
      this.#building -= 1;
      this.set({ building: this.#building > 0 });
    }
  }

  /**
   * A version that built, as its folder's files and its hash: what the
   * preview and an export use, and what Publish uploads.
   */
  versionFiles(version: number): { files: PluginUploadFile[]; hash: string } {
    const built = this.#built.get(version);
    if (!built) throw new Error(this.#words.english('notBuilt', { version }));
    return {
      files: [...built.bytes].map(([path, data]) => ({ path, data })),
      hash: built.hash,
    };
  }

  /**
   * Send one large upload (a preview's build, a version to publish) after
   * any this workshop is sending: the server takes one at a time from an account.
   */
  oneLargeUpload<T>(send: () => Promise<T>): Promise<T> {
    const sent = this.#uploading.then(send);
    this.#uploading = sent.catch(() => {});
    return sent;
  }

  /** The error for a preview's copy that isn't the build made here. */
  protected mismatch() {
    return new Error(this.#words.english('mismatch'));
  }

  /**
   * Make a build loadable by the preview under `draft-<hash>`, before it
   * runs: the web's browser sends it to the server, its desktop app hands
   * it to main. Nothing by default, where the preview is handed its files,
   * as on the phone.
   */
  protected async serveBuild(_files: PluginUploadFile[], _hash: string): Promise<void> {}

  /** Make version `version`'s files loadable by the preview. */
  async #serve(version: number) {
    const { files, hash } = this.versionFiles(version);
    await this.serveBuild(files, hash);
  }

  /**
   * Serve the version the preview runs, before it fetches more of its files
   * (app code once allowed, a theme): a stopped load may have replaced it.
   */
  protected async serveRunning() {
    // Again if a load took the preview meanwhile: its upload went first.
    let served: Version | null = null;
    try {
      while (this.#state.running && this.#state.running !== served) {
        served = this.#state.running;
        await this.#serve(served.version);
      }
    } catch (error) {
      this.set({ problem: this.#message(error) });
    }
  }

  /** Run version `version` in the preview, in place of what runs now. */
  async load(version: number, signal?: AbortSignal) {
    const record = this.#state.versions.find((built) => built.version === version);
    if (record?.history) {
      throw new Error(this.#words.english('fromBefore', { version }));
    }
    if (!record?.plugin) throw new Error(this.#words.english('notPreviewable', { version }));
    if (signal?.aborted || this.#state.phase !== 'ready') return;
    const generation = this.#generation;
    await this.#serve(version);
    if (generation !== this.#generation || signal?.aborted || this.#state.phase !== 'ready') {
      return;
    }
    this.set({ running: record, errors: [], problem: null });
    await this.preview.refresh();
    this.themeShown();
    // What it registers as it starts, for the report that follows. App code
    // that never finishes starting doesn't hold this up past a script's budget.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.preview.started(record.plugin.manifest.id),
      new Promise((resolve) => (timer = setTimeout(resolve, START_BUDGET_MS))),
    ]);
    clearTimeout(timer);
  }

  /**
   * Let this workshop's app code run in the preview, or stop it: it runs
   * inside WikiStow with the app's own trust, as an installed App plugin's.
   */
  async allowAppCode(allow: boolean) {
    if (allow) await this.serveRunning();
    this.set({ appCode: allow });
    this.#holding = true;
    await this.preview.refresh();
    this.#holding = false;
    await this.preview.refresh();
  }

  /** Show one of the running version's themes across the app, or none. */
  async showTheme(themeId: string | null) {
    if (themeId !== null) await this.serveRunning();
    this.set({ theme: themeId });
    this.themeShown();
  }

  /**
   * The theme to show changed, or what runs did: an app that shows a
   * theme across itself puts it in place, or takes its own away.
   */
  protected themeShown() {}

  /**
   * Stop what is under way: a build running now makes no version, and
   * nothing begun before this replaces the preview.
   */
  stop() {
    this.#generation += 1;
  }

  /** Stop, and run nothing in the preview. */
  async unload() {
    this.stop();
    this.set({ running: null, theme: null, errors: [] });
    this.themeShown();
    await this.preview.refresh();
  }

  /**
   * End the workshop: the preview stops, and the versions built go with the
   * conversation. The draft stays on the server.
   */
  end() {
    if (this.#state.phase === 'ended') return;
    this.stop();
    this.set({ phase: 'ended', running: null, theme: null });
    this.themeShown();
    this.preview.stop();
    this.#unwatchSamples();
  }

  /**
   * The person typed in the preview's editor, drawn for the sample's
   * `outside` count: the sample changes, and the plugin is told, as of a save.
   */
  typed(pageId: string, markdown: string, outside: number) {
    const revision = this.samples.typed(pageId, markdown, outside);
    if (revision === null) return;
    this.preview.deliver({
      event: 'draft.saved',
      payload: { page: { spaceId: SAMPLE_SPACE, pageId }, revision },
    });
  }

  /** Run one of the running version's commands on a sample page, in the preview's editor. */
  async runCommand(commandId: string, pageId: string) {
    const sample = this.samples.get().find((page) => page.pageId === pageId);
    const id = this.#state.running?.plugin?.manifest.id;
    if (!sample || !id)
      throw new Error(
        sample ? 'Nothing is running in the preview.' : `There’s no sample page ${pageId}.`,
      );
    await this.preview.runCommand(id, commandId, {
      page: { spaceId: SAMPLE_SPACE, pageId },
      version: 'draft',
      revision: String(sample.outside),
      draft: null,
    });
  }

  /**
   * What the preview shows, as data: the version running and the last
   * build, what the plugin registered, its problems and errors, and each
   * sample page with its blocks' fields and calculated outputs.
   */
  async report() {
    const { versions, running, appCode, theme, errors } = this.#state;
    const snapshot = this.preview.get();
    const manifest = running?.plugin?.manifest;
    const status = snapshot.plugins.find((entry) => entry.plugin.manifest.id === manifest?.id);
    const latest = versions.at(-1);
    const samples = [];
    for (const sample of this.samples.flushed()) {
      const page = { spaceId: SAMPLE_SPACE, pageId: sample.pageId };
      const blocks = [];
      // Fields bound to a property show the sample's value, as its previews do.
      const properties = pageBlockProperties(sample.markdown);
      const bare = new Set(Object.keys(manifest?.fences ?? {}));
      for (const { language, source } of pluginFences(sample.markdown, bare)) {
        const results = await this.preview.blockResults(language, page, source, properties);
        blocks.push(
          results
            ? { block: language, fields: results.fields, outputs: results.outputs }
            : {
                block: language,
                drawn: snapshot.blocks.has(language)
                  ? 'by its view'
                  : 'not by any running plugin: shown as text',
              },
        );
      }
      samples.push({
        pageId: sample.pageId,
        title: sample.title,
        ...(sample.copyOf ? { copyOf: sample.copyOf } : {}),
        markdown:
          sample.markdown.length > MAX_SAMPLE_TEXT
            ? `${sample.markdown.slice(0, MAX_SAMPLE_TEXT)}\n[… cut: ${sample.markdown.length} characters in all]`
            : sample.markdown,
        blocks,
      });
    }
    return {
      running: running?.plugin
        ? {
            version: running.version,
            name: running.plugin.manifest.name,
            level: running.plugin.level,
            appCode: manifest?.ui
              ? appCode
                ? 'running'
                : 'not running: waiting for the person to allow it'
              : 'none',
            warnings: running.diagnostics,
          }
        : null,
      latestBuild:
        latest && latest !== running
          ? {
              version: latest.version,
              built: latest.plugin !== null || latest.history !== undefined,
              ...(latest.history ? { previewable: false } : {}),
              diagnostics: latest.diagnostics,
            }
          : null,
      problem: status?.problem ?? null,
      errors,
      registered: {
        commands: snapshot.commands.map(({ id, title }) => ({ id, title })),
        blocks: [...snapshot.blocks.keys()],
        inline: [...snapshot.inline.keys()],
        regions: Object.fromEntries(
          Object.entries(snapshot.regions).flatMap(([region, list]) =>
            list.length > 0 ? [[region, list.map(({ id }) => id)]] : [],
          ),
        ),
        themes: manifest?.themes.map(({ id, name, base }) => ({ id, name, base })) ?? [],
      },
      themeShown: theme,
      samples,
    };
  }
}

/** The server answered other files than those uploaded: nothing is installed. */
export class OtherFiles extends Error {}

/**
 * Who sees a plugin, as its upload's confirmation showed it: `chosen` once
 * the person picked it there, otherwise as the app had it.
 */
export type ShownVisibility = { visibility: pluginRoutes.PluginVisibility; chosen: boolean };

/** Who sees the plugin isn't what the app showed, but `visibility`: nothing was uploaded. */
export class OtherVisibility extends Error {
  readonly visibility: pluginRoutes.PluginVisibility;

  constructor(visibility: pluginRoutes.PluginVisibility) {
    super(`The plugin is ${visibility}`);
    this.name = 'OtherVisibility';
    this.visibility = visibility;
  }
}

/**
 * The `visibility` an upload of `pluginId` sends for what was shown. The
 * server is asked now, as what the app showed may be out of date (#1444).
 * What the person chose is always sent. What they left as shown must be
 * what the server has, and Shared is then left to it, so no plugin is
 * listed to everyone without someone choosing that. A server from before
 * ADR 0004 has no such list (404), knows only Shared and refuses the field.
 */
async function visibilityToSend(
  api: ApiClient,
  pluginId: string,
  { visibility, chosen }: ShownVisibility,
) {
  const unlessShared = visibility === 'shared' ? undefined : visibility;
  let onlyMe: readonly string[];
  try {
    onlyMe = (await api.call(pluginRoutes.privatePlugins)).ids;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return unlessShared;
    throw error;
  }
  if (chosen) return visibility;
  const now = onlyMe.includes(pluginId) ? 'private' : 'shared';
  if (now !== visibility) throw new OtherVisibility(now);
  return unlessShared;
}

/**
 * Upload a built plugin to the library as a version of its ID (ADR 0004),
 * seen by whom the person was `shown` (`visibilityToSend`), as Publish and
 * a folder's upload send it. Refused with `OtherVisibility`, before
 * anything is sent, if that isn't so and they didn't choose it, and with
 * `OtherFiles` unless the server answers `hash`, the hash the person was
 * shown, so nothing else is approved.
 */
export async function uploadVersion(
  api: ApiClient,
  { pluginId, files, hash }: { pluginId: string; files: readonly PluginUploadFile[]; hash: string },
  shown: ShownVisibility,
) {
  const visibility = await visibilityToSend(api, pluginId, shown);
  const { version } = await api.call(pluginRoutes.uploadPlugin, {
    body: {
      files: files.map(({ path, data }) => ({ path, data: toBase64(data) })),
      ...(visibility && { visibility }),
    },
  });
  if (version.hash !== hash) throw new OtherFiles(`The server answered ${version.hash}`);
  return version;
}
