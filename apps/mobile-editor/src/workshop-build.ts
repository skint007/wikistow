// The phone's workshop builder (#1272): the web's own build of a plugin
// draft (`packages/ui/src/workshop/builder.ts` and `bundling.ts`), with
// esbuild's WebAssembly build, in a hidden WebView of its own, as the
// phone's JavaScript engine has no WebAssembly. The app hands it a draft's
// files; it answers what the build said, and the built folder's files,
// checked and hashed as the library does, so a build here is the same
// version, by the same hash, as the web's. It only bundles; no plugin
// code runs in this page.
import * as esbuild from 'esbuild-wasm/esm/browser.js';
import type { BuildResult } from '@wikistow/client/workshop';
import { buildDraft } from '@/workshop/builder';
import { bundleAll, notStarted } from '@/workshop/bundling';

/** A draft's files as the app sends them: text by path, and fonts and images in base64url. */
export type BuildAsked = {
  id: number;
  texts: [path: string, text: string][];
  binary: [path: string, base64: string][];
};

/** What the page tells the app: it can build, it can't, or how a build went. */
export type BuildSaid =
  | { type: 'ready' }
  | { type: 'broken'; message: string }
  | {
      type: 'built';
      id: number;
      diagnostics: BuildResult['diagnostics'];
      /** The built folder, with its files in base64url, or null for a build that failed. */
      built: {
        manifest: unknown;
        files: string[];
        hash: string;
        bytes: [path: string, base64: string][];
      } | null;
    };

declare global {
  interface Window {
    /** esbuild's WebAssembly, gzipped, in base64: put in the page before this script. */
    WIKISTOW_ESBUILD?: string;
    ReactNativeWebView?: { postMessage(text: string): void };
    wikistowBuild?: (asked: BuildAsked) => void;
  }
}

const say = (message: BuildSaid) => window.ReactNativeWebView?.postMessage(JSON.stringify(message));

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/** Base64url without padding, as the app's own (`@wikistow/client` `toBase64`) reads it. */
const fromBase64Url = (text: string) =>
  fromBase64(text.replaceAll('-', '+').replaceAll('_', '/'));

function toBase64Url(bytes: Uint8Array) {
  let text = '';
  // In pieces: one call with every byte runs out of arguments.
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** esbuild, started with its WebAssembly from the page: it fetches nothing. */
async function start() {
  const packed = window.WIKISTOW_ESBUILD;
  if (!packed) throw new Error('The page has no esbuild');
  const unzipped = new Blob([fromBase64(packed)])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  const wasmModule = await WebAssembly.compile(await new Response(unzipped).arrayBuffer());
  // On this page's own thread: it has nothing else to do.
  await esbuild.initialize({ wasmModule, worker: false });
}

const ready = start();
ready.then(
  () => say({ type: 'ready' }),
  (error: unknown) => say({ type: 'broken', message: notStarted(error).message }),
);

/** Builds one at a time, in the order asked, as the web's worker takes them. */
let queue: Promise<void> = Promise.resolve();

window.wikistowBuild = (asked) => {
  queue = queue.then(async () => {
    const { id } = asked;
    try {
      await ready;
    } catch (error) {
      say({ type: 'built', id, diagnostics: [notStarted(error)], built: null });
      return;
    }
    const texts = new Map(asked.texts);
    const binary = new Map(
      asked.binary.map(([path, data]) => [path, fromBase64Url(data)] as const),
    );
    try {
      const { diagnostics, built } = await buildDraft(texts, binary, {
        bundle: (files, entries) => bundleAll(esbuild.build, { files: [...files], entries }),
      });
      say({
        type: 'built',
        id,
        diagnostics,
        built: built && {
          manifest: built.manifest,
          files: built.files,
          hash: built.hash,
          bytes: [...built.bytes].map(([path, data]) => [path, toBase64Url(data)]),
        },
      });
    } catch (error) {
      say({
        type: 'built',
        id,
        diagnostics: [
          {
            severity: 'error',
            file: null,
            line: null,
            column: null,
            message: error instanceof Error ? error.message : String(error),
          },
        ],
        built: null,
      });
    }
  });
};
