// The workshop's bundler (ADR 0004), in a module worker of the page:
// esbuild's WebAssembly build (`bundling.ts`), with every file handed to it
// in memory. It fetches nothing but its WebAssembly. It only bundles; it
// never runs plugin code.
import * as esbuild from 'esbuild-wasm/esm/browser.js';
import wasmURL from 'esbuild-wasm/esbuild.wasm?url';
import type { BuildAnswer, BuildRequest } from './builder';
import { bundleAll, notStarted } from './bundling';

// esbuild runs here, not in a worker of its own: that would be a `blob:`
// worker, which the app's CSP refuses. WebAssembly compiles under its
// 'wasm-unsafe-eval'.
const ready = esbuild.initialize({ wasmURL, worker: false });
ready.catch(() => {});

// Set before anything is awaited, so no early request is lost.
self.onmessage = async ({ data }: MessageEvent<BuildRequest>) => {
  const { id } = data;
  try {
    await ready;
  } catch (error) {
    self.postMessage({
      id,
      outputs: {},
      diagnostics: [notStarted(error)],
      failed: true,
    } satisfies BuildAnswer);
    return;
  }
  const { outputs, diagnostics } = await bundleAll(esbuild.build, data);
  self.postMessage({ id, outputs, diagnostics, failed: false } satisfies BuildAnswer);
};
