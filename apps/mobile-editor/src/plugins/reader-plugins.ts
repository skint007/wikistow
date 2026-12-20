// The phone reader's plugins (#1270): the page's runtime (`phone-runtime.ts`),
// which the app gives the reader's WebView only for a page that may show a
// plugin's block or span, beside the reader's own script, as the web's
// reader draws them (`ReaderBlock`, `ReaderSpan`). Each block's view goes
// into a shadow root of its own beside the code it claims, which shows
// again if no running plugin draws it; the app's styles, which a script's
// form uses, stay in that root and never touch the page. Nothing can be set
// while reading here: a block's text can't change, and setting the page's
// properties while reading is #1251's.
//
// The page's plugins' commands go to the app, which lists them in the
// page's "…" menu, and each runs here on the page as read, when the app asks.
//
// From the app (`injectJavaScript`):
//   wikistowPlugins({ set, page, version, revision, language, properties, blocks, spans, showing, ahead, panel })
//   wikistowPluginAnswer({ id, value } | { id, error })
//   wikistowRunCommand({ id, pluginId, commandId, shown: { version, revision }, page? })
//   wikistowPreviewRuntime({ set, language }), in the workshop's runtime
//   document (#1439): its plugins run with no page drawn, and its commands
//   run on the sample page each names (`page`), with a handle that edits it
//   in the draft version, as the web's preview's editor does.
//   wikistowPreviewShown(page | null), there: the sample the preview shows,
//   where `host.app.location` says the person is, as the web's preview has it.
//   wikistowPluginView({ set, language, pluginId, viewId }), in a plugin
//   page's own document (`viewDocument`): its `app.view` drawn there.
//   wikistowPluginReplace({ set, language, region, draw, swap }), in a document of
//   its own too: the replacing plugin's view drawn there with what the app
//   decided it may be given (`draw`), or nothing (`draw: null`).
//   wikistowRestyle(): the page's palette or theme changed in place.
//   wikistowPlaceState({ showing, ahead, panel }): the version the app shows,
//   whether it is ahead of the server, and the panel open over it
//   (`reader-places.tsx`), as they change.
// To the app (`ReactNativeWebView`): { type: 'plugin', id, pluginId, version, call, args },
// { type: 'commands', commands }, { type: 'commandDone', id, error? },
// { type: 'panels', panels }, { type: 'panelShown', open }, { type: 'panelClosed' },
// { type: 'viewShown', title }, { type: 'viewMissing' }, { type: 'viewGone' }, { type: 'openPage', page },
// { type: 'replacer', pluginId }, { type: 'replaceReady', gen } (drawn, hidden, for the app to check),
// { type: 'replaceShown', gen } (the number drawn in view, or null),
// { type: 'problems', problems } (each running plugin's, with its build's key, as the
// web's status has it), { type: 'set', keys } and { type: 'started', keys } (the
// workshop's runtime: the builds it was given are in place, then have
// finished starting, or failed to),
// each with the read the document was made from (`read`), as the reader's
// script says it: only the page's own script knows it, never a frame.
import styles from './reader-plugins.css?inline';
import { blockProperties } from '@wikistow/client/plugin-host';
import { drawBlock, type BlockDrawing } from '@/plugins/block-drawing';
import type { PluginBlock } from '@/plugins/runtime';
import { i18n, showLanguage } from '@/i18n/i18n';
import type { ShownLanguage } from '@/i18n/languages';
import type { PropertyData } from '@wikistow/client';
import { blockLanguage, claimedInline, PluginError } from '@wikistow/plugin-sdk';
import {
  createPhoneRuntime,
  replaceChannel,
  type CallFrom,
  type PluginSet,
  type ReplaceChannel,
} from './phone-runtime';
import { readerPlaces, type PlaceState } from './reader-places';
import { markTheme, remark, splitPalettes, unmarkTheme } from './shadow-tokens';

