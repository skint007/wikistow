import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { meaningModule } from '../web/meaning.ts';
import { workshopLibrary } from '../web/workshop-library.ts';
import { scriptsOf, withoutNul, withoutPreloads } from './src/built-text';
import { splitPalettes } from './src/plugins/shadow-tokens';

/** What the one-file step reads of the build's output. */
type Bundle = Record<
  string,
  { type: 'asset'; source: string | Uint8Array } | { type: 'chunk'; code: string }
>;

const ui = (path: string) => fileURLToPath(new URL(`../../packages/ui/${path}`, import.meta.url));

// As the web app's build: the Markdown parser's entity decoder, in the build
// for plain JavaScript, which the Markdown worker can load.
const entities = createRequire(ui('package.json')).resolve('decode-named-character-reference');

/**
 * The UI's workers. The Markdown worker is inlined, started from a `blob:`:
 * the editor is one page the phone loads from its own files, with no
 * address a worker could be fetched from. Any other is the app's (the
 * vault's, search by meaning's, the workshop's), whose code the editor's
 * modules reach but never run: starting one throws.
 */
const WORKER =
  /new Worker\(\s*new URL\(\s*'\.\/([\w.-]+)',\s*import\.meta\.url\s*\)(?:,\s*\{[^}]*\})?\s*\)/g;
const workersFor = (markdown: boolean) => ({
  name: 'wikistow-editor-workers',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    if (!id.startsWith(ui('src')) || id.includes('?') || !code.includes('new Worker(')) return null;
    let inlined = false;
    const out = code.replace(WORKER, (_all, file: string) => {
      if (!markdown || file !== 'markdown.worker.ts') {
        // The vault's, search by meaning's, the workshop's: the app's, not the editor's.
        return `(() => { throw new Error('No ${file} in the phone editor'); })()`;
      }
      inlined = true;
      return 'new InlinedMarkdownWorker()';
    });
    if (out === code) throw new Error(`${id} starts a worker the editor build doesn't know`);
    return inlined
      ? `import InlinedMarkdownWorker from './markdown.worker.ts?worker&inline';\n${out}`
      : out;
  },
});
const workers = workersFor(true);

/**
 * The client library's libsodium, which the editor never calls: encrypting
 * and saving are the app's (`apps/mobile`). Modules it reaches import it;
 * here it is a stand-in that refuses any call, and libsodium stays out of
 * the page.
 */
const clientSodium = fileURLToPath(new URL('../../packages/client/src/sodium.ts', import.meta.url));
const noSodium = {
  name: 'wikistow-editor-no-sodium',
  enforce: 'pre' as const,
  load(id: string) {
    if (id !== clientSodium) return null;
    // Read at load, as constants are (`sodium.base64_variants`): a stand-in
    // too. Only a call refuses.
    return `const none = (path) => new Proxy(function () {}, {
  get: (_target, name) => (typeof name === 'symbol' ? undefined : none(path + '.' + name)),
  apply: () => {
    throw new Error('No libsodium in the phone editor: ' + path);
  },
});
export const sodium = none('sodium');`;
  },
};

/**
 * The vault, which is the app's: the editor never opens one. What the
 * editor keeps on the device (`shell/device-store.ts`, as whether a page's
 * Properties is open) is kept per server and account, which it reads from
 * the vault; here `useVault` gives a stand-in session with only those.
 * Anything that would reach the server through it finds no way to.
 */
const vaultStore = ui('src/vault/store.ts');
const USE_VAULT =
  'export function useVault(): VaultState {\n  return useSyncExternalStore(vaultStore.subscribe, vaultStore.get);\n}';
const editorVault = {
  name: 'wikistow-editor-vault',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    if (id !== vaultStore) return null;
    if (!code.includes(USE_VAULT))
      throw new Error('vault/store.ts no longer has useVault as expected');
    return code.replace(
      USE_VAULT,
      `const EDITOR_VAULT = {
  status: 'unlocked',
  ctx: { installationId: 'phone-editor' },
  vault: { accountId: 'phone-editor' },
} as unknown as VaultState;
export function useVault(): VaultState {
  return EDITOR_VAULT;
}`,
    );
  },
};

