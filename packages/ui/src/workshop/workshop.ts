import type { PluginUploadFile } from '@wikistow/contracts';
import { pluginDraftRoutes } from '@wikistow/contracts';
import { toBase64 } from '@wikistow/client';
import { SAMPLE_SPACE, WorkshopModel, type WorkshopWords } from '@wikistow/client/workshop';
import { api } from '../api';
import { errorMessage } from '../errors';
import { desktop } from '../desktop';
import { vaultSession } from '../plugins/app-plugins';
import { createLocation } from '../plugins/location';
import { createMarkdownDrawings } from '../plugins/markdown-drawings';
import { createRuntime, type PluginRuntime } from '../plugins/runtime';
import type { PluginStore } from '../plugins/store';
import { tabSafeMode } from '../plugins/safe-mode';
import { pluginTrashPrompts } from '../plugins/trash-prompts';
import { pluginTheme } from '../theme/plugin-theme';
import { buildDraft, Bundler } from './builder';
import { i18n } from '../i18n';

export {
  pluginFences,
  type Kept,
  type Version,
  type WorkshopState,
} from '@wikistow/client/workshop';

/** What the workshop says to the person, in the language shown. */
const said = i18n.getFixedT(null, 'plugins', 'workshopModel');
/**
 * What it says where the assistant's tools may be the ones asking (reading,
 * writing, building, previewing): English, whatever the person's language.
 */
const english = i18n.getFixedT('en', 'plugins', 'workshopModel');

const words: WorkshopWords = {
  said: (key, values = {}) => said(key, values),
  english: (key, values = {}) => english(key, values),
};

/**
 * What to say when a server refuses a draft's fonts and images: one from
 * before them (#313), or from before `.ttf`, `.otf` and `.jpeg` (#363).
 */
export const oldServer = () => said('oldServer');

/**
 * A plugin workshop on a plugin draft (#257, ADR 0004), in the web app: the
 * client's workshop (`WorkshopModel`), built in the page's build worker and
 * previewed in a plugin runtime of its own, against sample pages that never
 * reach the server. Its themes can be shown across the app, its regions,
 * blocks and commands only in the preview. The browser previews a build
 * from the draft's build on the server, the desktop from what main is
 * handed, both under `draft-<hash>`.
 */
export class Workshop extends WorkshopModel {
  /**
   * Where the person is in the preview, as its plugin sees it: the sample
   * page shown, which the preview reports, and navigating, which opens
   * a sample page or one of the plugin's own pages there and nothing else.
   */
  readonly location = createLocation();
  /** What its plugin draws with the app's reader, which the preview draws (`RenderedMarkdown`). */
  readonly markdown = createMarkdownDrawings();
  declare readonly preview: PluginRuntime;
  readonly #bundler: Bundler;
  /** Builds whose files the preview can load now, by hash. */
  readonly #served = new Set<string>();
  /** The stylesheet of the theme this workshop shows across the app, while it does. */
  #theming: string | null = null;
  readonly #unwatchTheme: () => void;