type Reader = {
  ReactNativeWebView?: { postMessage(text: string): void };
  wikistowPlugins?: (given: Given) => void;
  wikistowPluginAnswer?: (answer: Answer) => void;
  wikistowPluginView?: (given: ViewGiven) => void;
  wikistowPluginReplace?: (given: ReplaceGiven) => void;
  wikistowPlaceState?: (state: PlaceState) => void;
  wikistowRestyle?: () => void;
  wikistowRunCommand?: (asked: {
    id: number;
    pluginId: string;
    commandId: string;
    /** The version the app shows now, which the command's handle reads. */
    shown: { version: 'draft' | 'published'; revision: string };
    /** The page it runs on, in the workshop's runtime: the page given, otherwise. */
    page?: { spaceId: string; pageId: string };
    /** The build it is for, in the workshop's runtime: refused unless that one runs here. */
    key?: string;
  }) => void;
  wikistowPreviewRuntime?: (given: { set: PluginSet | null; language: string }) => void;
  /** The sample the workshop's preview shows, where its plugin sees the person; null for none. */
  wikistowPreviewShown?: (page: { spaceId: string; pageId: string } | null) => void;
};

/** What the app gives the reader's plugins. */
type Given = {
  set: PluginSet | null;
  page: { spaceId: string; pageId: string };
  version: 'draft' | 'published';
  revision: string;
  language: string;
  /** The page's properties as shown (`PageProperties`). */
  properties: PropertyData[] | null;
  /** Each code block that has a language, by its element's ID, which a plugin may claim. */
  blocks: { id: string; language: string; source: string }[];
  /** Each span a plugin claims (`plugin:<id>/<type> …`), by its element's ID. */
  spans: { id: string; code: string }[];
} & PlaceState;

/**
 * What the app gives a replaced region's document: the plugins, the region,
 * and what to draw there, which the app decided alone: the plugin whose
 * view may draw, what it is given, checked against its page access, and
 * the app's number for that; or nothing.
 */
type ReplaceGiven = {
  set: PluginSet | null;
  language: string;
  region: 'search.results';
  /**
   * `binding`: the plugin's version and page access the app checked it
   * against (`bindingOf`), drawn only with those plugins in place.
   */
  draw: { pluginId: string; binding: string; props: unknown; gen: number } | null;
  /**
   * The number whose drawing, drawn hidden and ready (`replaceReady`), the
   * app checked and lets take the place of the one in view (#1467).
   */
  swap?: number | null;
};

/** The plugin's version and page access, as the app checked them for a draw (`bindingOf` there). */
const bindingOf = (set: PluginSet | null, pluginId: string) => {
  const entry = set?.plugins.find(({ plugin }) => plugin.manifest.id === pluginId);
  return entry ? JSON.stringify([entry.plugin.key, entry.access]) : null;
};

/** What of a set its plugins start again for, as `phone.set` takes it: unchanged, nothing to set again. */
const setKey = (set: PluginSet | null) =>
  set === null
    ? 'null'
    : JSON.stringify([
        set.runtime.length,
        set.plugins.map(({ plugin, access, settings, restart }) => [
          plugin.manifest.id,
          plugin.key,
          plugin.enabled,
          plugin.ownParts,
          access,
          settings,
          restart ?? 0,
        ]),
      ]);

/** What the app gives a plugin page's document: the plugins, and which view to draw. */
type ViewGiven = { set: PluginSet | null; language: string; pluginId: string; viewId: string };

type Answer =
  | { id: number; value: unknown }
  | { id: number; error: { code: string; message: string } };

const reader = window as unknown as Reader;

// The app's palettes go on the document, under the palette the app shows
// (`html[data-theme]`), after the reader's own tokens and before a plugin
// theme's stylesheet, as the web's page has them; each view's shadow root
// takes the rest of the app's styles, and inherits the palette (#1402).
const { rest: css, palettes } = splitPalettes(styles);
{
  const palette = document.createElement('style');
  palette.id = 'wikistow-palettes';
  palette.textContent = palettes;
  const theme = document.getElementById('wikistow-theme');
  if (theme) theme.before(palette);
  else document.head.append(palette);
}
const read = document.querySelector('meta[name="wikistow-read"]')?.getAttribute('content') ?? '';

const waiting = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();
let asked = 0;

function askApp(from: CallFrom, call: string, args: unknown[]): Promise<unknown> {
  const id = (asked += 1);
  const pluginId = from?.id ?? '';
  const version = from?.version ?? '';
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    try {
      reader.ReactNativeWebView?.postMessage(
        JSON.stringify({ type: 'plugin', id, pluginId, version, call, args, read }),
      );
    } catch {
      waiting.delete(id);
      reject(new PluginError('invalid', 'Invalid arguments or ID'));
    }
  });
}

