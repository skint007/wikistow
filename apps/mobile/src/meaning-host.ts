// Search by meaning's worker on the phone (#1269): the hidden page that runs
// the model (`apps/mobile-editor/src/meaning-page.ts`), started and stopped
// as the client library's `Embedder` starts and stops a browser's module
// worker (`start`). Shown in a WebView while started (`MeaningPageView`), and
// gone when stopped, which gives the page's memory back. It loads the model
// from the files the phone downloaded (`ModelFiles`), downloading them first
// if they are missing.
import type {
  EmbedAnswer,
  EmbedRequest,
  PageAsk,
  PageSaid,
  StartWorker,
} from '@wikistow/client/meaning-worker';

/** What the host needs of the model's files (`ModelFiles`). */
export type HostFiles = {
  ensure(): Promise<{ downloaded: boolean }>;
  parts(
    file: 'model' | 'tokenizer',
    /** False to stop reading, as when the page it goes to went. */
    each: (part: string, at: number, size: number, last: boolean) => boolean,
  ): Promise<void>;
};

/** The page as shown: drawn anew for each start, by its key. */
export type HostShown = { key: number } | null;

/** What the WebView gives the host: how to say something to the page. */
export type PageView = { say(script: string): void };

/**
 * A vector, from the base64url of its bytes, as the page sent them: with
 * the engine's own `atob`, since the client library, and libsodium's, may
 * not have loaded yet when this module does.
 */
export function vectorOf(text: string): Float32Array {
  const letters = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = new Uint8Array(letters.length);
  for (let at = 0; at < letters.length; at++) bytes[at] = letters.charCodeAt(at);
  return new Float32Array(bytes.buffer);
}

/**
 * How long a page started has to say it is ready: one that can't start its
 * WebAssembly, or whose script fails first, never says so, and the run
 * fails as a stopped worker's does, which the queue tries again later.
 */
export const READY_MS = 30_000;

/** A start: what it was told, the view once drawn, and what waits for the page. */
type Run = {
  key: number;
  heard: Parameters<StartWorker>[0];
  view: PageView | null;
  ready: boolean;
  waiting: string[];
  /** The loads under way that downloaded the files, whose answers say so. */
  downloaded: Set<number>;
  /** Fails the run if the page doesn't say it is ready in time. */
  waitingReady: ReturnType<typeof setTimeout> | null;
};

/**
 * One phone's page for search by meaning: at most one started at a time,
 * shown by `MeaningPageView` while it is. `start` is what `Embedder` takes.
 */
export class MeaningHost {
  /** Where the model's files are: the session's, or the checks' own. */
  files: () => HostFiles;
  #shown: HostShown = null;
  readonly #listeners = new Set<() => void>();
  #keys = 0;
  /** The start under way. */
  #run: Run | null = null;
  /** How much memory the runtime held, at most, since the page last started: for the checks. */
  heap = 0;
  /** How long the last load took to hand the page the model's files: for the checks. */
  handedMs = 0;

  constructor(files: () => HostFiles) {
    this.files = files;
  }

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  readonly shown = (): HostShown => this.#shown;

  #show(shown: HostShown) {
    this.#shown = shown;
    for (const listener of this.#listeners) listener();
  }

  readonly start: StartWorker = (heard) => {
    this.#run?.heard.failed();
    const key = ++this.#keys;
    const run: Run = {
      key,
      heard,
      view: null,
      ready: false,
      waiting: [],
      downloaded: new Set(),
      waitingReady: setTimeout(() => this.gone(key), READY_MS),
    };
    this.#run = run;
    this.heap = 0;
    this.#show({ key });
    const current = () => this.#run === run;
    return {
      post: (request) => {
        if (!current()) return;
        if (request.op !== 'load') return this.#say(run, request);
        void this.#load(run, request).catch((error: unknown) => {
          if (!current()) return;
          const message = error instanceof Error ? error.message : String(error);
          heard.answer({ id: request.id, op: 'error', message });
        });
      },
      terminate: () => {
        if (!current()) return;
        if (run.waitingReady) clearTimeout(run.waitingReady);
        this.#run = null;
        run.view = null;
        run.waiting = [];
        this.#show(null);
      },
    };
  };

  /** The files, downloaded if need be, handed to the page, then the load asked. */
  async #load(run: Run, request: Extract<EmbedRequest, { op: 'load' }>) {
    const files = this.files();
    const { downloaded } = await files.ensure();
    if (this.#run !== run) return;
    if (downloaded) run.downloaded.add(request.id);
    const handing = Date.now();
    for (const file of ['model', 'tokenizer'] as const) {
      await files.parts(file, (part, at, size, last) => {
        // Not to a page that went, nor through a view since drawn for another.
        if (this.#run !== run) return false;
        this.#say(run, { op: 'file', file, part, at, size, last });
        return true;
      });
      if (this.#run !== run) return;
    }
    this.handedMs = Date.now() - handing;
    this.#say(run, request);
  }

  #say(run: Run, asked: PageAsk) {
    if (this.#run !== run) return;
    const script = `window.wikistowMeaning && window.wikistowMeaning(${JSON.stringify(asked)}); true;`;
    run.waiting.push(script);
    this.#flush(run);
  }

  /** Say what waits, once the page is ready and drawn. */
  #flush(run: Run) {
    if (!run.ready || !run.view) return;
    const waiting = run.waiting;
    run.waiting = [];
    for (const script of waiting) run.view.say(script);
  }

  /** The page for `key` is drawn: how to say something to it. */
  attached(key: number, view: PageView | null) {
    const run = this.#run;
    if (run?.key !== key) return;
    run.view = view;
    this.#flush(run);
  }

  /** What the page for `key` said. */
  heard(key: number, text: string) {
    const run = this.#run;
    if (run?.key !== key) return;
    let said: PageSaid;
    try {
      said = JSON.parse(text) as PageSaid;
    } catch {
      return;
    }
    if (said.op === 'ready') {
      if (run.waitingReady) clearTimeout(run.waitingReady);
      run.waitingReady = null;
      run.ready = true;
      this.#flush(run);
      return;
    }
    if (said.op === 'broken') return this.gone(key);
    if (said.heap !== undefined) this.heap = Math.max(this.heap, said.heap);
    let answer: EmbedAnswer;
    if (said.op === 'embed') {
      answer = {
        id: said.id,
        op: 'embed',
        vectors: said.vectors.map(vectorOf),
        tokens: said.tokens,
      };
    } else if (said.op === 'load') {
      answer = {
        id: said.id,
        op: 'load',
        from: run.downloaded.delete(said.id) ? 'network' : said.from,
      };
    } else if (said.op === 'count') {
      answer = { id: said.id, op: 'count', counts: said.counts };
    } else answer = { id: said.id, op: 'error', message: said.message };
    run.heard.answer(answer);
  }

  /** The page for `key` went, as when its process was ended: the worker stopped. */
  gone(key: number) {
    const run = this.#run;
    if (run?.key !== key) return;
    if (run.waitingReady) clearTimeout(run.waitingReady);
    this.#run = null;
    run.view = null;
    run.waiting = [];
    this.#show(null);
    run.heard.failed();
  }
}
