// How long an open session waits on the server: for an answer's headers, and
// then for each part of its body, as the browser does (ADR 0009, decision 4,
// `packages/ui/src/data/answer-deadline.ts`). A large answer on a slow link
// takes as long as it needs; one that stalls is given up.

/**
 * The slowest a request's body is taken to be sent, in bytes a second: the
 * headers' wait gets the time a body this slow takes besides, so a file
 * uploading over a weak signal isn't given up while it still goes, and one
 * that stalls still is.
 */
export const SLOWEST_SEND = 32 * 1024;

/** The bytes in a request's body, as far as it says. */
function sizeOf(body: BodyInit | null | undefined): number {
  if (!body) return 0;
  if (typeof body === 'string') return body.length;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return body.byteLength;
  if (typeof Blob !== 'undefined' && body instanceof Blob) return body.size;
  return 0;
}

// Statuses whose answer has no body.
const NO_BODY = new Set([101, 204, 205, 304]);

/** What a request given up for want of an answer rejects with, as `AbortSignal.timeout` does. */
const noAnswer = () => new DOMException('The server sent nothing in time', 'TimeoutError');

const utf8 = new TextDecoder();

/**
 * Where a request tells whether the server answers (`Connection`): `heard`
 * at each part of an answer, and `lost` when one is given up for want of
 * an answer, with `now()` as it was at the request's last word from the
 * server, so a request from before the app came back online can't take
 * it offline again.
 */
export interface Link {
  now(): number;
  lost(since: number): void;
  /** True if taken: false for a request from before the last turn, which stays that old. */
  heard(since: number): boolean;
  /** Told of each request until it is over, when the returned function is called (`Connection.giveUp`). */
  waits?(request: Waits): () => void;
}

/** A request not over yet, as its link can end it. */
export interface Waits {
  /** When it is given up, by the clock, if nothing comes till then; null while it waits for nothing. */
  due(): number | null;
  /** Give it up now, as its deadline would. */
  giveUp(): void;
}

/** A request's deadline and how it ends, shared by its headers and its body. */
class Waiting {
  readonly stop = new AbortController();
  #over: { reason: unknown } | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** When `#timer` runs out, by the clock; null while none is set. */
  #due: number | null = null;
  /** Tells the link the request is over. */
  readonly #told: () => void;
  readonly ms: number;
  /** The signals that give the request up from outside, each with the listener it has. */
  readonly #outside: [AbortSignal, () => void][];

  /** Told when the request is given up for want of an answer, and of each part that comes. */
  #link: Link | undefined;
  /** `link.now()` at the request's last word from the server, or its start. */
  #since = 0;