// The page's own links, once it runs plugins, go to the app as messages with
// the read, which a frame can't send: Android hands a frame's own
// navigations to the app as the page's (`follow` in `PagesTab.tsx`). A link
// to a place in the page goes there itself.
document.addEventListener(
  'click',
  (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const href = link?.getAttribute('href');
    if (!href || href.startsWith('#')) return;
    event.preventDefault();
    reader.ReactNativeWebView?.postMessage(JSON.stringify({ type: 'link', href, read }));
  },
  true,
);

reader.wikistowPluginAnswer = (answer) => {
  const call = waiting.get(answer.id);
  if (!call) return;
  waiting.delete(answer.id);
  if ('error' in answer)
    call.reject(new PluginError(answer.error.code as never, answer.error.message));
  else call.resolve(answer.value);
};

const unloaded = () => new PluginError('unloaded', 'The plugin was turned off');

/** This is the workshop's runtime document, whose commands' handles edit the sample in its draft. */
let previewRuntime = false;

const phone = createPhoneRuntime({
  call: askApp,
  language: () => i18n.language,
  // The page as read: its version shown, never changed through the handle.
  handle: (caller, shown) => {
    /** The revision it last read or saved, which its next edit is on top of. */
    let lastRead: string | null = null;
    const revisionOf = (version: unknown) => {
      const revision = (version as { revision?: unknown } | null)?.revision;
      if (typeof revision === 'string') lastRead = revision;
    };
    return {
      page: { ...shown.page },
      read: async () => {
        if (!caller.live()) throw unloaded();
        // The version the handle was made for, as the web's handle keeps it,
        // whatever the page shows by the time it reads.
        const version = await askApp(caller, 'handle.read', [
          shown.page,
          { version: shown.version, revision: shown.revision },
        ]);
        if (!caller.live()) throw unloaded();
        revisionOf(version);
        return version as never;
      },
      // A sample's draft, in the workshop's runtime, as the web's preview's
      // editor changes it; a page as read here changes not at all.
      edit:
        previewRuntime && shown.version === 'draft'
          ? async (change) => {
              if (!caller.live()) throw unloaded();
              const saved = await askApp(caller, 'handle.edit', [shown.page, lastRead, change]);
              if (!caller.live()) throw unloaded();
              revisionOf(saved);
              return saved as never;
            }
          : null,
      editor: null,
    };
  },
});

/** A block or span drawn by a plugin, in the place of the code it claims. */
type Drawn = { block: PluginBlock; host: HTMLElement; drawing: BlockDrawing };
const drawn = new Map<string, Drawn>();
/** The code each ID names, kept while a plugin's view takes its place in the page. */
const codes = new Map<string, HTMLElement>();
const codeOf = (id: string) => {
  const code = codes.get(id) ?? document.getElementById(id);
  if (code) codes.set(id, code);
  return code;
};
let given: Given | null = null;

/** Undo what `id`'s plugin drew, showing its code again. */
function undraw(id: string) {
  const was = drawn.get(id);
  if (!was) return;
  drawn.delete(id);
  was.drawing.destroy();
  const code = codes.get(id);
  if (code) was.host.replaceWith(code);
  else was.host.remove();
}

/** Draw `block` for the code `id`, in a shadow root of its own, in place of the code. */
function draw(id: string, block: PluginBlock, source: string, inline: boolean) {
  const code = codeOf(id);
  if (!code || !given) return;
  const was = drawn.get(id);
  // The same view, still running: nothing to draw again.
  if (was && was.block.view === block.view && was.block.pluginId === block.pluginId) return;
  undraw(id);
  const host = document.createElement(inline ? 'span' : 'div');
  host.className = inline ? 'plugin-inline' : 'plugin-block';
  // Spaced as the code it stands for.
  if (!inline) host.style.margin = '0 0 1em';
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  // The app's look, for a script's form and a failure's note: its tokens on the root too.
  style.textContent = css.replaceAll(':root', ':root, :host');
  const element = document.createElement(inline ? 'span' : 'div');
  markTheme(element);
  root.append(style, element);
  // Read as its source in the page's own text while drawn, as the web's
  // reader marks a plugin's part (`OwnSource`): the code, out of the page, isn't read.
  const quote = code.getAttribute('data-quote-source');
  if (quote !== null || !inline) {
    host.setAttribute(
      'data-quote-source',
      quote ?? code.querySelector('code')?.textContent?.replace(/\n$/, '') ?? '',
    );
    if (!inline) host.setAttribute('data-quote-block', '');
  }
  // In its place, so nothing hidden is left beside the view in the page's text.
  code.replaceWith(host);
  const drawing = drawBlock(element, block, {
    runtime: phone.runtime,
    source,
    page: given.page,
    properties: blockProperties(given.properties),
    setSource: null,
    setProperty: null,
  });
  drawn.set(id, { block, host, drawing });
}

