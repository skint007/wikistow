/** How one request may wait on the server (ADR 0009, decision 4). */
export type Wait = {
  /**
   * How long the answer's headers may take, since the request last moved
   * where `send` tells of that, and then how long its body may send nothing;
   * null for no deadline.
   */
  ms: number | null;
  /**
   * A request past its deadline says nothing of the server, as one file that
   * stalls while other requests are answered: `gone` isn't told.
   */
  quiet?: boolean;
  /**
   * What starts the wait for headers again, of each request that shares this
   * and has none yet: as any of them moves, all wait anew. A browser holds a
   * request back while others use its connections to the server, six over
   * HTTP/1.1, and doesn't say so.
   */
  together?: Set<() => void>;
  /** Gives the request up from outside, as going offline does a write. */
  stop?: AbortController;
  /**
   * Told when the server didn't answer: no headers in time, a body that
   * stopped coming, or a connection that failed, before the headers or
   * during the body. Never for the caller's own cancel (its `signal`), nor
   * for a body the caller stopped reading.
   */
  gone?: () => void;
  /**
   * Told, with the answer, once all of it came: its body read to the end,
   * or at once when it has none. A body that stalls after its headers is no
   * answer, and one its reader cancels says nothing either way.
   */
  answered?: (response: Response) => void;
  /** Told as each part of the body comes. */
  progressed?: () => void;
  /** Told once the request is over, however it ended. */
  settled?: () => void;
  /**
   * `fetch`, or a test's, or one that calls `moved` as more of the request's
   * own body goes (`sendWatched`), which starts the wait for headers again.
   */
  send?: (url: string, init: RequestInit, moved: () => void) => Promise<Response>;
};

/** How a request ended: all of its answer came, the server let it down, or its reader stopped. */
type Ending = 'whole' | 'failed' | 'dropped';

// Statuses whose answer has no body, which a `Response` can't be made with.
const NO_BODY = new Set([204, 205, 304]);

/**
 * `fetch`, giving up on an answer whose headers don't come within `wait.ms`,
 * or whose body then sends nothing for as long. The body's wait starts again
 * with each part that comes, so a large answer on a slow link takes as long
 * as it needs, while one that stalls is given up. Giving up aborts the
 * request, which closes its connection. The caller's `signal` gives up the
 * body as well as the headers.
 */
export async function fetchWithin(
  url: string,
  init: RequestInit,
  {
    ms,
    quiet = false,
    together = new Set(),
    stop = new AbortController(),
    gone,
    answered,
    progressed,
    settled,
    send = (to, how) => fetch(to, how),
  }: Wait,
): Promise<Response> {
  const own = init.signal;
  // Whether the caller gave it up, or a deadline that is `quiet`, rather than the server.
  let cancelled = false;
  const cancel = () => {
    if (stop.signal.aborted) return;
    cancelled = true;
    stop.abort(own?.reason);
  };
  if (own?.aborted) cancel();
  else own?.addEventListener('abort', cancel, { once: true });
  const late = () => {
    if (stop.signal.aborted) return;
    cancelled = quiet;
    stop.abort(new DOMException('No answer in time', 'TimeoutError'));
  };
  /** The request is over, as `how` says. */
  const ended = (how: Ending) => {
    own?.removeEventListener('abort', cancel);
    settled?.();
    if (how === 'whole') answered?.(response);
    else if (how === 'failed' && !cancelled) gone?.();
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting = true;
  const wait = () => {
    clearTimeout(timer);
    if (waiting && ms !== null) timer = setTimeout(late, ms);
  };
  const moved = () => {
    for (const again of together) again();
  };
  together.add(wait);
  wait();
  let response!: Response;
  try {
    response = await send(url, { ...init, signal: stop.signal }, moved);
  } catch (error) {
    ended('failed');
    throw error;
  } finally {
    waiting = false;
    together.delete(wait);
    clearTimeout(timer);
  }
  moved();
  const { body, status } = response;
  if (body === null || NO_BODY.has(status) || status < 200 || status > 599) {
    ended('whole');
    return response;
  }
  const came = () => {
    moved();
    progressed?.();
  };
  return new Response(watched(body, ms, stop.signal, late, ended, came), {
    status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/**
 * `body`, failing once it sends nothing for `ms` while it's read (`late`
 * aborts the request), or once `stopped` aborts, and telling `ended` when
 * it's over. A fake `fetch` that ignores its signal is given up too.
 */
function watched(
  body: ReadableStream<Uint8Array>,
  ms: number | null,
  stopped: AbortSignal,
  late: () => void,
  ended: (how: Ending) => void,
  progressed?: () => void,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  /** The next part, or a failure as soon as `stopped` aborts. */
  const next = () =>
    new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
      const abort = () => reject(stopped.reason);
      if (stopped.aborted) return abort();
      stopped.addEventListener('abort', abort, { once: true });
      reader
        .read()
        .then(resolve, reject)
        .finally(() => stopped.removeEventListener('abort', abort));
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Whether it ended: read to the end, failed, or cancelled by its reader.
  let over = false;
  const end = (how: Ending) => {
    if (over) return;
    over = true;
    ended(how);
  };
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        // The wait runs only while a part is asked for, so a caller that
        // reads slowly doesn't count against the server.
        if (ms !== null) timer = setTimeout(late, ms);
        let read: ReadableStreamReadResult<Uint8Array>;
        try {
          read = await next();
        } catch (error) {
          reader.cancel(error).catch(() => {});
          end('failed');
          throw error;
        } finally {
          clearTimeout(timer);
        }
        // Cancelled while the part was on its way: the stream is closed.
        if (over) return;
        if (read.done) {
          controller.close();
          end('whole');
        } else {
          controller.enqueue(read.value);
          progressed?.();
        }
      },
      cancel(reason) {
        clearTimeout(timer);
        end('dropped');
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}

/**
 * `fetch` for a request with bytes to send, calling `moved` as they go, which
 * `fetch` can't tell: with XMLHttpRequest. Its answer comes whole.
 */
export function sendWatched(url: string, init: RequestInit, moved: () => void): Promise<Response> {
  return new Promise((resolve, reject) => {
    const { signal } = init;
    if (signal?.aborted) return reject(signal.reason);
    const request = new XMLHttpRequest();
    request.open(init.method ?? 'GET', url);
    request.responseType = 'arraybuffer';
    new Headers(init.headers).forEach((value, name) => request.setRequestHeader(name, value));
    const abort = () => {
      request.abort();
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', abort, { once: true });
    const over = () => signal?.removeEventListener('abort', abort);
    request.upload.addEventListener('progress', moved);
    request.addEventListener('progress', moved);
    request.addEventListener('error', () => {
      over();
      reject(new TypeError('Failed to fetch'));
    });
    request.addEventListener('load', () => {
      over();
      // One `Response` won't take, as a proxy's status of 999, is no answer.
      if (request.status > 599) return reject(new TypeError('Failed to fetch'));
      const headers = new Headers();
      for (const line of request.getAllResponseHeaders().split('\r\n')) {
        const colon = line.indexOf(':');
        if (colon > 0) headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
      }
      const { status, statusText } = request;
      const body = NO_BODY.has(status) ? null : (request.response as ArrayBuffer);
      resolve(new Response(body, { status, statusText, headers }));
    });
    request.send(init.body as XMLHttpRequestBodyInit);
  });
}
