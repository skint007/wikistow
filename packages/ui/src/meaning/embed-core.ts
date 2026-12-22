// The model at work (ADR 0016, decision 2): ONNX Runtime Web's WebAssembly
// build on one thread, with Hugging Face's tokenizer, given the model's,
// the tokenizer's and the runtime's bytes. It takes texts and gives back
// vectors, and keeps none. The browser's embedding worker
// (`embed.worker.ts`) and the phone's hidden page
// (`apps/mobile-editor/src/meaning-page.ts`) each get the bytes their own
// way and run it alike.
import { Tokenizer } from '@huggingface/tokenizers';
import * as ort from 'onnxruntime-web/wasm';
import type { EmbedAnswer, EmbedRequest } from './embedder';
import { MEANING_MODEL } from './model';

/** The model loaded, with its tokenizer. */
export type Model = { session: ort.InferenceSession; tokenizer: Tokenizer };

/** The model's three files: the model, its tokenizer, and the runtime's WebAssembly. */
export type ModelBytes = {
  model: Uint8Array;
  tokenizer: Uint8Array;
  wasm: ArrayBuffer | Uint8Array;
};

/** The model, started from its bytes, and the tokenizer's settings. */
export async function startModel(
  { model, tokenizer, wasm }: ModelBytes,
  tokenizerConfig: Readonly<Record<string, unknown>>,
): Promise<Model> {
  // Threads need cross-origin isolation, which the app hasn't (decision 2).
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = wasm;
  const session = await ort.InferenceSession.create(model, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  // Compiled and running: its bytes needn't stay in memory as well.
  Reflect.deleteProperty(ort.env.wasm, 'wasmBinary');
  const loaded = new Tokenizer(
    JSON.parse(new TextDecoder().decode(tokenizer)) as object,
    tokenizerConfig as object,
  );
  return { session, tokenizer: loaded };
}

/**
 * One text's vector, unit length, from its first token (the model's CLS),
 * and how many tokens it read. A text past `maxTokens` is cut, keeping
 * the closing token.
 */
async function embedOne({ session, tokenizer }: Model, text: string) {
  let ids = tokenizer.encode(text).ids;
  const max = MEANING_MODEL.maxTokens;
  if (ids.length > max) ids = [...ids.slice(0, max - 1), ids[ids.length - 1] ?? 0];
  const shape = [1, ids.length];
  const feeds: Record<string, ort.Tensor> = {
    input_ids: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), shape),
    attention_mask: new ort.Tensor('int64', new BigInt64Array(ids.length).fill(1n), shape),
  };
  if (session.inputNames.includes('token_type_ids')) {
    feeds['token_type_ids'] = new ort.Tensor('int64', new BigInt64Array(ids.length), shape);
  }
  const output = await session.run(feeds);
  const name = session.outputNames.includes('last_hidden_state')
    ? 'last_hidden_state'
    : session.outputNames[0];
  const hidden = name === undefined ? undefined : output[name];
  if (!(hidden?.data instanceof Float32Array)) throw new Error('The model gave no vectors');
  const vector = hidden.data.slice(0, MEANING_MODEL.dimensions);
  for (const tensor of Object.values(output)) tensor.dispose();
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm) || 1;
  for (let index = 0; index < vector.length; index++) vector[index] = (vector[index] ?? 0) / norm;
  return { vector, tokens: ids.length };
}

/** What the loaded model answers a request to count or embed. */
export async function answerLoaded(
  ready: Model,
  request: Extract<EmbedRequest, { op: 'embed' | 'count' }>,
): Promise<EmbedAnswer> {
  if (request.op === 'count') {
    const counts = request.words.map(
      (word) => ready.tokenizer.encode(word, { add_special_tokens: false }).ids.length,
    );
    return { id: request.id, op: 'count', counts };
  }
  const prefix = request.kind === 'query' ? MEANING_MODEL.queryPrefix : '';
  const vectors: Float32Array[] = [];
  const tokens: number[] = [];
  // One at a time, so a long run never holds a short one up for long.
  for (const text of request.texts) {
    const one = await embedOne(ready, prefix + text);
    vectors.push(one.vector);
    tokens.push(one.tokens);
  }
  return { id: request.id, op: 'embed', vectors, tokens };
}
