import { Embedder as ModelWorker, type StartWorker } from '@wikistow/client/meaning-search';
import { MEANING_CACHE_PREFIX } from './model';

export {
  ModelUnavailable,
  RETRY_MS,
  WorkerStopped,
  type EmbedAnswer,
  type EmbedAsk,
  type EmbedKind,
  type EmbedRequest,
  type Embedded,
  type Loaded,
} from '@wikistow/client/meaning-search';

/** The browser's module worker (`embed.worker.ts`), named so it shows as search by meaning's. */
const moduleWorker: StartWorker = ({ answer, failed }) => {
  const worker = new Worker(new URL('./embed.worker.ts', import.meta.url), {
    type: 'module',
    name: 'wikistow-meaning',
  });
  worker.onmessage = ({ data }: MessageEvent) => answer(data);
  worker.onerror = (event) => {
    event.preventDefault();
    failed();
  };
  return {
    post: (request) => worker.postMessage(request),
    terminate: () => worker.terminate(),
  };
};

/**
 * The embedding worker (`embed.worker.ts`), started when first asked and
 * stopped once idle, as the client library's `Embedder` runs it. With
 * `keep`, the worker keeps the model's files in its cache; the desktop
 * app, which has them on disk, doesn't.
 */
export class Embedder extends ModelWorker {
  constructor({ keep, idleMs }: { keep: boolean; idleMs?: number }) {
    super({ keep, ...(idleMs !== undefined && { idleMs }), start: moduleWorker });
  }
}

/**
 * Delete the worker's cache of the model, every model's, as turning search
 * by meaning off or signing out will (ADR 0016, decision 3).
 */
export async function forgetModel(): Promise<void> {
  if (typeof caches === 'undefined') return;
  for (const name of await caches.keys()) {
    if (name.startsWith(MEANING_CACHE_PREFIX)) await caches.delete(name);
  }
}