/** Draw what the running plugins claim now, and undo what they no longer do. */
function claim() {
  if (!given) return;
  const { blocks, inline } = phone.runtime.get();
  for (const { id, language, source } of given.blocks) {
    const block = blocks.get(language);
    if (block) draw(id, block, source, false);
    else undraw(id);
  }
  for (const { id, code } of given.spans) {
    const claimed = claimedInline(code);
    const span = claimed && inline.get(blockLanguage(claimed.pluginId, claimed.type));
    if (claimed && span) draw(id, span, claimed.text, true);
    else undraw(id);
  }
}

phone.runtime.subscribe(claim);

/** Tell the app something, with the read: what only the page's own script can send. */
const tell = (message: object) =>
  reader.ReactNativeWebView?.postMessage(JSON.stringify({ ...message, read }));

// The page's places, where its plugins' views go beside the page, and its panels.
const places = readerPlaces({ runtime: phone.runtime, css, tell });
reader.wikistowPlaceState = (state) => places.state(state);
// The page's palette or theme changed in place: open frames take it too.
reader.wikistowRestyle = () => {
  remark();
  phone.restyle();
};

// The commands the running plugins registered, told to the app as they change.
let toldCommands = '';
phone.runtime.subscribe(() => {
  const now = phone.runtime.get();
  // Each with its plugin's name, which a failure says.
  const nameOf = (pluginId: string) =>
    now.plugins.find(({ plugin }) => plugin.manifest.id === pluginId)?.plugin.manifest.name ??
    pluginId;
  // One registered wrongly (a script's title not text) is left out alone.
  const commands = now.commands
    .filter(({ id, title }) => typeof id === 'string' && typeof title === 'string')
    .map(({ pluginId, id, title }) => ({ pluginId, id, title, name: nameOf(pluginId) }));
  const text = JSON.stringify(commands);
  if (text === toldCommands) return;
  toldCommands = text;
  tell({ type: 'commands', commands });
});

// What went wrong as each running plugin started, as the web's status says
// it (`PluginStatus.problem`), told as it changes: the workshop shows it.
let toldProblems = '';
phone.runtime.subscribe(() => {
  const problems = phone.runtime.get().plugins.flatMap(({ plugin, problem }) =>
    // With the build it is of, so a problem of one given before isn't taken for the next's.
    problem ? [{ pluginId: plugin.manifest.id, key: plugin.key, problem }] : [],
  );
  const text = JSON.stringify(problems);
  if (text === toldProblems) return;
  toldProblems = text;
  tell({ type: 'problems', problems });
});

// A command the person chose in the page's menu: run on the page as read,
// as the web's runs on the page shown, and its end told.
reader.wikistowRunCommand = ({ id, pluginId, commandId, shown, page: named, key }) => {
  // On the page it names in the workshop's runtime, which shows none, and
  // only by the build it names: never one this document still runs.
  const running = phone.runtime.get().plugins.find(({ plugin }) => plugin.manifest.id === pluginId);
  const page =
    previewRuntime && (key === undefined || running?.plugin.key !== key)
      ? undefined
      : previewRuntime
        ? named
        : given?.page;
  // On the version the app shows as the person chose it, which may be newer
  // than the one this document was last given while its plugins list again.
  const run = page
    ? phone.runtime.runCommand(pluginId, commandId, {
        page: { spaceId: page.spaceId, pageId: page.pageId },
        version: shown.version,
        revision: shown.revision,
        draft: null,
      })
    : Promise.reject(new PluginError('unloaded', 'The plugin isn’t running'));
  run.then(
    () => tell({ type: 'commandDone', id }),
    (error: unknown) =>
      tell({
        type: 'commandDone',
        id,
        error: error instanceof Error ? error.message : 'It failed',
      }),
  );
};

/** Each set of plugins given, in turn. */
let giving: Promise<void> = Promise.resolve();