/**
 * The editor's diagrams (`page/diagrams.ts`), drawn in the app's diagram
 * frame, which the reader's diagrams share (`DiagramHost.tsx`), rather than
 * a frame of the editor's own: the editor page is one file, with no address
 * to frame Mermaid from. The editor asks the app (`drawInApp`), and a
 * diagram that doesn't draw fails as the web's do (`DiagramError`), with
 * Mermaid's reason or the frame's.
 */
const diagramsModule = ui('src/page/diagrams.ts');
const DRAW_IN_FRAME =
  'export const drawDiagram = (source: string, look: DiagramLook): Promise<string> =>\n  (frame ??= new DiagramFrame()).draw(source, look);';
const editorDiagrams = {
  name: 'wikistow-editor-diagrams',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    if (id !== diagramsModule) return null;
    if (!code.includes(DRAW_IN_FRAME))
      throw new Error('diagrams.ts no longer draws in its frame as expected');
    return `import { drawInApp } from '${fileURLToPath(new URL('src/bridge.ts', import.meta.url))}';\n${code.replace(
      DRAW_IN_FRAME,
      `export const drawDiagram = (source: string, look: DiagramLook): Promise<string> =>
  drawInApp(source, look).catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    throw new DiagramError(reason in WHY ? why(reason as keyof typeof WHY) : reason);
  });
const WHY = { notLoaded: 1, offline: 1, tooLong: 1, failed: 1, locked: 1 } as const;`,
    )}`;
  },
};

/**
 * The words of the areas the editor shows, in the other languages: its
 * own, a page's (properties, attachments) and the shell's (dialogs, pickers).
 * The rest (settings, sharing, plugins, the app's routes) are the app's,
 * whose few words the editor's modules reach but never show; in another
 * language they would fall back to English. They are most of the
 * catalogs: about a quarter of what the page would weigh.
 */
const i18nModule = ui('src/i18n/i18n.ts');
const ALL_CATALOGS = "'../locales/*/*.json',";
let wordsNarrowed = false;
const wordsFor = (glob: string) => ({
  name: 'wikistow-editor-words',
  enforce: 'pre' as const,
  buildStart() {
    wordsNarrowed = false;
  },
  transform(code: string, id: string) {
    if (id !== i18nModule) return null;
    wordsNarrowed = true;
    if (!code.includes(ALL_CATALOGS))
      throw new Error('i18n.ts no longer globs its catalogs as expected');
    return code.replace(ALL_CATALOGS, `'../locales/*/${glob}.json',`);
  },
  // Moved or renamed, the catalogs would all go in again, unseen.
  buildEnd() {
    if (!wordsNarrowed) throw new Error(`${i18nModule} wasn't in the build to narrow its catalogs`);
  },
});
const editorWords = wordsFor('{editor,page,shell,plugins}');

/**
 * Of the plugins catalogs, only what the plugin runtime and its views say
 * where a page draws plugins (#1270): their failures, places, script
 * forms' fields and refusals. The rest (Settings, the library, the
 * workshop) is the app's, which the editor never shows.
 */
const PLUGIN_WORDS = ['views', 'places', 'runtime', 'fields', 'script', 'refusal', 'inline'];
const pluginCatalogs = /packages\/ui\/src\/locales\/[^/]+\/plugins\.json$/;
const editorPluginWords = {
  name: 'wikistow-editor-plugin-words',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    if (!pluginCatalogs.test(id.replaceAll('\\', '/').split('?')[0] ?? '')) return null;
    const all = JSON.parse(code) as Record<string, unknown>;
    for (const key of PLUGIN_WORDS) if (!(key in all)) throw new Error(`${id} has no ${key} words`);
    return JSON.stringify(Object.fromEntries(PLUGIN_WORDS.map((key) => [key, all[key]])));
  },
};

/**
 * One file: the page with its script and styles in it, which the phone
 * loads as text. Refuses a build that would need any other file.
 */