  constructor(ms: number, outside: readonly AbortSignal[], link?: Link) {
    this.ms = ms;
    this.#link = link;
    this.#since = link?.now() ?? 0;
    this.#outside = outside.map((signal) => {
      const forward = () => this.giveUp(signal.reason);
      signal.addEventListener('abort', forward);
      return [signal, forward];
    });
    this.#told =
      link?.waits?.({ due: () => this.#due, giveUp: () => this.#unanswered() }) ?? (() => {});
  }

  /** Given up for want of an answer, which the link hears. */
  #unanswered() {
    const first = !this.#over;
    this.giveUp(noAnswer());
    if (first) this.#link?.lost(this.#since);
  }

  /**
   * Gives the request up with `reason`, the caller's own reason kept as it
   * is, and closes its connection.
   */
  giveUp(reason: unknown) {
    if (this.#over) return;
    this.#over = { reason };
    this.stop.abort(reason);
    this.end();
  }

  /**
   * `work`'s result, unless the request is given up before it starts or by
   * the time it has settled: then the reason. Started only once the request
   * is known to stand, so no read is left rejecting with nobody to hear it,
   * and an answer the phone holds already is never read after Lock, whatever
   * its `fetch` does with the abort. The listener goes with each piece of
   * work, so a long stream piles none up.
   */
  until<T>(work: () => Promise<T>): Promise<T> {
    if (this.#over) return Promise.reject(this.#over.reason);
    return new Promise<T>((resolve, reject) => {
      // Listening first: `work` may give the request up as it starts.
      const stopped = () => reject(this.#over?.reason);
      this.stop.signal.addEventListener('abort', stopped);
      const settle = (done: () => void) => {
        this.stop.signal.removeEventListener('abort', stopped);
        if (this.#over) reject(this.#over.reason);
        else done();
      };
      let running: Promise<T>;
      try {
        running = work();
      } catch (error) {
        settle(() => reject(error));
        return;
      }
      running.then(
        (value) => settle(() => resolve(value)),
        (error: unknown) => settle(() => reject(error)),
      );
    });
  }

  /**
   * A part of the body failed before the request was given up: the
   * connection dropped. Not one the caller gave up, or Lock did.
   */
  dropped() {
    if (!this.#over) this.#link?.lost(this.#since);
  }

  /** Nothing more is told of this request: a 5xx, whose body says nothing of the server. */
  mute() {
    this.#link = undefined;
  }

  /** A part of the answer came: the server is there. */
  heard() {
    if (this.#link?.heard(this.#since)) this.#since = this.#link.now();
  }

  /** Waits `ms` again, and `more` besides, for the headers or the body's next part. */
  wait(more = 0) {
    clearTimeout(this.#timer);
    this.#due = Date.now() + this.ms + more;
    this.#timer = setTimeout(() => this.#unanswered(), this.ms + more);
  }

  /** Nothing is waited for now: the part came. */
  pause() {
    clearTimeout(this.#timer);
    this.#due = null;
  }

  /** The request is over: nothing more waits on it, or listens to the caller. */
  end() {
    this.pause();
    this.#told();
    for (const [signal, forward] of this.#outside) signal.removeEventListener('abort', forward);
  }
}

/**
 * `send`, giving up on an answer whose headers don't come within `ms`, or
 * whose body then sends nothing for as long while it is read. The answer's
 * body stays a stream, read part by part, so a stream the server keeps open
 * still works. The caller's own signal, and `ended`, the session's, give the
 * request up at any point, with their own reason; neither keeps a listener
 * once the request is over. Where the phone's `fetch` gives no stream of
 * the body, it has read the body before answering, inside the headers' wait.
 * `link` is told of each request given up for want of an answer, its
 * headers' or its body's (`Connection.lost`), and of each part of an answer
 * that comes, and of an answer with no body: headers alone, which can come
 * and then nothing, say nothing, and a proxy's page for a server that is
 * down says nothing more once its headers have.
 */
export function answerWithin(
  send: typeof fetch,
  ms: number,
  ended?: AbortSignal,
  link?: Link,
): typeof fetch {
  return async (input, init) => {
    const outside = [init?.signal, ended].filter((signal) => !!signal) as AbortSignal[];
    const over = outside.find((signal) => signal.aborted);
    if (over) throw over.reason;
    const waiting = new Waiting(ms, outside, link);
    let response: Response;
    try {
      // What the request sends counts against the wait for the headers.
      waiting.wait(Math.ceil((sizeOf(init?.body) / SLOWEST_SEND) * 1000));
      response = await waiting.until(() => send(input, { ...init, signal: waiting.stop.signal }));
      waiting.pause();
    } catch (error) {
      waiting.end();
      throw error;
    }
    // A 5xx's body says nothing of the server, WikiStow's own JSON error or a
    // proxy's page: the server was asked as its headers came (`Connection`).
    if (response.status >= 500) waiting.mute();
    const source = NO_BODY.has(response.status) ? null : response.body;
    if (!source || typeof source.getReader !== 'function') {
      waiting.end();
      // With no body, or one the phone read before answering, it is all here.
      waiting.heard();
      return response;
    }
    return answer(response, source, waiting);
  };
}

/**
 * The answer as the app reads it: `response`'s status and headers, and its
 * body read from `source` with the deadline. Not a `Response` made anew:
 * React Native's own reads a body of bytes as Latin-1, so `text()` decodes
 * UTF-8 here.
 */
function answer(response: Response, source: ReadableStream<Uint8Array>, waiting: Waiting) {
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let used = false;
  // Read to its end: there is nothing left to give up.
  let finished = false;
  const read = async (): Promise<ReadableStreamReadResult<Uint8Array>> => {
    if (finished) return { done: true, value: undefined };
    const from = (reader ??= source.getReader());
    waiting.wait();
    try {
      const part = await waiting.until(() => from.read());
      waiting.pause();
      waiting.heard();
      if (part.done) {
        finished = true;
        waiting.end();
      }
      return part;
    } catch (error) {
      waiting.dropped();
      waiting.end();
      void from.cancel(error).catch(() => {});
      throw error;
    }
  };
  // A reader that stops early closes the connection too: Expo's iOS `fetch`
  // goes on downloading a body whose stream is cancelled, out of Lock's reach.
  const cancel = async (reason?: unknown) => {
    if (finished) return;
    waiting.giveUp(reason ?? new DOMException('The answer was not wanted', 'AbortError'));
    await (reader ?? source).cancel(reason).catch(() => {});
  };
  const whole = async (): Promise<Uint8Array<ArrayBuffer>> => {
    if (used) throw new TypeError('The answer’s body was read already');
    used = true;
    const parts: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await read();
      if (done) return joined(parts);
      parts.push(value);
    }
  };
  const body = {
    get locked() {
      return reader !== null;
    },
    getReader: () => {
      if (used) throw new TypeError('The answer’s body was read already');
      used = true;
      return { read, cancel, releaseLock: () => {}, closed: Promise.resolve(undefined) };
    },
    cancel,
  };
  const refuse = () => Promise.reject(new TypeError('Not offered by the phone’s answers'));
  return {
    status: response.status,
    statusText: response.statusText,
    ok: response.ok,
    headers: response.headers,
    url: response.url,
    redirected: response.redirected,
    type: response.type,
    get bodyUsed() {
      return used;
    },
    body,
    text: async () => utf8.decode(await whole()),
    json: async () => JSON.parse(utf8.decode(await whole())) as unknown,
    arrayBuffer: async () => (await whole()).buffer,
    bytes: whole,
    blob: refuse,
    formData: refuse,
    clone: () => {
      throw new TypeError('Not offered by the phone’s answers');
    },
  } as unknown as Response;
}

function joined(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