reader.wikistowPlugins = (next) => {
  given = next;
  // Told afresh for each set given, even where it says what it said before.
  toldProblems = '';
  // Where the person is, as `host.app.location` reads it. Events aren't
  // told to plugins on the phone yet (#1270's next part).
  phone.location.routed({ kind: 'page', ...next.page, version: next.version });
  places.shown(
    {
      page: { ...next.page },
      version: next.version,
      revision: next.revision,
      draft: null,
    },
    { showing: next.showing, ahead: next.ahead, panel: next.panel },
  );
  giving = giving.then(async () => {
    await showLanguage(next.language as ShownLanguage).catch(() => {});
    await phone.set(next.set);
    claim();
  });
};

// The workshop's runtime (#1439), in a document of its own that draws
// nothing: the version in the preview runs here, as the web's preview
// runtime is one for the workshop, so a command run here outlives the
// sample page shown. Its commands, problems and start are told.
reader.wikistowPreviewRuntime = (next) => {
  previewRuntime = true;
  giving = giving.then(async () => {
    await showLanguage(next.language as ShownLanguage).catch(() => {});
    // Told afresh for each set given.
    toldProblems = '';
    await phone.set(next.set);
    const keys = (next.set?.plugins ?? []).map(({ plugin }) => plugin.key);
    tell({ type: 'set', keys });
    // Once each has finished starting, however long that takes, outside
    // the turns sets are given in: the workshop holds its report for this
    // only as long as it allows.
    void Promise.all(
      (next.set?.plugins ?? []).map(({ plugin }) =>
        phone.runtime.started(plugin.manifest.id).catch(() => {}),
      ),
    ).then(() => tell({ type: 'started', keys }));
  });
};

reader.wikistowPreviewShown = (page) => {
  phone.location.routed(
    page
      ? { kind: 'page', spaceId: page.spaceId, pageId: page.pageId, version: 'draft' }
      : { kind: 'other' },
  );
};

// A plugin's own page (`app.view`), in a document of its own (#1270), as
// the web's plugin route draws it: in a shadow root with the app's styles,
// its `openPage` asking the app, and its title told; or the app told it
// isn't there, once the plugins started, as the web's says.
let viewGiven: ViewGiven | null = null;
let viewStarted = false;
let viewDrawn: { view: unknown; host: HTMLElement; cleanup: void | (() => void) } | null = null;

function undrawView() {
  const was = viewDrawn;
  viewDrawn = null;
  if (!was) return;
  try {
    if (typeof was.cleanup === 'function') was.cleanup();
  } finally {
    was.host.remove();
  }
}

function drawView() {
  const now = viewGiven;
  if (!now) return;
  const item = phone.runtime
    .get()
    .regions['app.view'].find(({ pluginId, id }) => pluginId === now.pluginId && id === now.viewId);
  if (!item) {
    const was = viewDrawn !== null;
    undrawView();
    if (viewStarted) tell({ type: 'viewMissing' });
    // Gone while its plugins are set again, as one started afresh (#1470):
    // its title, which may name what it read, goes with it.
    else if (was) tell({ type: 'viewGone' });
    return;
  }
  if (viewDrawn?.view === item.view) return;
  undrawView();
  const place = document.getElementById('plugin-view') ?? document.body;
  const host = document.createElement('div');
  host.className = 'plugin-block';
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = css.replaceAll(':root', ':root, :host');
  const element = document.createElement('div');
  markTheme(element);
  root.append(style, element);
  place.append(host);
  const cleanup = item.view(element, {
    openPage: (page: { spaceId: string; pageId: string }) =>
      tell({ type: 'openPage', page: { spaceId: page.spaceId, pageId: page.pageId } }),
  });
  viewDrawn = { view: item.view, host, cleanup };
  tell({ type: 'viewShown', title: item.title });
}

phone.runtime.subscribe(drawView);

reader.wikistowPluginView = (next) => {
  viewGiven = next;
  phone.location.routed({ kind: 'plugin', pluginId: next.pluginId, viewId: next.viewId });
  giving = giving.then(async () => {
    await showLanguage(next.language as ShownLanguage).catch(() => {});
    // Missing only once these plugins started: one started afresh as its
    // page access narrowed (#1470) is away meanwhile.
    viewStarted = false;
    await phone.set(next.set);
    viewStarted = true;
    drawView();
  });
};