const oneFile = {
  name: 'wikistow-one-file',
  enforce: 'post' as const,
  generateBundle(_options: unknown, bundle: Bundle) {
    const page = bundle['index.html'];
    if (!page || page.type !== 'asset') throw new Error('No index.html in the build');
    let html = String(page.source);
    for (const [name, file] of Object.entries(bundle)) {
      if (
        name === 'index.html' ||
        name === DIAGRAM_PAGE ||
        name === READER_SCRIPT ||
        name === PLUGIN_FRAME ||
        name === READER_PLUGINS ||
        name === WORKSHOP_BUILD ||
        name === WORKSHOP_REFERENCE ||
        name === MEANING_PAGE
      )
        continue;
      if (file.type === 'chunk') {
        const tag = new RegExp(
          `<script type="module" crossorigin src="[^"]*${escape(name)}"></script>`,
        );
        if (!tag.test(html)) throw new Error(`${name} isn't the page's own script`);
        // Never `</script` inside the script itself. The build leaves its
        // preload placeholder where a lazy module was, though in one chunk
        // there is nothing else to preload.
        const code = withoutPreloads(file.code).replaceAll('</script', '<\\/script');
        html = html.replace(tag, () => `<script type="module">${code}</script>`);
      } else if (name.endsWith('.css')) {
        const tag = new RegExp(`<link rel="stylesheet" crossorigin href="[^"]*${escape(name)}">`);
        if (!tag.test(html)) throw new Error(`${name} isn't the page's own stylesheet`);
        const css = String(file.source).replaceAll('</style', '<\\/style');
        html = html.replace(tag, () => `<style>${css}</style>`);
      } else if (!name.endsWith('.map')) {
        throw new Error(`The editor would need ${name} beside it`);
      }
      delete bundle[name];
    }
    page.source = html;
  },
};

/**
 * Every page and script the phone loads, last, once `oneFile` and the
 * plugins that build the others are done: with no NUL in it (`withoutNul`),
 * and each script's grammar read once, so one the phone couldn't read,
 * which would leave its page blank, fails the build instead. The Markdown
 * worker, text inside the editor's script, isn't read apart.
 */
