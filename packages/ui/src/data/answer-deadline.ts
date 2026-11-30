/** How one request may wait on the server (ADR 0009, decision 4). */
export type Wait = {
  /**
   * How long the answer's headers may take, and then how long its body may
   * send nothing; null for no deadline.
   */
  ms: number | null;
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
  /** `fetch`, or a test's. */
  send?: (url: string, init: RequestInit) => Promise<Response>;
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
    stop = new AbortController(),
    gone,
    answered,
    progressed,
    settled,
    send = (to, how) => fetch(to, how),
  }: Wait,
): Promise<Response> {
  const own = init.signal;
  // Whether the caller gave it up, rather than the deadline or the server.
  let cancelled = false;
  const cancel = () => {
    if (stop.signal.aborted) return;
    cancelled = true;
    stop.abort(own?.reason);
  };
  if (own?.aborted) cancel();
  else own?.addEventListener('abort', cancel, { once: true });
  const late = () => {
    if (!stop.signal.aborted) stop.abort(new DOMException('No answer in time', 'TimeoutError'));
  };
  /** The request is over, as `how` says. */
  const ended = (how: Ending) => {
    own?.removeEventListener('abort', cancel);
    settled?.();
    if (how === 'whole') answered?.(response);
    else if (how === 'failed' && !cancelled) gone?.();
  };

  const timer = ms === null ? undefined : setTimeout(late, ms);
  let response!: Response;
  try {
    response = await send(url, { ...init, signal: stop.signal });
  } catch (error) {
    ended('failed');
    throw error;
  } finally {
    clearTimeout(timer);
  }
  const { body, status } = response;
  if (body === null || NO_BODY.has(status) || status < 200 || status > 599) {
    ended('whole');
    return response;
  }
  return new Response(watched(body, ms, stop.signal, late, ended, progressed), {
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