// A region a plugin replaces (`search.results`, #1270), in a document of its
// own, as the web's `Replaceable` draws it. The app alone decides what is
// drawn: it hears which plugin's view replaces the region here
// (`replacer`), works out what that plugin may be given from what it shows
// itself, and gives the latest (`draw`), or nothing. This draws just that,
// for the last thing given once its plugins are in place.
//
// What shows is only ever one drawing for one number the app gave (#1467):
// each new number is drawn afresh in a host of its own, hidden, while the
// one before stays in view, as the web keeps the view before while the next
// draws (`keep`). Once the new one says it drew something, the app is told
// it is ready (`replaceReady`), still hidden; it takes the old one's place
// only once the app, having checked it, lets it (`swap`), and the app is
// told which number shows (`replaceShown`). One that fails, or a draw of
// nothing, leaves nothing in view; one in view while the next takes longer
// than `PENDING_MS` to draw goes, so nothing old stays long.
let replaceGiven: ReplaceGiven | null = null;
/** The last given whose plugins are in place: only it draws. */
let replaceApplied: ReplaceGiven | null = null;

/** How long the drawing in view stays while newer ones are drawing, from the first. */
const PENDING_MS = 3_000;

/** One drawing of the plugin's view, for one number, in a host of its own. */
type ReplaceDrawing = {
  view: unknown;
  gen: number;
  host: HTMLElement;
  /** What it draws in, marked with the page's palette (`markTheme`). */
  element: HTMLElement;
  cleanup: void | (() => void);
  /** It said it drew something, hidden: it may take the place once the app lets it. */
  ready: boolean;
};
/** Ends the drawing in view once newer ones have been drawing too long, however many came. */
let staleTimer: ReturnType<typeof setTimeout> | undefined;
/** The drawing in view, which said it drew something for its number. */
let replaceShown: ReplaceDrawing | null = null;
/** The drawing for the latest number, hidden until it says it drew something. */
let replacePending: ReplaceDrawing | null = null;
/** A view that failed, with the number it failed for: not drawn again for it. */
let replaceFailed: { view: unknown; gen: number } | null = null;
let toldReplacer: string | null | undefined = undefined;
/** The number told as in view, null for none: told as it changes. */
let toldShown: number | null | undefined = undefined;

function endDrawing(drawing: ReplaceDrawing | null) {
  if (!drawing) return;
  unmarkTheme(drawing.element);
  try {
    if (typeof drawing.cleanup === 'function') drawing.cleanup();
  } finally {
    drawing.host.remove();
  }
}

/** Tell the app which number's drawing is in view now, as that changes. */
function tellShown() {
  const gen = replaceShown?.gen ?? null;
  // Another in view, or none: its time starts afresh once a newer draws.
  clearTimeout(staleTimer);
  staleTimer = undefined;
  if (gen === toldShown) return;
  toldShown = gen;
  tell({ type: 'replaceShown', gen });
}

/** The ready drawing for `gen` takes the place of the one in view, as the app let it. */
function swapReplace(gen: number | null | undefined) {
  const next = replacePending;
  if (gen === undefined || gen === null || !next || next.gen !== gen || !next.ready) return;
  const before = replaceShown;
  replacePending = null;
  replaceShown = next;
  hide(next.host, false);
  endDrawing(before);
  tellShown();
}

/** Nothing in view, nor drawing. */
function undrawReplace() {
  const [shown, pending] = [replaceShown, replacePending];
  replaceShown = null;
  replacePending = null;
  try {
    endDrawing(pending);
  } finally {
    endDrawing(shown);
    tellShown();
  }
}

/** Tell the app whose view replaces the region here, as that changes. */
function tellReplacer() {
  const now = replaceApplied;
  if (!now) return;
  const pluginId = phone.runtime.get().replaced[now.region]?.pluginId ?? null;
  if (pluginId === toldReplacer) return;
  toldReplacer = pluginId;
  tell({ type: 'replacer', pluginId });
}

/**
 * Hidden, as a drawing waiting to be shown is: laid out in the same place
 * as the one in view, as wide, but never seen, touched or read.
 */
function hide(host: HTMLElement, hidden: boolean) {
  host.style.visibility = hidden ? 'hidden' : '';
  host.inert = hidden;
  if (hidden) host.setAttribute('aria-hidden', 'true');
  else host.removeAttribute('aria-hidden');
}