const readable = {
  name: 'wikistow-readable',
  enforce: 'post' as const,
  async generateBundle(_options: unknown, bundle: Bundle) {
    const { parseAst } = await import('vite-plus');
    for (const [name, file] of Object.entries(bundle)) {
      if (file.type !== 'asset' || typeof file.source !== 'string') continue;
      file.source = withoutNul(file.source);
      const scripts = name.endsWith('.html')
        ? scriptsOf(file.source)
        : name === WORKSHOP_REFERENCE
          ? []
          : [{ code: file.source, module: name === PLUGIN_FRAME }];
      if (name.endsWith('.html') && scripts.length === 0) throw new Error(`${name} has no script`);
      for (const { code, module } of scripts) {
        try {
          parseAst(code, { sourceType: module ? 'module' : 'script' });
        } catch (error) {
          throw new Error(`A script of ${name} can't be read`, { cause: error });
        }
      }
    }
  },
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The diagram frame's page, beside the editor's: the app draws in it (`DiagramFrameView.tsx`). */
const DIAGRAM_PAGE = 'diagram.html';

/**
 * The reader's own script, beside the editor's page (`src/reader-script.ts`):
 * text the app reads, so named that the bundler takes it as a file and not
 * as the app's own code (`metro.config.js`).
 */
const READER_SCRIPT = 'reader-script.txt';

/**
 * The reader's script, built on its own as one classic script the app
 * gives the reader's WebView (`injectedJavaScript`): no module, nothing it
 * loads, the web's Find on page in it.
 */
const readerScript = {
  name: 'wikistow-reader-script',
  async generateBundle(this: {
    emitFile: (file: { type: 'asset'; fileName: string; source: string }) => string;
  }) {
    const { build } = await import('vite-plus');
    const built = await build({
      configFile: false,
      logLevel: 'warn',
      resolve: { alias: { '@': ui('src') } },
      build: {
        write: false,
        lib: {
          entry: fileURLToPath(new URL('src/reader-script.ts', import.meta.url)),
          formats: ['iife'],
          name: 'wikistowReader',
          fileName: () => READER_SCRIPT,
        },
      },
    });
    const outputs = (Array.isArray(built) ? built : [built]) as {
      output: { type: string; code?: string }[];
    }[];
    const chunks = outputs.flatMap((each) => each.output).filter((each) => each.type === 'chunk');
    const [chunk] = chunks;
    if (chunks.length !== 1 || chunk?.code === undefined)
      throw new Error('The reader script built as more than one file');
    this.emitFile({ type: 'asset', fileName: READER_SCRIPT, source: chunk.code });
  },
};

/**
 * A plugin's frame's runtime (`src/plugins/frame.ts`, #1270), beside the
 * editor's page: text the app gives each page that runs plugins, which
 * gives it each frame to load as a module (`FRAME_BOOT`). One ES module,
 * nothing it loads.
 */
const PLUGIN_FRAME = 'plugin-frame.txt';

const pluginFrame = {
  name: 'wikistow-plugin-frame',
  async generateBundle(this: {
    emitFile: (file: { type: 'asset'; fileName: string; source: string }) => string;
  }) {
    const { build } = await import('vite-plus');
    const built = await build({
      configFile: false,
      logLevel: 'warn',
      build: {
        write: false,
        lib: {
          entry: fileURLToPath(new URL('src/plugins/frame.ts', import.meta.url)),
          formats: ['es'],
          fileName: () => PLUGIN_FRAME,
        },
      },
    });
    const outputs = (Array.isArray(built) ? built : [built]) as {
      output: { type: string; code?: string }[];
    }[];
    const chunks = outputs.flatMap((each) => each.output).filter((each) => each.type === 'chunk');
    const [chunk] = chunks;
    if (chunks.length !== 1 || chunk?.code === undefined)
      throw new Error('The plugin frame built as more than one file');
    this.emitFile({ type: 'asset', fileName: PLUGIN_FRAME, source: chunk.code });
  },
};

/**
 * The diagram frame's page (ADR 0010), as the web app's frame
 * (`apps/web/diagram/host.js`) with Mermaid's own single-file build, in one
 * file the app loads into a hidden WebView of its own: JavaScript on, a
 * policy that allows no requests, and nothing but Mermaid and the host's
 * script. The web's host answers its frame's parent; here there is none, so
 * its answers go to the app (`ReactNativeWebView`), and the app's requests
 * come as the window's own messages, which the host's check of their
 * source lets through. It never sees the editor or the app's keys.
 */
const diagramHost = {
  name: 'wikistow-diagram-host',
  generateBundle(this: {
    emitFile: (file: { type: 'asset'; fileName: string; source: string }) => string;
  }) {
    const require = createRequire(import.meta.url);
    const mermaid = readFileSync(require.resolve('mermaid/dist/mermaid.min.js'), 'utf8');
    const host = readFileSync(new URL('../web/diagram/host.js', import.meta.url), 'utf8');
    // The phone's own: a drawn diagram as a PNG, for a public copy (#1344).
    const png = readFileSync(new URL('./diagram/png.js', import.meta.url), 'utf8');
    const answers = host.split('parent.postMessage(').length - 1;
    if (answers !== 3 || !host.includes('event.source !== parent')) {
      throw new Error('apps/web/diagram/host.js no longer answers its parent as expected');
    }
    const script = (code: string) =>
      `<script>${code.replaceAll('</script', '<\\/script')}</script>`;
    const page = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; frame-src 'none'" />
    <title>WikiStow diagram host</title>
    ${script('function wikistowPost(message) { window.ReactNativeWebView.postMessage(JSON.stringify(message)); }')}
    ${script(mermaid)}
    ${script(host.replaceAll('parent.postMessage(', 'wikistowPost('))}
    ${script(png)}
  </head>
  <body></body>
</html>
`;
    this.emitFile({ type: 'asset', fileName: DIAGRAM_PAGE, source: page });
  },
};

/**
 * The reader's plugins' styles, as built, whose palettes' rules the
 * reader's plugins move to the document (#1402, `splitPalettes`): a build
 * whose styles no longer have them as expected fails here, not on a phone.
 */
const readerStyles = fileURLToPath(new URL('src/plugins/reader-plugins.css', import.meta.url));
let palettesFound = false;
const readerTokens = {
  name: 'wikistow-reader-tokens',
  enforce: 'post' as const,
  buildStart() {
    palettesFound = false;
  },
  transform(code: string, id: string) {
    const [path, query] = id.split('?');
    if (path !== readerStyles || query !== 'inline') return null;
    const text = /^export default ("(?:[^"\\]|\\.)*")/.exec(code)?.[1];
    if (text === undefined) throw new Error(`${id} no longer builds as one string`);
    splitPalettes(JSON.parse(text) as string);
    palettesFound = true;
    return null;
  },
  buildEnd() {
    if (!palettesFound) throw new Error(`${readerStyles} wasn't in the reader's plugins`);
  },
};

/**
 * Of the shell's catalogs, only what the reader's plugins show: a panel's
 * dialog (#1270), and a script form's choice of one and what it says of a
 * failure (#1373).
 */
const READER_SHELL_WORDS = ['dialog', 'picker', 'errors'];
// Not English's, which the UI imports whole for its own reads, as `errors.ts` does at load.
const shellCatalogs = /packages\/ui\/src\/locales\/(?!en\/)[^/]+\/shell\.json$/;
const readerShellWords = {
  name: 'wikistow-reader-shell-words',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    if (!shellCatalogs.test(id.replaceAll('\\', '/').split('?')[0] ?? '')) return null;
    const all = JSON.parse(code) as Record<string, unknown>;
    for (const key of READER_SHELL_WORDS)
      if (!(key in all)) throw new Error(`${id} has no ${key} words`);
    return JSON.stringify(Object.fromEntries(READER_SHELL_WORDS.map((key) => [key, all[key]])));
  },
};

/** The workshop's build page, beside the editor's: the app builds plugin drafts in it (#1272). */
const WORKSHOP_BUILD = 'workshop-build.html';

/**
 * The workshop's build page (`src/workshop-build.ts`, #1272): the web's
 * build of a plugin draft, with esbuild's WebAssembly build and the
 * library a build may import (`virtual:workshop-library`), in one file the
 * app loads into a hidden WebView of its own, as the phone's engine has
 * no WebAssembly. Its policy lets it load nothing and compile only
 * WebAssembly; the WebAssembly is in the page, gzipped.
 */
const workshopBuild = {
  name: 'wikistow-workshop-build',
  async generateBundle(this: {
    emitFile: (file: { type: 'asset'; fileName: string; source: string }) => string;
  }) {
    const { build } = await import('vite-plus');
    const config: Record<string, unknown> = {
      configFile: false,
      logLevel: 'warn',
      plugins: [workshopLibrary, workersFor(false), noSodium],
      mode: 'production',
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      resolve: { alias: { '@': ui('src') } },
      build: {
        write: false,
        lib: {
          entry: fileURLToPath(new URL('src/workshop-build.ts', import.meta.url)),
          formats: ['iife'],
          name: 'wikistowWorkshopBuild',
          fileName: () => 'workshop-build.js',
        },
        rollupOptions: { output: { codeSplitting: false } },
      },
    };
    const built = await build(config as never);
    const outputs = (Array.isArray(built) ? built : [built]) as {
      output: { type: string; code?: string }[];
    }[];
    const chunks = outputs.flatMap((each) => each.output).filter((each) => each.type === 'chunk');
    const [chunk] = chunks;
    if (chunks.length !== 1 || chunk?.code === undefined)
      throw new Error('The workshop build page built as more than one file');
    const require = createRequire(import.meta.url);
    const wasm = gzipSync(readFileSync(require.resolve('esbuild-wasm/esbuild.wasm')), {
      level: 9,
    }).toString('base64');
    const script = (code: string) =>
      `<script>${code.replaceAll('</script', '<\\/script')}</script>`;
    const page = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; form-action 'none'; frame-src 'none'" />
    <title>WikiStow workshop builder</title>
    ${script(`window.WIKISTOW_ESBUILD = ${JSON.stringify(wasm)};`)}
    ${script(chunk.code)}
  </head>
  <body></body>
</html>
`;
    this.emitFile({ type: 'asset', fileName: WORKSHOP_BUILD, source: page });
  },
};

/** Search by meaning's page, beside the editor's: the app runs the model in it (#1269). */
const MEANING_PAGE = 'meaning.html';

/**
 * Search by meaning's page (`src/meaning-page.ts`, #1269): the web's model
 * (`packages/ui/src/meaning/embed-core.ts`), with ONNX Runtime Web's
 * WebAssembly build and the tokenizer's settings (`virtual:meaning-model`,
 * as the web's build makes it), in one file the app loads into a hidden
 * WebView of its own, as the phone's engine has no WebAssembly. Its policy
 * lets it load nothing and compile only WebAssembly; the WebAssembly is in
 * the page, gzipped, and the model comes from the app.
 */
const ORT_WASM_URL = 'new URL("ort-wasm-simd-threaded.wasm",import.meta.url)';
const noWasmFile = {
  name: 'wikistow-meaning-no-wasm-file',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    if (!id.includes('onnxruntime-web') || !code.includes('ort-wasm-simd-threaded.wasm'))
      return null;
    // Where the runtime would fetch its WebAssembly, which it is handed instead
    // (`wasmBinary`): no file of the build, so the page doesn't carry it twice more.
    const found = code.split(ORT_WASM_URL).length - 1;
    if (found !== 2)
      throw new Error(`${id} names its WebAssembly ${found} times, not twice as expected`);
    return code.replaceAll(
      ORT_WASM_URL,
      'new URL("ort-wasm-simd-threaded.wasm","https://meaning.wikistow.invalid/")',
    );
  },
};