  constructor(
    draftId: string,
    after: Promise<void> = Promise.resolve(),
    sharedBy: string | null = null,
  ) {
    const bundler = new Bundler();
    super({
      draftId,
      after,
      sharedBy,
      api,
      words,
      errorMessage,
      build: (texts, binary) => buildDraft(texts, binary, bundler),
      askTrash: (request, signal) => pluginTrashPrompts.ask(request, signal),
    });
    this.#bundler = bundler;
    // The workshop's versions: approving one runs it in the preview, in place of what runs.
    const versions: PluginStore<number> = {
      list: async () => {
        const safeMode = desktop ? (await desktop.plugins()).safeMode : tabSafeMode.on();
        const previewed = this.previewed();
        return {
          safeMode,
          plugins: previewed ? [previewed.plugin] : [],
          access: previewed?.access ?? {},
          settings: previewed?.settings ?? {},
          offHere: [],
          unavailable: {},
        };
      },
      approve: (version) => this.load(version),
      enable: async (_plugin, on) => {
        if (!on) await this.unload();
      },
      // The samples are open to the manifest's access; there is none to choose.
      setAccess: async () => {},
      // The preview draws whatever the version replaces: there is no Settings to choose in.
      setOwnParts: async () => {},
      // The preview is no device's: its version runs while it is shown.
      setOffHere: async () => {},
      // Kept here only, so trying a version leaves the person's settings as they are.
      setSettings: async ({ id }, settings) => this.setSettings(id, settings),
      remove: () => this.unload(),
    };
    const preview = createRuntime(versions, {
      session: vaultSession,
      // Its problems are the assistant's to read, through its report.
      english: true,
      pages: (caller) => this.samples.pages(caller),
      handle: (caller, shown) => this.samples.handle(caller, shown),
      // Nothing it changes is shown outside the preview.
      changed: () => {},
      location: this.location,
      renderMarkdown: this.markdown.draw,
      // Its one space, the samples', open to the manifest's access.
      spaces: async (caller) =>
        caller.access === 'none'
          ? []
          : [{ spaceId: SAMPLE_SPACE, name: 'Sample pages', icon: null }],
    });
    preview.start();
    // Settings' picker shares the preview: one it shows, or stops, ends this one.
    this.#unwatchTheme = pluginTheme.subscribe(() => {
      if (this.#theming && pluginTheme.get().preview?.href !== this.#theming) {
        this.#theming = null;
        this.set({ theme: null });
      }
    });
    window.addEventListener('error', this.#caught);
    window.addEventListener('unhandledrejection', this.#rejected);
    this.open(preview);
  }

  // Errors thrown by the running version's code, which its files' address names.
  readonly #caught = (event: ErrorEvent) => {
    if (this.#ours(event.filename))
      this.reportError(`${event.message} (${event.filename}:${event.lineno})`);
  };

  readonly #rejected = (event: PromiseRejectionEvent) => {
    const { reason } = event;
    if (reason instanceof Error && this.#ours(reason.stack)) this.reportError(reason.message);
  };

  #ours(where: string | undefined) {
    const key = this.state().running?.plugin?.key;
    return key !== undefined && where?.includes(`/${key}/`) === true;
  }

  /**
   * Make a build's files loadable under `draft-<hash>`: on the desktop main
   * serves what it is handed; in the browser it becomes the draft's one
   * build on the server, served from the library's file route. Either way
   * the answer must be the hash built here. In the browser the check runs
   * in its turn among the uploads, so it sees what the server holds by then.
   */
  protected override async serveBuild(files: PluginUploadFile[], hash: string) {
    if (desktop) {
      if (this.#served.has(hash)) return;
      if ((await desktop.workshopPreview(files)) !== hash) throw this.mismatch();
      // Main keeps every build it was handed.
      this.#served.add(hash);
      return;
    }
    await this.oneLargeUpload(async () => {
      if (this.#served.has(hash)) return;
      const answer = await api.call(pluginDraftRoutes.putDraftBuild, {
        params: { draftId: this.draftId },
        body: { files: files.map(({ path, data }) => ({ path, data: toBase64(data) })) },
      });
      if (answer.hash !== hash) throw this.mismatch();
      // The server keeps one build a draft.
      this.#served.clear();
      this.#served.add(hash);
    });
  }

  /** The running version's theme across the app, or none: only its own is taken away. */
  protected override themeShown() {
    const { running, theme: shown } = this.state();
    const plugin = running?.plugin;
    const theme = plugin?.manifest.themes.find(({ id }) => id === shown);
    if (plugin && theme) {
      const href = `/plugins/${plugin.manifest.id}/${plugin.key}/${theme.stylesheet}`;
      this.#theming = href;
      pluginTheme.preview({ base: theme.base, href }, 'workshop');
      return;
    }
    if (shown !== null) this.set({ theme: null });
    // Only its own: a preview Settings shows now isn't this workshop's to stop.
    const ours = this.#theming !== null && pluginTheme.get().preview?.href === this.#theming;
    this.#theming = null;
    if (ours) pluginTheme.preview(null);
  }

  override end() {
    if (this.state().phase === 'ended') return;
    super.end();
    this.#bundler.stop();
    this.#unwatchTheme();
    window.removeEventListener('error', this.#caught);
    window.removeEventListener('unhandledrejection', this.#rejected);
  }

  /** On the desktop, export a version that built into a folder the person picks. The folder, or null. */
  export(version: number) {
    if (!desktop) throw new Error(said('exportDesktop'));
    const { files, hash } = this.versionFiles(version);
    return desktop.workshopExport(files, hash);
  }
}