function drawReplace() {
  const now = replaceApplied;
  // A newer one is on its way, with its plugins: it draws.
  if (!now || now !== replaceGiven) return;
  tellReplacer();
  const want = now.draw;
  const current = phone.runtime.get().replaced[now.region];
  // Nothing to draw, another plugin's view here than the app decided for,
  // or its plugins here not those the app checked it against.
  if (
    !want ||
    !current ||
    current.pluginId !== want.pluginId ||
    bindingOf(now.set, want.pluginId) !== want.binding
  ) {
    undrawReplace();
    return;
  }
  // A drawing by a view no longer registered, as its plugin started again: gone.
  if (replaceShown && replaceShown.view !== current.view) {
    endDrawing(replaceShown);
    replaceShown = null;
    tellShown();
  }
  // In view already, or drawing: nothing more.
  if (replaceShown?.gen === want.gen) {
    endDrawing(replacePending);
    replacePending = null;
    return;
  }
  if (replacePending?.gen === want.gen && replacePending.view === current.view) {
    swapReplace(now.swap);
    return;
  }
  endDrawing(replacePending);
  replacePending = null;
  if (replaceFailed?.view === current.view && replaceFailed.gen === want.gen) {
    // Failed for these inputs: nothing of the view's shows for them.
    endDrawing(replaceShown);
    replaceShown = null;
    tellShown();
    return;
  }
  const place = document.getElementById('plugin-view') ?? document.body;
  // The one in view and the one drawing, in one cell, as wide as each other.
  place.style.display = 'grid';
  const host = document.createElement('div');
  host.className = 'plugin-block';
  host.style.gridArea = '1 / 1';
  host.style.minWidth = '0';
  hide(host, true);
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = css.replaceAll(':root', ':root, :host');
  const element = document.createElement('div');
  markTheme(element);
  root.append(style, element);
  place.append(host);
  const view = current.view;
  const drawing: ReplaceDrawing = {
    view,
    gen: want.gen,
    host,
    element,
    cleanup: undefined,
    ready: false,
  };
  const channel: ReplaceChannel = {
    gen: want.gen,
    told(state) {
      if (state.gen !== drawing.gen) return;
      if (state.failed) {
        // Its frame is gone, or it drew nothing: not drawn again for these
        // inputs. The latest failed: nothing of the view's shows. One in
        // view failed while a newer draws: that one goes on drawing.
        replaceFailed = { view, gen: drawing.gen };
        if (replacePending === drawing) undrawReplace();
        else if (replaceShown === drawing) {
          replaceShown = null;
          endDrawing(drawing);
          tellShown();
        }
        return;
      }
      // Drawn for its number, and still the latest: ready, still hidden,
      // until the app checks it and lets it take the place.
      if (!state.holds || replacePending !== drawing || drawing.ready) return;
      drawing.ready = true;
      tell({ type: 'replaceReady', gen: drawing.gen });
      swapReplace(replaceApplied?.swap);
    },
  };
  replaceChannel(element, channel);
  replacePending = drawing;
  // Newer ones drawing too long, from the first: the one in view, for an
  // older query, goes meanwhile.
  if (replaceShown && staleTimer === undefined)
    staleTimer = setTimeout(() => {
      staleTimer = undefined;
      if (!replacePending || !replaceShown) return;
      endDrawing(replaceShown);
      replaceShown = null;
      tellShown();
    }, PENDING_MS);
  const cleanup = current.view(element, want.props as never);
  // Ended already, as one that failed as it drew: what it left goes too.
  if (replacePending !== drawing && replaceShown !== drawing) {
    if (typeof cleanup === 'function') cleanup();
  } else drawing.cleanup = cleanup;
}

// Its plugins changed, as one registering its view late or turned off: drawn again.
phone.runtime.subscribe(drawReplace);

/** The plugins set last, as `setKey` says them. */
let replaceSetKey: string | null = null;

reader.wikistowPluginReplace = (next) => {
  replaceGiven = next;
  giving = giving.then(async () => {
    // Given something newer meanwhile: only the latest is set and drawn.
    if (replaceGiven !== next) return;
    await showLanguage(next.language as ShownLanguage).catch(() => {});
    // The same plugins as last set: nothing starts again, nor waits.
    const key = setKey(next.set);
    if (key !== replaceSetKey) {
      await phone.set(next.set);
      replaceSetKey = key;
    }
    replaceApplied = next;
    drawReplace();
  });
};