const meaningPage = {
  name: 'wikistow-meaning-page',
  async generateBundle(this: {
    emitFile: (file: { type: 'asset'; fileName: string; source: string }) => string;
  }) {
    const { build } = await import('vite-plus');
    const config: Record<string, unknown> = {
      configFile: false,
      logLevel: 'warn',
      plugins: [meaningModule, noWasmFile],
      mode: 'production',
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      resolve: { alias: { '@': ui('src') } },
      build: {
        write: false,
        lib: {
          entry: fileURLToPath(new URL('src/meaning-page.ts', import.meta.url)),
          formats: ['es'],
          fileName: () => 'meaning-page.js',
        },
        rollupOptions: { output: { codeSplitting: false } },
      },
    };
    const built = await build(config as never);
    const outputs = (Array.isArray(built) ? built : [built]) as {
      output: { type: string; fileName: string; code?: string }[];
    }[];
    const files = outputs.flatMap((each) => each.output);
    const chunks = files.filter((each) => each.type === 'chunk');
    const [chunk] = chunks;
    if (chunks.length !== 1 || chunk?.code === undefined)
      throw new Error('The meaning page built as more than one script');
    const others = files.filter((each) => each.type !== 'chunk');
    if (others.length > 0 || chunk.code.includes('data:application/wasm'))
      throw new Error(`The meaning page would carry more than its script and WebAssembly`);
    const require = createRequire(ui('package.json'));
    const wasm = gzipSync(
      readFileSync(require.resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm')),
      {
        level: 9,
      },
    ).toString('base64');
    const script = (code: string, module = false) =>
      `<script${module ? ' type="module"' : ''}>${code.replaceAll('</script', '<\\/script')}</script>`;
    const page = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; form-action 'none'; frame-src 'none'" />
    <title>WikiStow search by meaning</title>
    ${script(`window.WIKISTOW_ORT = ${JSON.stringify(wasm)};`)}
    ${script(withoutPreloads(chunk.code), true)}
  </head>
  <body></body>
</html>
`;
    this.emitFile({ type: 'asset', fileName: MEANING_PAGE, source: page });
  },
};

/** The SDK reference the workshop's model reads (`sdk_reference`), beside the editor's page (#1272). */
const WORKSHOP_REFERENCE = 'workshop-reference.txt';

/**
 * The workshop's SDK reference, as the web's conversation joins it
 * (`packages/ui/src/workshop/workshop-chat.ts`): the SDK's guide, its host
 * interface and its theme tokens, as text the app reads and hands the model.
 */
const workshopReference = {
  name: 'wikistow-workshop-reference',
  generateBundle(this: {
    emitFile: (file: { type: 'asset'; fileName: string; source: string }) => string;
  }) {
    const sdk = (path: string) =>
      readFileSync(new URL(`../../packages/plugin-sdk/${path}`, import.meta.url), 'utf8');
    const source = [
      sdk('README.md'),
      '--- @wikistow/plugin-sdk host interface (src/host.ts) ---',
      sdk('src/host.ts'),
      '--- Theme tokens (src/theme.ts) ---',
      sdk('src/theme.ts'),
    ].join('\n\n');
    this.emitFile({ type: 'asset', fileName: WORKSHOP_REFERENCE, source });
  },
};

/**
 * The reader's plugins (`src/plugins/reader-plugins.ts`, #1270), beside the
 * editor's page: one classic script, with the app's styles in it as text,
 * which the app gives a reader's WebView only for a page a plugin may draw
 * in. Built as the editor's page is, with the same stand-ins.
 */
const READER_PLUGINS = 'reader-plugins.txt';

const readerPlugins = {
  name: 'wikistow-reader-plugins',
  async generateBundle(this: {
    emitFile: (file: { type: 'asset'; fileName: string; source: string }) => string;
  }) {
    const { build } = await import('vite-plus');
    // Typed loosely: the stand-ins' own types are too deep for `InlineConfig` to compare.
    const config: Record<string, unknown> = {
      configFile: false,
      logLevel: 'warn',
      plugins: [
        readerTokens,
        react(),
        tailwindcss(),
        noSodium,
        editorVault,
        // Only the plugins' words, and the shell's dialogs' (a panel's), in
        // other languages: the reader's own are the app's.
        wordsFor('{plugins,shell}'),
        editorPluginWords,
        readerShellWords,
        // No worker: the reader's plugins parse no Markdown.
        workersFor(false),
        editorDiagrams,
      ],
      mode: 'production',
      define: {
        __DIAGRAM_HOST__: JSON.stringify('about:blank'),
        'process.env.NODE_ENV': JSON.stringify('production'),
      },
      resolve: { alias: { '@': ui('src'), 'decode-named-character-reference': entities } },
      worker: { format: 'es' as const },
      build: {
        write: false,
        assetsInlineLimit: () => true,
        lib: {
          entry: fileURLToPath(new URL('src/plugins/reader-plugins.ts', import.meta.url)),
          formats: ['iife'],
          name: 'wikistowReaderPlugins',
          fileName: () => READER_PLUGINS,
        },
        rollupOptions: { output: { codeSplitting: false } },
      },
    };
    const built = await build(config as never);
    const outputs = (Array.isArray(built) ? built : [built]) as {
      output: { type: string; code?: string }[];
    }[];
    const chunks = outputs.flatMap((each) => each.output).filter((each) => each.type === 'chunk');
    const [chunk] = chunks;
    if (chunks.length !== 1 || chunk?.code === undefined)
      throw new Error('The reader plugins built as more than one file');
    this.emitFile({
      type: 'asset',
      fileName: READER_PLUGINS,
      source: withoutPreloads(chunk.code),
    });
  },
};

export default {
  plugins: [
    react(),
    tailwindcss(),
    noSodium,
    editorVault,
    editorWords,
    editorPluginWords,
    workers,
    editorDiagrams,
    diagramHost,
    readerScript,
    pluginFrame,
    readerPlugins,
    workshopBuild,
    workshopReference,
    meaningPage,
    oneFile,
    readable,
  ],
  define: {
    // Never framed: the editor's diagrams are drawn in the app's frame (`editorDiagrams`).
    __DIAGRAM_HOST__: JSON.stringify('about:blank'),
  },
  resolve: { alias: { '@': ui('src'), 'decode-named-character-reference': entities } },
  build: {
    outDir: '../mobile/assets/editor',
    emptyOutDir: true,
    // Everything in the page: fonts and images as `data:`, one script.
    assetsInlineLimit: () => true,
    cssCodeSplit: false,
    rollupOptions: { output: { codeSplitting: false } },
  },
  worker: { format: 'es' as const },
};
