import type { Fetch } from './client.ts';

/** A `fetch`, and one whose reads of the same thing at the same time share one request (`shareReads`). */
export type SharedReads = {
  /** Every request sent, as `send` would; any that isn't a read forgets what is on its way. */
  fetch: Fetch;
  /** A GET that joins the same GET on its way through it, or asks. */
  shared: Fetch;
  /** Join nothing sent before now: what changed since must be read afresh. */
  forget: () => void;
};

// One answer, read whole, to hand each caller a Response of its own.
type Answer = {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: ArrayBuffer;
};

// A request on its way, and how many callers still wait for it.
type Running = { answer: Promise<Answer>; stop: AbortController; waiting: number };

// Statuses a Response can't be made with a body for.
const EMPTY = new Set([101, 204, 205, 304]);

/**
 * `send`, and beside it `shared`: a GET sent through `shared` while the
 * same one is on its way through it gets that request's answer instead of
 * a request of its own (#943). Opening a vault asks for the spaces and a
 * space's tree from several places at once. Once the request is answered,
 * or fails, the next read asks the server: no answer outlives its request.
 * Only reads that show or keep things go through `shared`; what acts on an
 * answer asks through `fetch`, which always asks the server. Each caller
 * gets a Response of its own, so each reads and parses it itself, and a
 * failure goes to every caller that joined.
 *
 * A read asked for after the app knows something changed never joins one
 * sent before: any request through either that isn't a read (`reads`),
 * as it is sent and again once it is answered, and `forget`, which the app
 * calls when it hears of a change from elsewhere.
 *
 * A caller's abort signal gives up its own wait, not the request: that is
 * sent with a signal of its own, aborted only once every caller waiting
 * for it has given up, so no caller gets an abort it didn't ask for.
 */
export function shareReads(
  send: Fetch,
  {
    reads = (_path, init) => (init.method ?? 'GET') === 'GET',
  }: {
    /** Whether a request only reads, and so changes nothing a read on its way says. */
    reads?: (path: string, init: RequestInit) => boolean;
  } = {},
): SharedReads {
  const running = new Map<string, Running>();

  const forget = () => running.clear();

  function start(url: string, { signal: _own, ...init }: RequestInit): Running {
    const stop = new AbortController();
    const made: Running = {
      answer: send(url, { ...init, signal: stop.signal }).then(read),
      stop,
      waiting: 0,
    };
    const done = () => {
      if (running.get(url) === made) running.delete(url);
    };
    made.answer.then(done, done);
    running.set(url, made);
    return made;
  }

  async function fetch(url: string, init: RequestInit): Promise<Response> {
    if (reads(new URL(url, 'http://app').pathname, init)) return send(url, init);
    forget();
    try {
      return await send(url, init);
    } finally {
      forget();
    }
  }

  async function shared(url: string, init: RequestInit): Promise<Response> {
    if ((init.method ?? 'GET') !== 'GET') return fetch(url, init);
    const { signal } = init;
    signal?.throwIfAborted();
    const joined = running.get(url) ?? start(url, init);
    joined.waiting += 1;
    if (!signal) return replay(await joined.answer);
    return replay(
      await new Promise<Answer>((resolve, reject) => {
        const giveUp = () => {
          reject(signal.reason);
          joined.waiting -= 1;
          // Nobody waits for it: it stops, and the next read asks afresh.
          if (joined.waiting === 0) {
            if (running.get(url) === joined) running.delete(url);
            joined.stop.abort(signal.reason);
          }
        };
        signal.addEventListener('abort', giveUp, { once: true });
        joined.answer
          .finally(() => signal.removeEventListener('abort', giveUp))
          .then(resolve, reject);
      }),
    );
  }

  return { fetch, shared, forget };
}

async function read(response: Response): Promise<Answer> {
  return {
    status: response.status,
    statusText: response.statusText,
    headers: [...response.headers],
    body: await response.arrayBuffer(),
  };
}

function replay({ status, statusText, headers, body }: Answer): Response {
  return new Response(EMPTY.has(status) ? null : body.slice(0), { status, statusText, headers });
}
