// Search by meaning's model on the phone (#1269): the web's own
// (`packages/ui/src/meaning/embed-core.ts`), ONNX Runtime Web's WebAssembly
// build with Hugging Face's tokenizer, in a hidden WebView of its own, as
// the phone's JavaScript engine has no WebAssembly. The runtime's
// WebAssembly is in the page; the app hands it the model and its
// tokenizer, which it downloaded from its server, in parts, then asks it
// what the web's embedding worker is asked (`EmbedRequest`). It fetches
// nothing and keeps nothing; the app stops it when nothing is asked.
import type { PageAsk, PageFile, PageSaid } from '@wikistow/client/meaning-search';
import { tokenizerConfig } from 'virtual:meaning-model';
import { answerLoaded, startModel, type Model } from '@/meaning/embed-core';

declare global {
  interface Window {
    /** The runtime's WebAssembly, gzipped, in base64: put in the page before this script. */
    WIKISTOW_ORT?: string;
    ReactNativeWebView?: { postMessage(text: string): void };
    wikistowMeaning?: (asked: PageAsk) => void;
  }
}

const say = (message: PageSaid) => window.ReactNativeWebView?.postMessage(JSON.stringify(message));

/** Base64's bytes. */
function fromBase64(text: string): Uint8Array {
  const letters = atob(text);
  const bytes = new Uint8Array(letters.length);
  for (let at = 0; at < letters.length; at++) bytes[at] = letters.charCodeAt(at);
  return bytes;
}

/** Base64url's bytes, without padding, as the app's own (`@wikistow/client` `toBase64`) writes it. */
function fromBase64Url(text: string): Uint8Array {
  const own = (Uint8Array as { fromBase64?: (text: string, options: object) => Uint8Array })
    .fromBase64;
  if (own) return own(text, { alphabet: 'base64url' });
  return fromBase64(text.replaceAll('-', '+').replaceAll('_', '/'));
}

/** Base64url of `bytes`, without padding, in pieces: one call with every byte runs out of arguments. */
function toBase64Url(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/**
 * The runtime's memory, watched as it starts, so each answer can say how
 * much it holds (`heap`): what the model takes, beyond the page's own.
 */
let memory: WebAssembly.Memory | null = null;
const instantiate = WebAssembly.instantiate.bind(WebAssembly);
const memoryIn = (values: Iterable<unknown>) => {
  for (const value of values) {
    if (value instanceof WebAssembly.Memory) memory = value;
    else if (value && typeof value === 'object' && !(value instanceof WebAssembly.Module))
      for (const inner of Object.values(value))
        if (inner instanceof WebAssembly.Memory) memory = inner;
  }
};
WebAssembly.instantiate = (async (source: never, imports?: WebAssembly.Imports) => {
  if (imports) memoryIn(Object.values(imports));
  const made = (await instantiate(source, imports)) as
    | WebAssembly.Instance
    | WebAssembly.WebAssemblyInstantiatedSource;
  const instance = made instanceof WebAssembly.Instance ? made : made.instance;
  memoryIn(Object.values(instance.exports));
  return made;
}) as typeof WebAssembly.instantiate;
const heap = () => memory?.buffer.byteLength;

/** The runtime's WebAssembly, unzipped from the page. */
async function runtime(): Promise<ArrayBuffer> {
  const packed = window.WIKISTOW_ORT;
  if (!packed) throw new Error('The page has no runtime');
  const unzipped = new Blob([fromBase64(packed) as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  return new Response(unzipped).arrayBuffer();
}

/** Each file as handed in, part by part, into one buffer of its size, and whether it is whole. */
const files = new Map<PageFile, { bytes: Uint8Array; whole: boolean }>();

let model: Promise<Model> | null = null;

async function load(): Promise<Model> {
  const modelFile = files.get('model');
  const tokenizer = files.get('tokenizer');
  if (!modelFile?.whole || !tokenizer?.whole)
    throw new Error('The model’s files weren’t handed in');
  const wasm = await runtime();
  // The page's copy of it goes: the runtime has compiled it.
  delete window.WIKISTOW_ORT;
  const started = await startModel(
    { model: modelFile.bytes, tokenizer: tokenizer.bytes, wasm },
    tokenizerConfig,
  );
  // The runtime has its own copy of the model now.
  files.clear();
  return started;
}

async function answer(asked: Exclude<PageAsk, { op: 'file' }>): Promise<PageSaid> {
  if (asked.op === 'load') {
    if (model) {
      await model;
      return { id: asked.id, op: 'load', from: 'memory', heap: heap() };
    }
    model = load();
    model.catch(() => {
      model = null;
    });
    await model;
    return { id: asked.id, op: 'load', from: 'files', heap: heap() };
  }
  if (!model) throw new Error('The model isn’t loaded');
  const answered = await answerLoaded(await model, asked);
  if (answered.op !== 'embed') return { ...answered, heap: heap() };
  return {
    ...answered,
    vectors: answered.vectors.map((vector) =>
      toBase64Url(new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength)),
    ),
    heap: heap(),
  };
}

/** Requests one at a time, in the order asked, as the web's worker takes them. */
let queue: Promise<void> = Promise.resolve();

window.wikistowMeaning = (asked) => {
  if (asked.op === 'file') {
    // In order, at once: the parts come before the load that reads them.
    let file = files.get(asked.file);
    if (asked.at === 0 || file?.bytes.length !== asked.size) {
      file = { bytes: new Uint8Array(asked.size), whole: false };
      files.set(asked.file, file);
    }
    const part = fromBase64Url(asked.part);
    file.bytes.set(part, asked.at);
    file.whole = asked.last && asked.at + part.length === asked.size;
    return;
  }
  queue = queue.then(() =>
    answer(asked).then(say, (error: unknown) =>
      say({
        id: asked.id,
        op: 'error',
        message: error instanceof Error ? error.message : String(error),
      }),
    ),
  );
};

say({ op: 'ready' });
